'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { resolveAnalyzer, runAnalyzer } = require('./analyzer');
const { standaloneHtml, webviewHtml } = require('./html');
const { flowRootsFor, nodeAt, relativeToRoot, resolveInRoot } = require('./locate');
const { McpCommands, registerMcpServer } = require('./mcp');
const { PythonInterpreter } = require('./python');

const VIEW_TYPE = 'codemap.map';
const TARGET_KEY = 'codemap.target';
const CACHE_FILE = 'map.codemap.json';
// Files whose change makes the map out of date: C# and its projects, TypeScript / JavaScript and their packages,
// Python and its project files, C / C++ and their build files, Swift and its packages and Xcode projects.
const SOURCE_FILES = /\.(cs|csproj|props|targets|sln|slnx|slnf|[cm]?tsx?|[cm]?jsx?|py|c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx|h\+\+|ipp|inl|tpp|vcxproj|uproject|swift|pbxproj|xcworkspacedata|podspec)$|(^|[\\/])((package|jsconfig|tsconfig(\.[\w-]+)?)\.json|pyproject\.toml|setup\.cfg|Pipfile|requirements[\w.-]*\.txt|CMakeLists\.txt|meson\.build|compile_commands\.json|Podfile|project\.ya?ml)$/i;
const NOT_SOURCE = /\.d\.[cm]?ts$|\.min\.js$|(^|[\\/])(moc_[^\\/]+|qrc_[^\\/]+|ui_[^\\/]+\.h|[^\\/]+\.(generated\.h|gen\.cpp|pb\.(h|cc)|generated\.swift))$|(^|[\\/])(node_modules|dist|bin|obj|__pycache__|site-packages|\.venv|venv|\.tox|[^\\/]+\.egg-info)[\\/]/i;
// Folders a build writes to (CMake, Unreal Engine; TypeScript and Python leave their output in build/ too). C# reads
// its projects wherever they are, and a build/ folder with the build's own project is common: its files there count.
const BUILD_OUTPUT = /(^|[\\/])(build|cmake-build-[^\\/]+|CMakeFiles|_deps|Intermediate|Binaries|DerivedDataCache)[\\/]/i;
// Where SwiftPM, Xcode, CocoaPods and Carthage keep builds and other people's code, by their exact names (a `pods/`
// folder of a web app or a C# `Pods/` namespace is code of the map), and documentation catalogs' tutorial code.
const SWIFT_OUTPUT = /(^|[\\/])(\.build|DerivedData|Pods|Carthage|SourcePackages|xcuserdata|[^\\/]+\.docc)[\\/]/;
const CSHARP_FILES = /\.(cs|csproj|props|targets|sln|slnx|slnf)$/i;
const EXCLUDE = '**/{node_modules,bin,obj,.git,.vs}/**';
const SCRIPT_EXCLUDE = '**/{node_modules,bin,obj,dist,build,out,coverage,.git,.vs,.next,.angular}/**';
const SCRIPT_MARKERS = '**/{package.json,tsconfig.json,jsconfig.json}';
const SCRIPT_SOURCES = '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
const PYTHON_EXCLUDE = '**/{node_modules,bin,obj,dist,build,__pycache__,site-packages,.venv,venv,.tox,.git,.vs}/**';
const PYTHON_SOURCES = '**/*.py';
const CPP_EXCLUDE = '**/{node_modules,bin,obj,build,out,third_party,3rdparty,external,vendor,Intermediate,Binaries,.git,.vs}/**';
const CPP_SOURCES = '**/*.{c,cc,cpp,cxx}';
const SWIFT_EXCLUDE = '**/{node_modules,.build,DerivedData,Pods,Carthage,SourcePackages,.git,*.docc}/**';
const SWIFT_SOURCES = '**/*.swift';
// Xcode projects and workspaces are folders; a workspace inside a project (project.xcworkspace) is the project's own.
const XCODE_PROJECTS = '**/*.xcodeproj/project.pbxproj';
const XCODE_WORKSPACES = '**/*.xcworkspace/contents.xcworkspacedata';
const READY_TIMEOUT_MS = 30000;
// What the map remembers (a webview's own storage does not last): the panels' widths for every map, and per map
// (`hidden:<map>`) what is hidden. Only these keys, and only so much of them, are kept.
const PANELS_KEY = 'codemap.panels';
const HIDDEN_KEY = 'codemap.hidden';
const HIDDEN_MAPS = 20;
const HIDDEN_IDS = 5000;

/** One code map per window: the webview with the 3D map, the analysis behind it and the live updates. */
class CodeMapController {
  constructor(context, { python = new PythonInterpreter(vscode) } = {}) {
    this.context = context;
    this.python = python;
    this.panel = null;
    this.ready = false;
    this.queue = [];
    this.doc = null;
    this.running = null;
    this.pending = false;
    this.output = vscode.window.createOutputChannel('CodeMap');
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
    this.status.command = 'codemap.open';
    this.loadedWaiters = [];
    this.saveTimer = null;
    context.subscriptions.push(this.output, this.status);
  }

  get settings() {
    return vscode.workspace.getConfiguration('codemap');
  }

  get target() {
    return this.context.workspaceState.get(TARGET_KEY);
  }

  // ------------------------------------------------------------------ commands

  /** Opens (or shows) the map. `uri`: a solution, project or folder from the explorer. */
  async open(uri, { column } = {}) {
    let target = uri?.fsPath;
    if (!target) target = this.target && fs.existsSync(this.target) ? this.target : await this.pickTarget();
    if (!target) return false;
    const changed = target !== this.target;
    await this.context.workspaceState.update(TARGET_KEY, target);

    if (this.panel) {
      this.panel.reveal(column);
      if (changed || !this.doc) {
        this.doc = null;
        await this.analyze();
      }

      return true;
    }

    // Opened next to an editor: keep the focus there, so "beside" stays the map's column.
    this.createPanel(column ?? vscode.ViewColumn.Active, column === vscode.ViewColumn.Beside);
    this.showCached(target);
    await this.analyze({ preserve: !!this.doc });
    return true;
  }

  async chooseTarget() {
    const target = await this.pickTarget({ always: true });
    if (target) await this.open(vscode.Uri.file(target));
  }

  /** Editor → map: selects the method / type under the cursor. */
  async revealAt(editor) {
    const node = await this.nodeUnderCursor(editor);
    if (!node) return;
    await this.showBeside(editor);
    this.send({ type: 'reveal', id: node.id });
  }

  /** Editor → map: the call flow starting at the method (or type) under the cursor, with its sequence diagram. */
  async flowAt(editor) {
    const node = await this.nodeUnderCursor(editor);
    if (!node) return;
    const ids = flowRootsFor(this.doc, node);
    if (!ids.length) {
      vscode.window.showInformationMessage('CodeMap: put the cursor in a method, a function or a class to follow its calls.');
      return;
    }

    await this.showBeside(editor);
    this.send({ type: 'flow', ids, sequence: true });
  }

  async nodeUnderCursor(editor) {
    if (!editor) return null;
    if (!this.panel && !(await this.open(undefined, { column: vscode.ViewColumn.Beside }))) return null;
    const doc = await this.whenLoaded();
    if (!doc) return null;
    const root = doc.source?.root;
    const relative = relativeToRoot(root, editor.document.uri.fsPath);
    const node = relative && nodeAt(doc, relative, editor.selection.active.line + 1);
    if (!node) {
      vscode.window.showInformationMessage(
        relative ? 'CodeMap: nothing declared here is on the map.' : `CodeMap: this file is outside the analyzed folder (${root}).`,
      );
      return null;
    }

    return node;
  }

  /** Brings the map into view next to the editor, and gives the focus back to the code. */
  async showBeside(editor) {
    if (this.panel.visible) return;
    // VS Code moves a webview to another group as a preview tab, which the next opened file would replace
    // (closing the map): bring it there active, pin it, then return to the code.
    const panel = this.panel;
    const active = new Promise((resolve) => {
      const subscription = panel.onDidChangeViewState(() => panel.active && done());
      const timer = setTimeout(done, 1500);
      function done() {
        subscription.dispose();
        clearTimeout(timer);
        resolve();
      }
    });
    panel.reveal(vscode.ViewColumn.Beside, false);
    await active;
    if (panel.active) await vscode.commands.executeCommand('workbench.action.keepEditor');
    if (editor) await vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, selection: editor.selection });
  }

  // ------------------------------------------------------------------ webview

  createPanel(column, preserveFocus = false) {
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, 'Code Map', { viewColumn: column, preserveFocus }, {
      enableScripts: true,
      retainContextWhenHidden: true, // the 3D layout and camera survive switching tabs
      localResourceRoots: [],
    });
    this.adopt(panel);
  }

  /** Wires a panel up: a new one, or one VS Code restored after a restart. */
  adopt(panel) {
    this.panel = panel;
    this.ready = false;
    this.queue = [];
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.png');
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    const viewer = fs.readFileSync(path.join(this.context.extensionPath, 'media', 'viewer.html'), 'utf8');
    panel.webview.html = webviewHtml(viewer, { cspSource: panel.webview.cspSource, renderer: this.settings.get('renderer', 'auto') });
    this.fatal = null;
    clearTimeout(this.readyTimer);
    this.readyTimer = setTimeout(() => {
      if (this.panel === panel && !this.ready && !this.fatal) this.offerBrowser('The map did not start in this window.');
    }, READY_TIMEOUT_MS);
    // What the panel subscribes to goes with the panel (not kept until the extension is deactivated).
    const subscriptions = [];
    panel.webview.onDidReceiveMessage((message) => this.onMessage(message), null, subscriptions);
    panel.onDidDispose(() => {
      for (const subscription of subscriptions.splice(0)) subscription.dispose();
      clearTimeout(this.readyTimer);
      clearTimeout(this.saveTimer);
      this.pending = false;
      this.running?.abort();
      this.panel = null;
      this.ready = false;
      this.doc = null;
      this.status.hide();
      this.resolveLoaded(null);
    }, null, subscriptions);
    this.updateStatus();
  }

  send(message) {
    if (!this.panel) return;
    if (!this.ready) {
      // Only the latest graph matters. It takes the place of the one that waits: what was asked of the map after
      // that one (reveal, call flow) still comes after a graph, not before the first.
      const waiting = message.type === 'load' ? this.queue.findIndex((m) => m.type === 'load') : -1;
      if (waiting >= 0) this.queue[waiting] = message;
      else this.queue.push(message);
      return;
    }

    this.post(message);
  }

  /** A graph goes with what the map remembers. */
  post(message) {
    this.panel.webview.postMessage(message.type === 'load' ? { ...message, remembered: this.remembered() } : message);
  }

  remembered() {
    const values = { panels: this.context.globalState?.get(PANELS_KEY) ?? null };
    for (const [map, value] of Object.entries(this.context.workspaceState.get(HIDDEN_KEY) ?? {})) values[`hidden:${map}`] = value.hidden;
    return values;
  }

  /** Keeps a value the map asked to remember; anything else, or too much, is ignored. */
  async remember(key, value) {
    if (key === 'panels') {
      const valid = value === null || (value && Number.isFinite(value.left) && Number.isFinite(value.right));
      if (valid) await this.context.globalState?.update(PANELS_KEY, value === null ? undefined : { left: Math.round(value.left), right: Math.round(value.right) });
      return;
    }

    const map = typeof key === 'string' && key.startsWith('hidden:') ? key.slice(7) : null;
    if (!map || map.length > 1024) return;
    const ids = (list) => Array.isArray(list) && list.every((id) => typeof id === 'string' && id.length <= 2048);
    if (value !== null && !(value && ids(value.nodes ?? []) && ids(value.projects ?? []))) return;
    if (value && (value.nodes?.length ?? 0) + (value.projects?.length ?? 0) > HIDDEN_IDS) return;
    const all = { ...(this.context.workspaceState.get(HIDDEN_KEY) ?? {}) };
    delete all[map];
    if (value && (value.nodes?.length || value.projects?.length)) all[map] = { hidden: { nodes: value.nodes ?? [], projects: value.projects ?? [] }, at: Date.now() };
    // The maps of this workspace hidden from last; the oldest are forgotten.
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, HIDDEN_MAPS);
    await this.context.workspaceState.update(HIDDEN_KEY, kept.length ? Object.fromEntries(kept) : undefined);
  }

  async onMessage(message) {
    switch (message?.type) {
      case 'ready':
        this.ready = true;
        clearTimeout(this.readyTimer);
        if (message.renderer) this.output.appendLine(`Map started: ${message.renderer} renderer (${message.adapter ?? 'unknown GPU'}), layout ${message.layout ?? 'unknown'}.`);
        this.mapInfo = { renderer: message.renderer, adapter: message.adapter, layout: message.layout };
        // The webview started again (e.g. reloaded after a GPU reset): it needs the graph again.
        if (this.doc && !this.queue.some((m) => m.type === 'load')) this.queue.unshift({ type: 'load', doc: this.doc, watching: this.settings.get('liveUpdate', true) });
        for (const queued of this.queue.splice(0)) this.post(queued);
        break;
      case 'fatal':
        // The webview cannot show the 3D map (no WebGL 2): offer the browser instead.
        clearTimeout(this.readyTimer);
        this.fatal = String(message.message ?? 'The map could not start.');
        this.output.appendLine(this.fatal);
        this.offerBrowser(this.fatal);
        break;
      case 'openFile':
        await this.openFile(message.file, message.line);
        break;
      case 'save':
        await this.saveFile(message.name, message.content);
        break;
      case 'copy':
        await vscode.env.clipboard.writeText(String(message.text ?? ''));
        vscode.window.setStatusBarMessage('CodeMap: copied to the clipboard', 2500);
        break;
      case 'reanalyze':
        await this.analyze({ preserve: true });
        break;
      case 'remember':
        await this.remember(message.key, message.value);
        break;
    }
  }

  async openFile(file, line) {
    const root = this.doc?.source?.root;
    const full = root && typeof file === 'string' ? resolveInRoot(root, file) : null;
    if (!full) return;
    const position = new vscode.Position(Math.max(0, (Number(line) || 1) - 1), 0);
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(full));
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(position, position) });
    } catch (error) {
      vscode.window.showWarningMessage(`CodeMap: could not open ${file}: ${error.message}`);
    }
  }

  async offerBrowser(reason) {
    const choice = await vscode.window.showErrorMessage(`CodeMap: ${reason}`, 'Open in Browser', 'Show Output');
    if (choice === 'Open in Browser') await this.openInBrowser();
    else if (choice === 'Show Output') this.output.show();
  }

  /** The map as a standalone HTML file in the default browser (its file links open VS Code at the right line). */
  async openInBrowser() {
    if (!this.doc && !(await this.open())) return;
    const doc = await this.whenLoaded();
    if (!doc) return;
    const viewer = fs.readFileSync(path.join(this.context.extensionPath, 'media', 'viewer.html'), 'utf8');
    const folder = this.context.storageUri?.fsPath ?? this.context.globalStorageUri?.fsPath ?? require('os').tmpdir();
    const file = path.join(folder, `${(doc.source?.name ?? 'codemap').replace(/[^\w.-]+/g, '_')}.html`);
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.writeFile(file, standaloneHtml(viewer, doc));
    await vscode.env.openExternal(vscode.Uri.file(file));
  }

  async saveFile(name, content) {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const safeName = path.basename(String(name || 'codemap.txt'));
    const uri = await vscode.window.showSaveDialog({ defaultUri: folder ? vscode.Uri.joinPath(folder, safeName) : undefined });
    if (!uri) return;
    await vscode.workspace.fs.writeFile(uri, Buffer.from(String(content ?? ''), 'utf8'));
    const action = await vscode.window.showInformationMessage(`CodeMap: saved ${path.basename(uri.fsPath)}`, 'Open');
    if (action === 'Open') await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside });
  }

  // ------------------------------------------------------------------ analysis

  async analyze({ preserve = false } = {}) {
    if (!this.panel) return;
    const target = this.target;
    if (!target) return;
    if (this.running) {
      this.pending = true;
      return;
    }

    // Taken before anything is awaited (finding the interpreter can take seconds): a save or a Refresh meanwhile
    // waits its turn instead of starting an analysis of its own.
    const controller = new AbortController();
    this.running = controller;
    try {
      const settings = this.settings;
      const analyzer = resolveAnalyzer({
        extensionPath: this.context.extensionPath,
        analyzerPath: settings.get('analyzerPath'),
        dotnetPath: settings.get('dotnetPath'),
      });
      // Reading the history runs git in the analyzed folder, under that folder's own git configuration: only in
      // a workspace the user trusts (Restricted Mode gets the map without churn, hotspots and change coupling).
      const gitHistory = settings.get('gitHistory', true) !== false;
      const trusted = vscode.workspace.isTrusted !== false;
      const options = {
        includeTests: settings.get('includeTests', true),
        includeExternal: settings.get('includeExternal', false),
        gitHistory: gitHistory && trusted,
        nodePath: settings.get('nodePath'),
        pythonPath: settings.get('pythonPath'),
        pythonInterpreter: settings.get('pythonPath') ? undefined : await this.python.current(vscode.workspace.workspaceFolders?.[0]?.uri),
      };
      if (!this.panel || controller.signal.aborted) return; // the map was closed meanwhile

      this.updateStatus();
      this.send({ type: 'status', text: preserve ? 'Updating the map…' : `Analyzing ${path.basename(target)}…` });
      this.output.appendLine(`\n[${new Date().toLocaleTimeString()}] ${target} (${analyzer.label})`);
      if (gitHistory && !trusted) this.output.appendLine('Git history is not read in Restricted Mode (git would run under the configuration of a folder you have not trusted). Trust the workspace to get churn, hotspots and change coupling.');
      const doc = await vscode.window.withProgress(
        { location: preserve ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification, title: 'CodeMap', cancellable: !preserve },
        (progress, token) => {
          token?.onCancellationRequested(() => controller.abort());
          return runAnalyzer(analyzer, target, options, {
            cwd: path.dirname(target),
            signal: controller.signal,
            onLine: (line) => {
              this.output.appendLine(line);
              progress.report({ message: line.trim().slice(0, 90) });
            },
          });
        },
      );

      if (!this.panel || this.target !== target) return;
      // The same graph as the one on the map (the cached one right after opening, a save that changed nothing the
      // map shows): the map stays as it is, with no reload.
      const key = fingerprint(doc);
      const same = !!this.doc && this.docKey === key;
      this.doc = doc;
      this.docKey = key;
      if (same) {
        this.send({ type: 'status', text: null });
        this.output.appendLine('The map is up to date.');
      } else {
        this.send({ type: 'load', doc, preserve: preserve && this.ready, watching: settings.get('liveUpdate', true) });
        this.writeCache(doc);
      }

      this.resolveLoaded(doc);
    } catch (error) {
      if (error.cancelled) {
        this.send({ type: 'status', text: null });
      } else {
        const message = String(error.message ?? error);
        this.output.appendLine(message);
        this.send({ type: 'error', message: message.split('\n')[0] });
        if (!this.doc) this.resolveLoaded(null);
        vscode.window.showErrorMessage(`CodeMap: ${message.split('\n')[0]}`, 'Show Output').then((choice) => choice && this.output.show());
      }
    } finally {
      if (this.running === controller) this.running = null;
      this.updateStatus();
      if (this.pending && this.panel) {
        this.pending = false;
        this.analyze({ preserve: true });
      }
    }
  }

  /** The workspace was trusted: the map on screen was made without git history, so it is made again with it. */
  onTrustGranted() {
    if (this.panel && this.target && this.settings.get('gitHistory', true) !== false) this.analyze({ preserve: !!this.doc });
  }

  /**
   * Live updates: analyze again shortly after source or project files are saved, created, deleted, renamed or
   * moved, alone or as a folder of them.
   */
  onFileChanged(file) {
    if (!this.panel || !this.settings.get('liveUpdate', true)) return;
    if (!this.doc) {
      // The first analysis is still running: it may have read the file already, so another one follows it.
      const relative = this.running && relativeToRoot(targetRoot(this.target), file);
      if (relative && isSourceFile(relative)) this.pending = true;
      return;
    }

    const relative = relativeToRoot(this.doc.source?.root, file);
    if (!relative || !(isSourceFile(relative) || this.holdsSources(relative, file))) return;
    this.output.appendLine(`Changed: ${path.basename(file)}`);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.analyze({ preserve: true }), 900);
  }

  /** A folder whose change changes the map: one with source files in it, or (gone or moved away) one the map has code from. */
  holdsSources(relative, file) {
    const inside = relative.replace(/\\/g, '/').replace(/\/$/, '') + '/';
    if (NOT_SOURCE.test(inside) || BUILD_OUTPUT.test(inside) || SWIFT_OUTPUT.test(inside)) return false;
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      // deleted, or renamed to something else
    }

    if (stat) return stat.isDirectory() && folderHasSources(file, inside);
    const fold = (text) => (process.platform === 'win32' ? text.toLowerCase() : text);
    const prefix = fold(inside);
    return (this.doc.nodes ?? []).some((node) => typeof node.location?.file === 'string' && fold(node.location.file.replace(/\\/g, '/')).startsWith(prefix));
  }

  whenLoaded() {
    if (this.doc) return Promise.resolve(this.doc);
    if (!this.panel) return Promise.resolve(null);
    return new Promise((resolve) => this.loadedWaiters.push(resolve));
  }

  resolveLoaded(doc) {
    for (const resolve of this.loadedWaiters.splice(0)) resolve(doc);
  }

  // ------------------------------------------------------------------ cache (instant map when reopening)

  cachePath() {
    return this.context.storageUri ? path.join(this.context.storageUri.fsPath, CACHE_FILE) : null;
  }

  showCached(target) {
    const file = this.cachePath();
    if (!file || !fs.existsSync(file)) return;
    try {
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (doc?.source?.path !== target) return;
      this.doc = doc;
      this.docKey = fingerprint(doc);
      this.send({ type: 'load', doc, watching: this.settings.get('liveUpdate', true) });
      this.resolveLoaded(doc);
    } catch {
      // a broken cache is simply ignored
    }
  }

  writeCache(doc) {
    const file = this.cachePath();
    if (!file) return;
    fs.promises.mkdir(path.dirname(file), { recursive: true })
      .then(() => fs.promises.writeFile(file, JSON.stringify(doc)))
      .catch(() => {});
  }

  // ------------------------------------------------------------------ helpers

  updateStatus() {
    if (!this.panel) return this.status.hide();
    this.status.text = this.running ? '$(sync~spin) CodeMap' : '$(type-hierarchy) CodeMap';
    this.status.tooltip = this.running ? 'Analyzing…' : `Code map of ${this.target ?? 'the workspace'}`;
    this.status.show();
  }

  /**
   * What to analyze. C#: solutions first (shallowest first), then projects; asks when there is more than one.
   * TypeScript / JavaScript, Python, C / C++ or Swift only: the workspace folder; when asked to choose, Swift's Xcode
   * projects and workspaces are offered after the folder. C# with another language: asks, with the folder (one map of
   * everything) first.
   */
  async pickTarget({ always = false } = {}) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
      vscode.window.showWarningMessage('CodeMap: open a folder with code first (a C# solution or project, a TypeScript / JavaScript package, a Python project, C / C++ or Swift code).');
      return null;
    }

    // A solution with no C# project in it (a Visual Studio C++ one) is not a C# map: its folder is.
    let candidates = (await vscode.workspace.findFiles('**/*.{sln,slnx,slnf}', EXCLUDE, 50)).filter((uri) => listsCSharpProjects(uri.fsPath));
    if (!candidates.length) candidates = await vscode.workspace.findFiles('**/*.csproj', EXCLUDE, 200);
    const paths = candidates.map((uri) => uri.fsPath).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
    const others = paths.length ? [(await this.hasScripts()) && 'TypeScript / JavaScript', (await this.hasPython()) && 'Python', (await this.hasCpp()) && 'C / C++', (await this.hasSwift()) && 'Swift'].filter(Boolean) : [];
    const scripts = others.length > 0;
    const languages = listOf(['C#', ...others]);
    if (!paths.length && always) {
      const xcode = await this.xcodeTargets();
      if (xcode.length) {
        const items = [
          ...folders.map((f) => ({ label: `$(folder) ${f.name}`, description: 'everything in the folder: Swift packages and Xcode projects together', target: f.uri.fsPath })),
          ...xcode.map((p) => ({ label: path.basename(p), description: vscode.workspace.asRelativePath(path.dirname(p)), target: p })),
        ];
        const choice = await vscode.window.showQuickPick(items, { placeHolder: 'What should CodeMap analyze? An Xcode project or workspace maps its own targets.' });
        return choice?.target ?? null;
      }
    }

    if (!paths.length && (!always || folders.length === 1)) return folders[0].uri.fsPath;
    if (paths.length === 1 && !always && !scripts) return paths[0];

    const description = scripts
      ? `${languages}: one map of everything in the folder`
      : paths.length ? 'every C# project in the folder' : 'everything in the folder';
    const folderItems = folders.map((f) => ({ label: `$(folder) ${f.name}`, description, target: f.uri.fsPath }));
    const solutionItems = paths.map((p) => ({ label: path.basename(p), description: vscode.workspace.asRelativePath(path.dirname(p)), target: p }));
    const items = scripts ? [...folderItems, ...solutionItems] : [...solutionItems, ...folderItems];
    const placeHolder = scripts
      ? `What should CodeMap analyze? The folder maps ${languages} together.`
      : paths.length ? 'Which solution or project should CodeMap analyze?' : 'Which folder should CodeMap analyze?';
    const choice = await vscode.window.showQuickPick(items, { placeHolder });
    return choice?.target ?? null;
  }

  /** Whether the workspace has C or C++ code beside C#: sources outside build output and vendored libraries. */
  async hasCpp() {
    const sources = await vscode.workspace.findFiles(CPP_SOURCES, CPP_EXCLUDE, 50);
    return sources.some((uri) => isSourceFile(vscode.workspace.asRelativePath(uri.fsPath, false)));
  }

  /** Whether the workspace has Swift code beside C#: .swift files outside build output and dependencies. */
  async hasSwift() {
    const sources = await vscode.workspace.findFiles(SWIFT_SOURCES, SWIFT_EXCLUDE, 50);
    return sources.some((uri) => isSourceFile(vscode.workspace.asRelativePath(uri.fsPath, false)));
  }

  /** The Xcode workspaces and projects of the workspace (folders), workspaces first, shallowest first. */
  async xcodeTargets() {
    const workspaces = (await vscode.workspace.findFiles(XCODE_WORKSPACES, SWIFT_EXCLUDE, 20)).map((uri) => path.dirname(uri.fsPath)).filter((p) => !/\.xcodeproj$/i.test(path.dirname(p)));
    const projects = (await vscode.workspace.findFiles(XCODE_PROJECTS, SWIFT_EXCLUDE, 50)).map((uri) => path.dirname(uri.fsPath));
    const order = (a, b) => depth(a) - depth(b) || a.localeCompare(b);
    return [...workspaces.sort(order), ...projects.sort(order)];
  }

  /** Whether the workspace has Python code beside C#: .py files outside environments and build output. */
  async hasPython() {
    const sources = await vscode.workspace.findFiles(PYTHON_SOURCES, PYTHON_EXCLUDE, 50);
    return sources.some((uri) => isSourceFile(vscode.workspace.asRelativePath(uri.fsPath, false)));
  }

  /** Whether the workspace has TypeScript / JavaScript code: source files in a folder with (or under) a package.json or tsconfig. */
  async hasScripts() {
    const markers = await vscode.workspace.findFiles(SCRIPT_MARKERS, SCRIPT_EXCLUDE, 200);
    if (!markers.length) return false;
    const roots = markers.map((uri) => path.dirname(uri.fsPath) + path.sep);
    const sources = await vscode.workspace.findFiles(SCRIPT_SOURCES, SCRIPT_EXCLUDE, 500);
    return sources.some((uri) => isSourceFile(vscode.workspace.asRelativePath(uri.fsPath, false)) && roots.some((root) => uri.fsPath.startsWith(root)));
  }
}

/**
 * Whether a solution (.sln, .slnx, .slnf) is a C# map: it names a .csproj, or no project at all (one with only .vcxproj
 * projects is a C++ solution). An unreadable one is offered, so CodeMap reports why.
 */
function listsCSharpProjects(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return /\.csproj\b/i.test(text) || !/\.\w+proj\b/i.test(text);
  } catch {
    return true;
  }
}

/** "A and B", "A, B and C". */
function listOf(items) {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function depth(file) {
  return file.split(/[\\/]/).length;
}

/** Whether a change to a file (its path inside the analyzed folder) can change the map. */
function isSourceFile(file) {
  return SOURCE_FILES.test(file) && !NOT_SOURCE.test(file) && (!(BUILD_OUTPUT.test(file) || SWIFT_OUTPUT.test(file)) || CSHARP_FILES.test(file));
}

/** Whether a folder (`inside`: its path in the analyzed folder, ending in /) holds a source file; a huge folder is taken to. */
function folderHasSources(folder, inside, budget = { left: 5000 }) {
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return false;
  }

  for (const entry of entries) {
    if (budget.left-- <= 0) return true;
    const name = inside + entry.name;
    if (entry.isDirectory()) {
      if (!entry.name.startsWith('.') && !NOT_SOURCE.test(name + '/') && !BUILD_OUTPUT.test(name + '/') && !SWIFT_OUTPUT.test(name + '/') && folderHasSources(path.join(folder, entry.name), name + '/', budget)) return true;
    } else if (isSourceFile(name)) return true;
  }

  return false;
}

/**
 * The folder a target is analyzed in: the folder itself, or the one its solution or project file is in (an Xcode
 * project or workspace is a folder, but a project file: the folder it is in).
 */
function targetRoot(target) {
  if (!target) return null;
  try {
    return fs.statSync(target).isDirectory() && !/\.(xcodeproj|xcworkspace)[\\/]?$/i.test(target) ? target : path.dirname(target);
  } catch {
    return path.dirname(target);
  }
}

/** What identifies the graph of a map document: everything but when it was made. */
function fingerprint(doc) {
  const { generatedAt, ...graph } = doc ?? {};
  return crypto.createHash('sha1').update(JSON.stringify(graph)).digest('hex');
}

function activate(context) {
  const python = new PythonInterpreter(vscode);
  const controller = new CodeMapController(context, { python });
  const editorCommand = (fn) => () => fn(vscode.window.activeTextEditor);
  // `codemap mcp` for the editor's AI agents (VS Code's agent mode, Cursor), on the workspace's Python once it is known.
  const mcp = registerMcpServer(context, vscode, { version: extensionVersion(context), python });
  python.current(vscode.workspace.workspaceFolders?.[0]?.uri);
  const mcpCommands = new McpCommands(context, vscode, { registered: mcp });

  context.subscriptions.push(
    vscode.commands.registerCommand('codemap.copyMcpConfig', () => mcpCommands.copyConfiguration()),
    vscode.commands.registerCommand('codemap.addMcpConfig', () => mcpCommands.addToWorkspace()),
    vscode.commands.registerCommand('codemap.open', (uri) => controller.open(uri instanceof vscode.Uri ? uri : undefined)),
    vscode.commands.registerCommand('codemap.chooseTarget', () => controller.chooseTarget()),
    vscode.commands.registerCommand('codemap.refresh', () => controller.analyze({ preserve: true })),
    vscode.commands.registerCommand('codemap.openInBrowser', () => controller.openInBrowser()),
    vscode.commands.registerCommand('codemap.revealInMap', editorCommand((editor) => controller.revealAt(editor))),
    vscode.commands.registerCommand('codemap.callFlow', editorCommand((editor) => controller.flowAt(editor))),
    vscode.workspace.onDidSaveTextDocument((document) => controller.onFileChanged(document.uri.fsPath)),
    vscode.workspace.onDidCreateFiles((event) => event.files.forEach((uri) => controller.onFileChanged(uri.fsPath))),
    vscode.workspace.onDidDeleteFiles((event) => event.files.forEach((uri) => controller.onFileChanged(uri.fsPath))),
    vscode.workspace.onDidRenameFiles((event) => event.files.forEach(({ oldUri, newUri }) => {
      controller.onFileChanged(oldUri.fsPath);
      controller.onFileChanged(newUri.fsPath);
    })),
    ...(typeof vscode.workspace.onDidGrantWorkspaceTrust === 'function' ? [vscode.workspace.onDidGrantWorkspaceTrust(() => controller.onTrustGranted())] : []),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      // VS Code restarted with the map open: bring it back with the last graph, then refresh it.
      async deserializeWebviewPanel(panel) {
        if (controller.panel) return panel.dispose();
        controller.adopt(panel);
        if (controller.target) {
          controller.showCached(controller.target);
          await controller.analyze({ preserve: !!controller.doc });
        }
      },
    }),
  );

  return { controller, mcp };
}

function extensionVersion(context) {
  try {
    return context.extension?.packageJSON?.version ?? JSON.parse(fs.readFileSync(path.join(context.extensionPath, 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

function deactivate() {}

module.exports = { activate, deactivate, CodeMapController, fingerprint, isSourceFile, listsCSharpProjects, targetRoot };
