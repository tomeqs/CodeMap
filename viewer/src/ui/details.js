import { EDGE_KINDS, kindColor } from '../data/palette.js';
import { METRICS } from '../data/model.js';
import { LIFETIME_COLORS } from '../data/di.js';
import { entryMethodsOf, flowIndex } from '../data/flow.js';
import { FOCUS_VIEWS, dependencyTree, kindsText, treeJson, treeMarkdown, treeSummary } from '../data/dependencies.js';
import { exceptionName, frameWhere, framesOf } from '../data/stacktrace.js';
import { fmt, h, readPlace, restorePlace, shortName } from './dom.js';
import { host } from '../data/host.js';

const METRICS_BY_LEVEL = {
  project: ['types', 'loc', 'complexity', 'files', 'lines', 'ca', 'ce', 'instability', 'abstractness', 'distance'],
  namespace: ['types', 'loc', 'complexity', 'ca', 'ce', 'instability', 'abstractness', 'distance'],
  type: ['loc', 'complexity', 'maxComplexity', 'members', 'methods', 'properties', 'fields', 'ca', 'ce', 'instability', 'dit', 'noc', 'commits', 'churn', 'authors', 'ageDays', 'hotspot'],
  member: ['loc', 'complexity', 'parameters', 'fanIn', 'fanOut'],
};

const METRIC_SHORT = {
  loc: 'LOC', complexity: 'complexity', maxComplexity: 'max cx', members: 'members', methods: 'methods', properties: 'props',
  fields: 'fields', ca: 'used by (Ca)', ce: 'uses (Ce)', instability: 'instability', dit: 'inheritance', noc: 'subclasses',
  commits: 'commits', churn: 'lines changed', authors: 'authors', ageDays: 'days since change', hotspot: 'hotspot',
  types: 'types', files: 'files', lines: 'lines', abstractness: 'abstractness', distance: 'distance', parameters: 'params',
  fanIn: 'callers', fanOut: 'callees',
};

/** Clipboard writes can be refused (sandboxed frames, old browsers): fall back to selecting the path. */
function copyText(event, text) {
  event.preventDefault();
  const link = event.currentTarget;
  const selectPath = () => {
    const code = link.parentElement?.querySelector('code');
    if (code) window.getSelection()?.selectAllChildren(code);
  };
  try {
    const result = navigator.clipboard?.writeText(text);
    if (result) result.then(() => (link.textContent = 'copied'), selectPath);
    else selectPath();
  } catch {
    selectPath();
  }
}

const MAX_ROWS = 500;

/** Markdown to the clipboard (through the extension in VS Code); refused, the text is shown selected to copy by hand. */
export function copyMarkdown(button, text) {
  if (host) {
    host.copy(text);
    return;
  }

  const fallback = () => {
    const area = h('textarea', { class: 'copy-fallback', readonly: true, rows: 6 });
    area.value = text;
    button.closest('.section').append(area);
    area.select();
    button.textContent = 'Press Ctrl+C';
  };
  try {
    const result = navigator.clipboard?.writeText(text);
    if (result) result.then(() => (button.textContent = 'Copied'), fallback);
    else fallback();
  } catch {
    fallback();
  }
}

/** A save dialog in VS Code, a download elsewhere. */
function saveJson(name, content) {
  if (host) return host.save(name, content, 'application/json');
  const a = h('a', { href: URL.createObjectURL(new Blob([content], { type: 'application/json' })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const TAG_CLASS = { 'in-cycle': 'danger', hotspot: 'danger', unused: 'warn', test: 'ok', 'test-project': 'ok', entrypoint: 'ok' };

/** Right-hand panel describing the selected node and its relationships. */
export class DetailsPanel {
  constructor(el, app) {
    this.el = el;
    this.app = app;
  }

  hide() {
    this.el.classList.add('hidden');
    this.node = null;
  }

  /** Empties the panel, all but its resize handle. */
  empty() {
    for (const child of [...this.el.children]) if (!child.classList.contains('resize-handle')) child.remove();
    return this.el;
  }

  show(node, unitLevel) {
    // The same element shown again (another highlight, a live update): the reader keeps their place in it.
    const same = this.node?.id === node.id && !this.el.classList.contains('hidden');
    const place = same ? readPlace(this.el, this.el.querySelector('.body')) : null;
    this.node = node;
    const app = this.app;
    const model = app.model;
    this.empty().classList.remove('hidden');

    const color = kindColor(node.kind);
    this.el.append(
      h('div', { class: 'head' },
        h('div', { class: 'kind' }, h('span', { class: 'dot', style: { background: color, color } }),
          [node.accessibility, node.modifiers?.join(' '), node.kind, node.external ? '(external)' : ''].filter(Boolean).join(' ')),
        h('h2', {}, shortName(node)),
        node.fullName && node.fullName !== node.name ? h('div', { class: 'full' }, node.fullName) : null,
        h('button', { class: 'close small', title: 'Close (Esc)', onClick: () => app.select(null) }, '✕'),
      ),
    );

    const body = h('div', { class: 'body' });
    this.el.append(body);

    if (node.signature) body.append(h('div', { class: 'sig' }, node.signature));
    if (node.doc) body.append(h('div', { class: 'doc' }, node.doc));
    if (node.baseType && node.kind !== 'interface') body.append(h('div', { class: 'small muted' }, 'base: ', h('code', {}, node.baseType)));

    if (node.location) {
      const root = model.doc.source?.root;
      const abs = root ? `${root.replace(/\\/g, '/').replace(/\/$/, '')}/${node.location.file}` : node.location.file;
      const open = (e) => {
        e.preventDefault();
        host.openFile(node.location.file, node.location.line);
      };
      body.append(
        host
          ? h('div', { class: 'loc-line' },
            h('a', { href: '#', class: 'code-link', title: 'Open in the editor (or double-click the node)', onClick: open }, h('code', {}, `${node.location.file}:${node.location.line}`)),
            h('a', { href: '#', title: 'Open in the editor', onClick: open }, 'Open'),
          )
          : h('div', { class: 'loc-line' },
            h('code', {}, `${node.location.file}:${node.location.line}`),
            root ? h('a', { href: `vscode://file/${encodeURI(abs)}:${node.location.line}`, title: 'Open in VS Code' }, 'VS Code') : null,
            h('a', { href: '#', title: 'Copy path', onClick: (e) => copyText(e, `${abs}:${node.location.line}`) }, 'copy'),
          ),
      );
      if (node.extraLocations?.length) body.append(h('div', { class: 'small faint' }, `+ ${node.extraLocations.length} more declaration(s): `, node.extraLocations.map((l) => l.file).join(', ')));
    }

    const chips = [...(node.tags ?? []), ...(node.attributes ?? []).map((a) => '[' + a + ']')];
    if (chips.length) body.append(h('div', { class: 'chips' }, chips.map((t) => h('span', { class: 'chip ' + (TAG_CLASS[t] ?? '') }, t))));

    const metricNames = (METRICS_BY_LEVEL[node.level] ?? []).filter((m) => node.metrics?.[m] !== undefined);
    if (metricNames.length) {
      body.append(
        h('div', { class: 'metrics' },
          metricNames.map((m) =>
            h('div', { class: 'metric', title: METRICS[m]?.label ?? m }, h('div', { class: 'v' }, fmt(node.metrics[m])), h('div', { class: 'n' }, METRIC_SHORT[m] ?? m)),
          ),
        ),
      );
    }

    // ---------------------------------------------------------------- actions
    const isUnit = app.view.byId?.has(node.id);
    const buttons = [];
    if (isUnit) {
      buttons.push(h('button', { class: 'small', onClick: () => app.view.focus(node.id) }, '◎ Focus'));
      buttons.push(h('button', { class: 'small', title: 'Direct neighbours', onClick: () => app.highlightMode('neighbors') }, 'Neighbours'));
      buttons.push(h('button', { class: 'small', title: 'Everything this depends on, transitively', onClick: () => app.highlightMode('dependencies') }, 'Dependencies ↓'));
      buttons.push(h('button', { class: 'small', title: 'Everything that depends on this – what breaks if it changes', onClick: () => app.highlightMode('dependents') }, 'Impact ↑'));
      buttons.push(h('button', { class: 'small', title: 'Then click (or Shift+click) another node', onClick: () => app.startPath() }, 'Path to…'));
    }

    if (!node.external && ['method', 'constructor', 'property', 'function'].includes(node.kind) && flowIndex(model).calls.has(node.id)) {
      buttons.push(h('button', { class: 'small', title: 'Follow what this method calls, step by step (E)', onClick: () => app.showFlow([node.id]) }, 'Call flow ↘'));
    } else if ((node.level === 'type' || node.ownerNode === node) && !node.external && entryMethodsOf(model, node).length) {
      buttons.push(h('button', { class: 'small', title: 'Follow the calls of its entry methods (actions, ExecuteAsync…)', onClick: () => app.showFlow([node.id]) }, 'Call flow ↘'));
    }

    const words = model.labels;
    if (node.level === 'project' && node.kind === 'project') buttons.push(h('button', { class: 'small', onClick: () => app.drill(node.id) }, `Open ${words.namespace[1].toLowerCase()} ⤵`));
    if (node.level === 'namespace') buttons.push(h('button', { class: 'small', onClick: () => app.drill(node.id) }, `Open ${words.type[1].toLowerCase()} ⤵`));
    if (node.level === 'type' && !node.external && model.childrenOf(node.id).some((c) => c.level === 'member')) {
      buttons.push(h('button', { class: 'small', onClick: () => app.drill(node.id) }, `Show ${words.member[1].toLowerCase()} ⤵`));
    }

    if (!app.isHidden(node)) buttons.push(h('button', { class: 'small', title: 'Take it off the map with its links (H) · Filters › Hidden shows it again', onClick: () => app.hide(node.id) }, 'Hide'));
    if (buttons.length) body.append(h('div', { class: 'btns' }, buttons));
    if (app.statusLine) body.append(h('div', { class: 'small muted' }, app.statusLine));
    const mode = app.selection?.nodeId === node.id ? app.selection.mode : null;
    if (mode === 'dependencies' || mode === 'dependents') this.dependencySection(body, node, mode);
    this.traceFramesSection(body, node);

    this.diSection(body, node);
    this.couplingSection(body, node);

    // ---------------------------------------------------------------- relationships
    const { outgoing, incoming } = model.relations(node.id, unitLevel ?? node.level);
    body.append(this.relationSection('Depends on →', outgoing));
    body.append(this.relationSection('← Used by', incoming));

    // ---------------------------------------------------------------- children
    const children = model.childrenOf(node.id).filter((c) => !c.external);
    if (children.length) {
      const groups = new Map();
      for (const c of children) {
        if (!groups.has(c.kind)) groups.set(c.kind, []);
        groups.get(c.kind).push(c);
      }

      const section = h('div', { class: 'section' }, h('h3', {}, node.level === 'type' ? 'Members' : 'Contains'));
      for (const [kind, list] of groups) {
        list.sort((a, b) => (b.metrics.loc ?? 0) - (a.metrics.loc ?? 0) || a.name.localeCompare(b.name));
        section.append(this.group(kind, kindColor(kind), list.map((n) => ({ node: n, weight: n.metrics.complexity ?? n.metrics.types ?? '' })), list.length < 12));
      }

      body.append(section);
    }

    if (place) restorePlace(this.el, place, body);
  }

  /**
   * Dependencies ↓ / Impact ↑ as a tree over the whole map: what it holds, the first step open, deeper ones folded.
   * Show only these, Markdown and JSON take every element, also those past the rows drawn.
   */
  dependencySection(body, node, direction) {
    const app = this.app;
    const model = app.model;
    const tree = dependencyTree(model, node.id, app.state, direction);
    if (!tree?.start.length) return;
    const section = h('div', { class: 'section deps' },
      h('h3', { title: 'Over the whole map, at the map\'s level, with the relationships enabled in Filters (change coupling aside)' }, direction === 'dependencies' ? 'Dependencies ↓' : 'Impact ↑'),
      h('div', { class: 'small muted' }, treeSummary(model, tree)),
    );
    const buttons = [];
    const s = app.state;
    if (tree.found && FOCUS_VIEWS.has(s.view)) {
      const shown = s.focus?.root === node.id && s.focus.direction === direction;
      buttons.push(shown
        ? h('button', { class: 'small', onClick: () => app.showAll() }, 'Show all')
        : h('button', { class: 'small primary', title: 'Keep only these on the map', onClick: () => app.showOnly(node.id, direction) }, 'Show only these'));
    }

    if (tree.found) {
      const name = `${node.name.replace(/[^\w.-]+/g, '_')}.${direction}`;
      buttons.push(h('button', { class: 'small', title: 'An indented list: name, namespace, relationship, file:line', onClick: (e) => copyMarkdown(e.currentTarget, treeMarkdown(model, tree)) }, 'Copy as Markdown'));
      // Downloads are blocked inside sandboxed frames (embedded previews), as for Data › Download JSON.
      if (host || window.self === window.top) buttons.push(h('button', { class: 'small', title: 'Format codemap-dependencies (see the docs)', onClick: () => saveJson(`${name}.json`, treeJson(model, tree)) }, 'Save as JSON'));
    }

    if (buttons.length) section.append(h('div', { class: 'btns' }, buttons));
    if (tree.found) section.append(this.dependencyList(tree, tree.start.length === 1 ? tree.start[0] : null));
    body.append(section);
  }

  /** The frames of the pasted stack trace that ran in this element: where, at which line, and what threw there. */
  traceFramesSection(body, node) {
    const app = this.app;
    const hits = framesOf(app.trace, node.id);
    if (!hits.length) return;
    const root = app.model.doc.source?.root;
    const section = h('div', { class: 'section' }, h('h3', { title: 'The frames of the stack trace in this element' }, `In the stack trace (${hits.length})`));
    for (const { exception, frame } of hits) {
      const thrown = frame.index === 0 && app.trace.throwSites.has(node.id);
      const where = frame.file ? `${frame.file.replace(/\\/g, '/').split('/').slice(-2).join('/')}:${frame.line}` : '';
      const abs = root && node.location ? `${root.replace(/\\/g, '/').replace(/\/$/, '')}/${node.location.file}` : null;
      const line = frameWhere(frame)?.line;
      const open = host
        ? h('a', { href: '#', title: 'Open the frame\'s line in the editor', onClick: (e) => (e.preventDefault(), app.openFrame(frame)) }, 'Open')
        : abs && line ? h('a', { href: `vscode://file/${encodeURI(abs)}:${line}`, title: 'Open in VS Code' }, 'VS Code') : null;
      section.append(
        h('div', { class: 'trace-hit' + (thrown ? ' throws' : '') },
          h('div', {}, h('b', {}, `Frame ${frame.index + 1}`), ` of ${exceptionName(exception)}`, thrown ? h('span', { class: 'chip danger' }, 'thrown here') : null),
          h('div', { class: 'loc-line' }, where ? h('code', {}, where) : null, open),
          frame.note ? h('div', { class: 'small muted' }, frame.note) : null,
          frame.status === 'file' ? h('div', { class: 'small muted' }, 'Found by its file and line: the frame names another method (renamed, or an older build).') : null,
          frame.lineOutside ? h('div', { class: 'small warn-text' }, `Line ${frame.line} is outside it now: the code changed since that build.`) : null,
          exception.message && frame.index === 0 ? h('div', { class: 'small muted trace-message' }, exception.message.split('\n')[0]) : null,
        ),
      );
    }

    body.append(section);
  }

  /** One step of the tree: the elements reached from `parent` (from the start when it is several elements). */
  dependencyList(tree, parent) {
    const list = h('div', { class: 'dep-list' });
    const items = parent ? tree.children.get(parent) ?? [] : tree.start.flatMap((id) => tree.children.get(id) ?? []);
    for (const item of items.slice(0, MAX_ROWS)) {
      const n = item.node;
      const row = [
        h('span', { class: 'dot', style: { background: kindColor(n.kind) } }),
        h('a', { href: '#', class: 'name', title: `${n.fullName ?? n.name} · show it on the map`, onClick: (e) => (e.preventDefault(), this.showOnMap(n.id)) }, shortName(n)),
        h('span', { class: 'via' }, kindsText(item.kinds)),
      ];
      const deeper = tree.children.get(item.id)?.length;
      if (!deeper) {
        list.append(h('div', { class: 'dep-row' }, row));
        continue;
      }

      // Deeper steps are folded and drawn when opened.
      const fold = h('details', { class: 'dep', 'data-key': item.id }, h('summary', { class: 'dep-row' }, row, h('span', { class: 'count' }, deeper)));
      fold.addEventListener('toggle', () => {
        if (fold.open && !fold.querySelector(':scope > .dep-list')) fold.append(this.dependencyList(tree, item.id));
      });
      list.append(fold);
    }

    if (items.length > MAX_ROWS) list.append(h('div', { class: 'small faint' }, `… ${items.length - MAX_ROWS} more here: the Markdown and the JSON have all of them`));
    return list;
  }

  /** A row of the tree: the camera goes to it when it is on the map, else the map shows it. */
  showOnMap(id) {
    const app = this.app;
    if (app.view.byId?.has(id)) app.view.focus(id);
    else app.reveal(id);
  }

  /** How the container builds this type: registrations, what its constructor receives, problems. */
  diSection(body, node) {
    const di = this.app.model.doc.analysis?.di;
    if (!di || node.level !== 'type') return;
    const model = this.app.model;
    const name = (id) => (model.get(id) ? shortName(model.get(id)) : String(id).split('<')[0].split('.').pop());
    // A service as written: ILookup<Kind> for a closed generic one.
    const serviceName = (s) => {
      const base = s.external ? s.service.split('<')[0].split('.').pop() : name(s.service);
      return s.typeArguments ? `${base.split('<')[0]}<${s.typeArguments.map((t) => t.replace(/\b\w+\./g, '')).join(', ')}>` : base;
    };
    const registrations = di.registrations.filter((r) => r.implementation === node.id || r.service === node.id);
    const dependencies = di.dependencies.filter((d) => d.consumer === node.id);
    const issues = di.issues.filter((i) => i.consumer === node.id);
    if (!registrations.length && !dependencies.length) return;

    const section = h('div', { class: 'section' }, h('h3', {}, 'Dependency injection'));
    for (const issue of issues) section.append(h('div', { class: `issue ${issue.severity}` }, h('div', { class: 'small' }, issue.message)));

    for (const r of registrations) {
      const asService = r.service === node.id && r.implementation && r.implementation !== node.id;
      const text = asService
        ? `implemented by ${name(r.implementation)}`
        : r.service === node.id || !r.service ? 'registered as itself' : `registered for ${serviceName(r)}`;
      const where = r.registeredIn ? ` · in ${name(r.registeredIn)}` : '';
      const target = r.registeredIn ?? (asService ? r.implementation : null);
      section.append(
        h('div', { class: 'di-row', title: r.location ? `${r.location.file}:${r.location.line}` : '', onClick: () => target && this.app.reveal(target) },
          h('span', { class: 'life', style: { color: LIFETIME_COLORS[r.effective ?? r.lifetime] }, title: r.effective ? `declared ${r.lifetime}, the container makes it ${r.effective}` : '' },
            r.effective ? `${r.lifetime} → ${r.effective}` : r.lifetime),
          h('span', {}, text + where),
          r.kind !== 'type' ? h('span', { class: 'faint' }, r.kind) : null,
        ),
      );
    }

    if (dependencies.length) {
      section.append(h('div', { class: 'small muted', style: { marginTop: '6px' } }, 'Constructor receives'));
      for (const d of dependencies) {
        const implementations = d.implementations.map(name).join(', ');
        const issue = issues.find((i) => i.service === d.service);
        section.append(
          h('div', { class: 'di-row', onClick: () => !d.external && this.app.reveal(d.implementations[0] ?? d.service) },
            h('span', { class: 'life', style: { color: LIFETIME_COLORS[d.lifetime] ?? 'var(--faint)' } }, d.lifetime ?? (d.external ? 'framework' : '–')),
            h('span', {}, (d.many ? 'all ' : '') + serviceName(d)),
            implementations && implementations !== name(d.service) ? h('span', { class: 'faint' }, '→ ' + implementations) : null,
            issue ? h('span', { class: 'chip ' + (issue.severity === 'error' ? 'danger' : 'warn') }, issue.kind.replace('-', ' ')) : null,
          ),
        );
      }
    }

    body.append(section);
  }

  /** Types that change in the same commits (git history). */
  couplingSection(body, node) {
    const pairs = (this.app.model.doc.analysis?.changeCoupling ?? []).filter((c) => c.source === node.id || c.target === node.id);
    if (!pairs.length) return;
    const section = h('div', { class: 'section' }, h('h3', { title: 'Modified in the same commits' }, 'Changes together with'));
    for (const pair of pairs) {
      const other = this.app.model.get(pair.source === node.id ? pair.target : pair.source);
      if (!other) continue;
      section.append(
        h('div', { class: 'di-row', onClick: () => this.app.showCoupling(pair) },
          h('span', {}, shortName(other)),
          h('span', { class: 'faint' }, `${pair.sharedCommits} commits · ${Math.round(pair.strength * 100)}%`),
          pair.hidden ? h('span', { class: 'chip warn', title: 'Neither type references the other' }, 'no code dependency') : null,
        ),
      );
    }

    body.append(section);
  }

  relationSection(title, buckets) {
    const kinds = Object.keys(buckets).sort((a, b) => buckets[b].size - buckets[a].size);
    const section = h('div', { class: 'section' }, h('h3', {}, title));
    if (!kinds.length) {
      section.append(h('div', { class: 'small faint' }, 'nothing'));
      return section;
    }

    for (const kind of kinds) {
      const entries = [...buckets[kind].values()].sort((a, b) => b.weight - a.weight);
      section.append(this.group(EDGE_KINDS[kind]?.label ?? kind, EDGE_KINDS[kind]?.color, entries, entries.length <= 8));
    }

    return section;
  }

  group(title, swatch, entries, open) {
    const details = h('details', { class: 'rel-group', open },
      h('summary', {}, h('span', { class: 'swatch', style: { background: swatch ?? '#888' } }), title, h('span', { class: 'count' }, entries.length)),
    );
    for (const entry of entries.slice(0, 60)) {
      const n = entry.node;
      // Hidden ones stay listed (it is the code's relationship), faint: a click shows them again.
      const hidden = this.app.isHidden(n);
      details.append(
        h('div', { class: hidden ? 'rel-item is-hidden' : 'rel-item', title: n.fullName ?? n.name, onClick: () => this.app.reveal(n.id) },
          h('span', { class: 'name' }, shortName(n)),
          hidden ? h('span', { class: 'chip' }, 'hidden') : null,
          entry.weight !== '' ? h('span', { class: 'w' }, entry.weight) : null,
        ),
      );
    }

    if (entries.length > 60) details.append(h('div', { class: 'small faint', style: { paddingLeft: '14px' } }, `… ${entries.length - 60} more`));
    return details;
  }
}
