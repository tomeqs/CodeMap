import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { packageName } from './ids.mjs';
import { isComponent, isSource, toPosix } from './discover.mjs';

const CODE = /\.d\.[cm]?ts$|\.[cm]?[jt]sx?$/;
/** The declaration file the compiler looks for when a component is imported: Home.vue → Home.d.vue.ts. */
const DECLARATION = /^(.*)\.d\.(vue|svelte|astro)\.ts$/;

/**
 * Where the source of a built path may be: dist/server.js → src/server; build/legacy/index.cjs → src/legacy/index,
 * then src/index (a build that writes one folder per format). Only the first folder within the package is
 * replaced, never a folder above it (a checkout in /opt/build/…).
 */
function sourceBases(dir, path) {
  const rel = relative(dir, path);
  const match = /^(dist|build|lib|out)[\\/](.*)$/.exec(rel);
  if (!match) return [];
  const rest = match[2].replace(CODE, '');
  const bases = [join(dir, 'src', rest)];
  const parts = rest.split(/[\\/]/);
  if (parts.length > 1) bases.push(join(dir, 'src', ...parts.slice(1)));
  return bases;
}

/**
 * What the analysis needs on top of a config's options: JavaScript too, no emit, no checking of libraries, no
 * global @types packages (none are installed anyway).
 */
function finish(ts, given) {
  const options = {
    ...given,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    declaration: false,
    composite: false,
    incremental: false,
    allowImportingTsExtensions: true,
  };
  if (options.target === undefined) options.target = ts.ScriptTarget.ES2022;
  if (options.jsx === undefined) options.jsx = ts.JsxEmit.Preserve;
  if (options.moduleResolution === undefined || options.moduleResolution === ts.ModuleResolutionKind.Classic) {
    options.module = ts.ModuleKind.ESNext;
    options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  }

  return options;
}

/** Options a parsed config always has, whatever it says: they do not make it a config "with options of its own". */
const NO_OPTIONS = new Set(['configFilePath', 'pathsBasePath', 'allowJs']);

/**
 * The tsconfig.json / jsconfig.json files of the packages, each parsed once (`extends` is followed).
 *
 * A config may hand its files on to others through `references`. create-vite and create-vue set every project up
 * that way: tsconfig.json holds only `"files": []` and references to tsconfig.app.json and tsconfig.node.json,
 * and `paths`, `strict` and `jsx` are in those. So the referenced configs are read too (and theirs), and each
 * file gets the options of the first one that lists it.
 */
export class Configs {
  constructor(ts) {
    this.ts = ts;
    this.read = new Map(); // config file → what it says, or null
    this.host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} };
    // The files of single-file components are listed too (a config includes them as "src/**/*.vue").
    this.extra = ['.vue', '.svelte', '.astro'].map((extension) => ({ extension, isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }));
  }

  /** A config file: its options, the files it lists and the configs it refers to. */
  parse(file) {
    const key = toPosix(file);
    if (this.read.has(key)) return this.read.get(key);
    const ts = this.ts;
    let config = null;
    try {
      // allowJs as a default (a config that turns it off keeps it off): JavaScript files are listed like the rest.
      const parsed = ts.getParsedCommandLineOfConfigFile(file, { allowJs: true }, this.host, undefined, undefined, this.extra);
      if (parsed) {
        config = {
          options: parsed.options,
          fileNames: parsed.fileNames,
          files: null, // the same as a set, made when a file is first looked up (only referenced configs need it)
          references: (parsed.projectReferences ?? []).map((reference) => ts.resolveProjectReferencePath(reference)),
          hasOptions: Object.keys(parsed.options).some((name) => !NO_OPTIONS.has(name)),
          finished: null,
        };
      }
    } catch {
      config = null; // a config the compiler cannot read: as if it were not there
    }

    this.read.set(key, config);
    return config;
  }

  /** The configs a config refers to, and those they refer to, in the order written; each once. */
  referenced(file) {
    const seen = new Set([toPosix(file)]);
    const found = [];
    const visit = (from) => {
      for (const reference of this.parse(from)?.references ?? []) {
        if (seen.has(toPosix(reference))) continue;
        seen.add(toPosix(reference));
        const config = this.parse(reference);
        if (!config) continue;
        found.push(config);
        visit(reference);
      }
    };
    visit(file);
    return found;
  }

  finished(config) {
    return (config.finished ??= finish(this.ts, config.options));
  }

  /** Does a config list a file (through `files` or `include`)? */
  lists(config, path) {
    return (config.files ??= new Set(config.fileNames.map(toPosix))).has(path);
  }

  /**
   * The settings of a package: the options of its program, from its tsconfig.json / jsconfig.json (or the nearest one
   * above, up to the analysis root), and `ownerOf(file)`: the options of the referenced config that lists a file,
   * or null. Imports are resolved with the owner's options first, then with the program's.
   *
   * The program's options change only for a config that has none of its own (the generated `"files": []` kind):
   * then they are those of the referenced config that lists most of the package's files.
   */
  forPackage(projectDir, root, files = []) {
    let nearest = null;
    let owners = [];
    for (let dir = projectDir; ; dir = dirname(dir)) {
      const file = ['tsconfig.json', 'jsconfig.json'].map((c) => join(dir, c)).find(existsSync);
      if (file) {
        nearest = this.parse(file);
        if (nearest?.references.length) owners = this.referenced(file);
        break;
      }

      if (dir === root || dir === dirname(dir) || !dir.startsWith(root)) break;
    }

    let main = nearest;
    if (nearest && !nearest.hasOptions && owners.length) {
      const paths = files.map(toPosix);
      let most = 0;
      for (const owner of owners) {
        const listed = paths.reduce((n, path) => n + (this.lists(owner, path) ? 1 : 0), 0);
        if (listed > most) [main, most] = [owner, listed];
      }
    }

    const options = main ? this.finished(main) : finish(this.ts, {});
    const known = new Map();
    const ownerOf = (file) => {
      if (!owners.length) return null;
      const path = toPosix(file);
      if (!known.has(path)) {
        const owner = owners.find((o) => this.lists(o, path));
        known.set(path, owner ? this.finished(owner) : null);
      }

      return known.get(path);
    };
    return { options, ownerOf };
  }
}

/**
 * Module resolution as the compiler does it (paths, baseUrl, package exports…), and imports of a sibling
 * workspace package resolved to its sources: without npm install there is no node_modules link to follow, and
 * with one the link leads to built .d.ts files rather than the code.
 */
export class Resolver {
  /**
   * @param isAnalyzed whether a file is one the analysis reads: a package's sources beat its built output.
   * @param links analyzed files that are symbolic links: imports through them stay on the link.
   */
  constructor(ts, packages, isAnalyzed = () => false, links = new Set()) {
    this.ts = ts;
    this.packages = packages;
    this.isAnalyzed = isAnalyzed;
    this.links = links;
    this.cache = new Map();
  }

  /**
   * The first candidate that is an analyzed file, else the first that exists. With forward slashes, as the
   * compiler writes file names (and as the analysis keys its files), also on Windows.
   */
  pick(candidates) {
    const existing = candidates.filter((c) => (isSource(c) || isComponent(c)) && existsSync(c));
    const file = existing.find(this.isAnalyzed) ?? existing[0];
    return file ? toPosix(file) : null;
  }

  /**
   * @param components whether the import may lead to a .vue / .svelte / .astro file: only for the edges of the map,
   *   never for the compiler, which cannot read them.
   */
  resolve(specifier, containingFile, options, mode, components = false) {
    const key = `${specifier}\u0000${dirname(containingFile)}\u0000${mode ?? ''}\u0000${options.configFilePath ?? ''}\u0000${components}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const ts = this.ts;
    let resolved = ts.resolveModuleName(specifier, containingFile, options, ts.sys, undefined, undefined, mode).resolvedModule;
    const local = (file) => ({ resolvedFileName: file, extension: isComponent(file) ? '' : ts.extensionFromPath(file), isExternalLibraryImport: false });
    if (!resolved && /^\$lib(\/|$)/.test(specifier)) {
      // SvelteKit: $lib is src/lib of the package (its tsconfig paths are generated into .svelte-kit/ by a build).
      const dir = this.packageDirOf(containingFile);
      const base = dir && join(dir, 'src', 'lib', specifier.slice('$lib/'.length));
      const file = base && this.pick([base, ...['.ts', '.js', '.svelte'].map((e) => base + e), ...['.ts', '.js'].map((e) => join(base, 'index' + e))]);
      if (file && (components || !isComponent(file))) resolved = local(file);
    } else if (!specifier.startsWith('.') && (!resolved || resolved.isExternalLibraryImport || /\.d\.[cm]?ts$/.test(resolved.resolvedFileName))) {
      const file = this.workspaceFile(specifier, containingFile);
      if (file) resolved = local(file);
    } else if (specifier.startsWith('.') && resolved) {
      if (/\.d\.[cm]?ts$/.test(resolved.resolvedFileName)) {
        // './port.js' finds port.d.ts first; the code is the analyzed port.js (or .ts) next to it.
        const base = resolved.resolvedFileName.replace(/\.d\.[cm]?ts$/, '');
        const file = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].map((e) => base + e).find((f) => this.isAnalyzed(f) && existsSync(f));
        if (file) resolved = local(toPosix(file));
      } else if (this.links.size) {
        // The compiler follows a symbolic link to its target (which may be outside the analysis); the import is of the link.
        const kept = ts.resolveModuleName(specifier, containingFile, { ...options, preserveSymlinks: true }, ts.sys, undefined, undefined, mode).resolvedModule;
        if (kept && this.links.has(toPosix(kept.resolvedFileName))) resolved = local(toPosix(kept.resolvedFileName));
      }
    }

    if (components && !resolved && !specifier.startsWith('.') && isComponent(specifier)) {
      // '@/views/Home.vue': the compiler resolves no component, but it does look for the component's declaration
      // file (Home.d.vue.ts). Told that there is one wherever there is a component, it finds the way through
      // `paths`, `baseUrl` and package.json exactly as it does for code, and the answer is the component.
      // (A relative './Home.vue' needs none of this: the importer's folder says where it is.)
      const found = ts.resolveModuleName(specifier, containingFile, options, this.componentHost(), undefined, undefined, mode).resolvedModule;
      const declaration = found && !found.isExternalLibraryImport ? DECLARATION.exec(found.resolvedFileName) : null;
      const component = declaration && `${declaration[1]}.${declaration[2]}`;
      if (component && ts.sys.fileExists(component)) resolved = local(toPosix(component));
    }

    this.cache.set(key, resolved);
    return resolved;
  }

  /** The file system as the compiler asks for it, with a declaration file for every component (see {@link resolve}). */
  componentHost() {
    const sys = this.ts.sys;
    return (this.probe ??= {
      ...sys,
      fileExists: (file) => sys.fileExists(file) || (DECLARATION.test(file) && sys.fileExists(file.replace(DECLARATION, '$1.$2'))),
    });
  }

  /**
   * {@link resolve} for a file whose own config is another than its package's (see {@link Configs}): with the
   * options of that config first, then with the package's, so that an alias either of them declares is followed.
   */
  resolveWith(specifier, containingFile, owner, options, mode, components = false) {
    const first = owner && owner !== options ? this.resolve(specifier, containingFile, owner, mode, components) : undefined;
    return first ?? this.resolve(specifier, containingFile, options, mode, components);
  }

  /** The package (the nearest package.json with a name) a file is in. */
  packageOf(file) {
    const path = toPosix(file);
    let best = null;
    for (const pkg of this.packages.values()) {
      if (path.startsWith(toPosix(pkg.dir) + '/') && (!best || pkg.dir.length > best.dir.length)) best = pkg;
    }

    return best;
  }

  packageDirOf(file) {
    return this.packageOf(file)?.dir ?? null;
  }

  /** Is a file in a package that the workspace leaves out? */
  isOutside(file) {
    return this.packageOf(file)?.member === false;
  }

  /** The source behind a path package.json gives (main: dist/server.js → src/server.ts). */
  sourceFor(dir, field) {
    const path = resolve(dir, field);
    const bases = [path.replace(CODE, ''), ...sourceBases(dir, path)];
    const candidates = [path];
    for (const base of bases) {
      candidates.push(...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].map((e) => base + e), join(base, 'index.ts'), join(base, 'index.js'));
    }

    return this.pick(candidates);
  }

  /** The source file a workspace package import means: `@shop/domain` → packages/domain/src/index.ts. */
  workspaceFile(specifier, containingFile) {
    const name = packageName(specifier);
    const pkg = this.packages.get(name);
    // Only members of the workspace are linked to each other; a package outside it gets the npm one.
    if (!pkg || pkg.member === false || (containingFile && this.isOutside(containingFile))) return null;
    const sub = specifier.slice(name.length).replace(/^\//, '');
    const bases = [];
    if (sub) {
      bases.push(join(pkg.dir, sub), join(pkg.dir, 'src', sub));
    } else {
      for (const field of [pkg.json.source, pkg.json.types, pkg.json.typings, pkg.json.module, pkg.json.main]) {
        if (typeof field !== 'string') continue;
        const path = resolve(pkg.dir, field);
        bases.push(path.replace(CODE, ''), ...sourceBases(pkg.dir, path));
      }

      bases.push(join(pkg.dir, 'src', 'index'), join(pkg.dir, 'index'), join(pkg.dir, 'lib', 'index'));
    }

    const candidates = [];
    for (const base of bases) {
      candidates.push(base, ...['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'].map((e) => base + e), ...['.ts', '.tsx', '.js'].map((e) => join(base, 'index' + e)));
    }

    return this.pick(candidates);
  }
}

/**
 * A compiler host whose files are parsed once for all packages (a file imported by ten packages is one
 * SourceFile) and whose imports go through the {@link Resolver}; `ownerOf` gives the options of the config that
 * lists a file, when that is not the package's own (see {@link Configs}).
 */
export function createHost(ts, options, cache, resolver, ownerOf = () => null) {
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  // What else decides how a file is parsed: whether it is a module (moduleDetection; node16 / nodenext; JSX tags
  // under react-jsx). Packages that differ in these do not share the parsed file.
  const nodeModules = options.module >= ts.ModuleKind.Node16 && options.module <= ts.ModuleKind.NodeNext;
  const jsxModules = options.jsx === ts.JsxEmit.ReactJSX || options.jsx === ts.JsxEmit.ReactJSXDev;
  const parsing = `${options.moduleDetection ?? ''}:${nodeModules ? 'node' : ''}:${jsxModules ? 'jsx' : ''}`;
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const version = typeof languageVersion === 'object' ? `${languageVersion.languageVersion}:${languageVersion.impliedNodeFormat ?? ''}` : languageVersion;
    const key = `${fileName}\u0000${version}\u0000${parsing}`;
    let file = cache.get(key);
    if (!file) {
      file = read(fileName, languageVersion, onError, shouldCreate);
      if (file) cache.set(key, file);
    }

    return file;
  };
  host.resolveModuleNameLiterals = (literals, containingFile, _redirected, compilerOptions, containingSourceFile) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(containingSourceFile, literal, compilerOptions);
      return { resolvedModule: resolver.resolveWith(literal.text, containingFile, ownerOf(containingFile), compilerOptions, mode) };
    });
  return host;
}
