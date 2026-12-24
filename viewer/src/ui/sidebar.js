import { EDGE_KINDS, KIND_COLORS, KIND_SHAPES, SHAPE_GLYPHS, TAG_COLORS, edgeColor, kindColor, turboCss } from '../data/palette.js';
import { LIFETIMES } from '../data/di.js';
import { VIOLATION_COLORS } from '../views/galaxy.js';
import { METRICS, defaultEdgeKinds, serializeDoc } from '../data/model.js';
import { clear, fmt, h, readPlace, restorePlace, shortName } from './dom.js';
import { host } from '../data/host.js';
import { rememberRenderer, rendererPreference } from '../gpu/renderer.js';
import { layoutKind } from '../layout/engine.js';
import { traceSection } from './trace.js';

/** Left panel: filters, insights (cycles, hotspots, dead code...) and data info. */
export class Sidebar {
  constructor(app) {
    this.app = app;
    this.filters = document.getElementById('tab-filters');
    this.insights = document.getElementById('tab-insights');
    this.about = document.getElementById('tab-about');
    /** How far each hidden tab was scrolled when it was left (a hidden element has no scroll position). */
    this.scrolls = new Map();

    document.querySelectorAll('#left .tabs button').forEach((button) =>
      button.addEventListener('click', () => {
        document.querySelectorAll('#left .tabs button').forEach((b) => b.classList.toggle('active', b === button));
        for (const tab of ['filters', 'insights', 'about']) {
          const el = document.getElementById('tab-' + tab);
          const shown = tab === button.dataset.tab;
          if (!shown && !el.classList.contains('hidden')) this.scrolls.set(el, el.scrollTop);
          el.classList.toggle('hidden', !shown);
          if (shown && this.scrolls.has(el)) el.scrollTop = this.scrolls.get(el);
        }
      }),
    );
  }

  render() {
    this.renderFilters();
    this.renderInsights();
    this.renderAbout();
  }

  /**
   * Builds a tab again where the reader was: a changed filter does not send the list back to the top, the open groups
   * stay open and the ticked box keeps the keyboard focus.
   */
  rebuild(el, build) {
    const shown = !el.classList.contains('hidden');
    const place = readPlace(el);
    build(clear(el));
    if (shown) return restorePlace(el, place);
    restorePlace(el, { ...place, scrollTop: undefined, focus: null });
  }

  renderFilters() {
    this.rebuild(this.filters, (el) => this.buildFilters(el));
  }

  renderInsights() {
    this.rebuild(this.insights, (el) => this.buildInsights(el));
  }

  renderAbout() {
    this.rebuild(this.about, (el) => this.buildAbout(el));
  }

  // ------------------------------------------------------------------ filters

  buildFilters(el) {
    const { app } = this;
    const { model, state } = app;
    const metricOptions = Object.entries(METRICS).filter(([key]) => model.nodes.some((n) => n.metrics[key] !== undefined));

    const select = (value, options, onChange) =>
      h('select', { onChange: (e) => onChange(e.target.value) }, options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));

    const colorOptions = [
      ['project', `${model.labels.project[0]} / ${model.labels.namespace[0].toLowerCase()}`],
      ['kind', 'Kind (class, interface…)'],
      ['role', 'Role (controller, repository…)'],
      ['cycles', 'Cycles & unused code'],
      ...(model.doc.analysis?.di ? [['lifetime', 'DI lifetime']] : []),
      ...metricOptions.map(([k, m]) => [k, m.label]),
    ];

    if (state.view === 'flow') el.append(this.flowSection());
    if (this.showsTrace()) el.append(traceSection(app));

    const appearance = h('div', { class: 'section' }, h('h3', {}, 'Appearance'));
    appearance.append(h('div', { class: 'row' }, h('label', {}, 'Colour'), select(state.colorMode, colorOptions, (v) => app.setState({ colorMode: v }, 'recolor'))));
    if (state.view !== 'city') {
      appearance.append(h('div', { class: 'row' }, h('label', {}, 'Size'), select(state.sizeMetric, metricOptions.map(([k, m]) => [k, m.label]), (v) => app.setState({ sizeMetric: v }))));
      if (state.view === 'matrix') {
        appearance.append(h('div', { class: 'row', title: 'How tall a dependency stands: by its number of references' }, h('label', {}, 'Columns'),
          select(state.matrixHeight ?? 'log', [['log', 'Weight (log scale)'], ['linear', 'Weight (linear)']], (v) => app.setState({ matrixHeight: v }))));
      }
    } else {
      appearance.append(h('div', { class: 'row' }, h('label', {}, 'Height'), select(state.heightMetric, metricOptions.map(([k, m]) => [k, m.label]), (v) => app.setState({ heightMetric: v }))));
      appearance.append(h('div', { class: 'row' }, h('label', {}, 'Footprint'), select(state.footprintMetric, metricOptions.map(([k, m]) => [k, m.label]), (v) => app.setState({ footprintMetric: v }))));
    }

    const toggle = (label, checked, onChange, title) =>
      h('label', { class: 'toggle-row', title }, h('span', {}, label), h('input', { type: 'checkbox', checked, onChange: (e) => onChange(e.target.checked) }));

    appearance.append(toggle('Labels', state.labels, (v) => app.setState({ labels: v }, 'options')));
    const motionOptions = [['living', 'Living'], ['calm', 'Calm (battery)'], ['off', 'Off']];
    appearance.append(h('div', { class: 'row', title: 'Living: the map always moves (twinkling sky, flowing links). Calm: decoration slows down and stops when you are away. Off: nothing moves by itself.' }, h('label', {}, 'Motion'),
      select(app.stage.motion, motionOptions, (v) => app.setMotion(v))));
    const particleOptions = [['0', 'Off'], ['0.34', 'Few'], ['1', 'Normal'], ['2', 'Many']];
    if (state.view !== 'matrix') {
      appearance.append(h('div', { class: 'row', title: 'Particles flowing along links show the direction of dependencies' }, h('label', {}, 'Particles'),
        select(String(state.particles), particleOptions, (v) => app.setState({ particles: Number(v) }, 'options'))));
    }

    if (state.view === 'matrix') {
      // a matrix has no links to animate or a layout to turn
    } else if (state.view !== 'city') {
      appearance.append(toggle('Flow particles on all links', state.flowAll, (v) => app.setState({ flowAll: v }, 'options')));
      appearance.append(toggle('Auto-rotate', state.autoRotate, (v) => app.setState({ autoRotate: v }, 'options')));
    } else {
      appearance.append(toggle('Show all relationships as arcs', state.allArcs, (v) => app.setState({ allArcs: v }, 'options')));
    }

    if (model.hasTests) appearance.append(toggle('Include tests', state.showTests, (v) => app.setState({ showTests: v })));
    if (model.hasExternal || model.hasPackages) appearance.append(toggle(`Include external (${model.labels.external})`, state.showExternal, (v) => app.setState({ showExternal: v })));
    el.append(appearance);

    // relationship kinds
    const kinds = [
      ...Object.keys(EDGE_KINDS).filter((k) => model.edgeKindCounts[k]),
      ...Object.keys(model.edgeKindCounts).filter((k) => !EDGE_KINDS[k]).sort(), // kinds another language brings
    ];
    const edges = h('div', { class: 'section' },
      h('h3', {}, 'Relationships',
        h('span', { class: 'links' },
          h('button', { onClick: () => app.setState({ edgeKinds: new Set(kinds) }, 'full') }, 'all'),
          h('button', { onClick: () => app.setState({ edgeKinds: defaultEdgeKinds(model) }, 'full') }, 'default'),
          h('button', { onClick: () => app.setState({ edgeKinds: new Set() }, 'full') }, 'none'),
        ),
      ),
    );
    for (const kind of kinds) {
      const info = EDGE_KINDS[kind] ?? { label: kind, hint: kind, color: '#' + edgeColor(kind).getHexString() };
      edges.append(
        h('label', { class: 'check', title: info.hint },
          h('input', {
            type: 'checkbox',
            checked: state.edgeKinds.has(kind),
            onChange: (e) => {
              const next = new Set(state.edgeKinds);
              if (e.target.checked) next.add(kind);
              else next.delete(kind);
              app.setState({ edgeKinds: next });
            },
          }),
          h('span', { class: 'swatch', style: { background: info.color, color: info.color } }),
          h('span', { class: 'name' }, info.label),
          h('span', { class: 'count' }, fmt(model.edgeKindCounts[kind])),
        ),
      );
    }

    edges.append(
      h('div', { class: 'row', title: 'Hide weak links (number of occurrences in code)' },
        h('label', {}, `Min. strength: ${state.minWeight}`),
        h('input', { type: 'range', min: 1, max: 20, value: state.minWeight, onChange: (e) => app.setState({ minWeight: Number(e.target.value) }) }),
      ),
    );
    el.append(edges);

    // projects
    if (model.projects.length > 1) {
      const projects = h('div', { class: 'section' },
        h('h3', {}, 'Projects',
          h('span', { class: 'links' },
            h('button', { onClick: () => app.setState({ hiddenProjects: new Set() }) }, 'all'),
            h('button', { onClick: () => app.setState({ hiddenProjects: new Set(model.projects.map((p) => p.id)) }) }, 'none'),
          ),
        ),
      );
      for (const project of model.projects) {
        const css = '#' + project.baseColor.getHexString();
        projects.append(
          h('label', { class: 'check', title: project.fullName },
            h('input', {
              type: 'checkbox',
              checked: !state.hiddenProjects.has(project.id),
              onChange: (e) => {
                const next = new Set(state.hiddenProjects);
                if (e.target.checked) next.delete(project.id);
                else next.add(project.id);
                app.setState({ hiddenProjects: next });
              },
            }),
            h('span', { class: 'swatch', style: { background: css, color: css } }),
            h('span', { class: 'name' }, project.name),
            h('span', { class: 'count' }, fmt(project.metrics.types)),
          ),
        );
      }

      el.append(projects);
    }

    const hidden = this.hiddenSection();
    if (hidden) el.append(hidden);

    el.append(
      h('div', { class: 'section small faint' },
        h('div', {}, 'Drag – rotate · right-drag – pan · wheel – zoom'),
        h('div', {}, 'Click – select · double-click – drill in · Shift+click – path'),
        h('div', {}, 'Keys: / search · 1-4 level · Z auto zoom · G/C/L/D/E/T/M view · F fit · H hide · Esc back'),
        h('div', {}, 'Ctrl+V on the map: a stack trace in the Trace view'),
      ),
    );
  }

  /** The Stack trace panel: in the Trace view, and while the map shows only the trace's methods. */
  showsTrace() {
    const { app } = this;
    return app.state?.view === 'trace' || (!!app.trace && !!app.state?.focus?.trace);
  }

  /** What the user took off the map (Hide, H): each can be shown again; a click on its name shows it on the map. */
  hiddenSection() {
    const { app } = this;
    const { model, state } = app;
    const ids = model.hiddenPresent(state.hidden);
    if (!ids.length) return null;
    const section = h('div', { class: 'section hidden-list' },
      h('h3', { title: 'Taken off the map with their links (Hide, H); remembered for this map' }, `Hidden (${ids.length})`,
        h('span', { class: 'links' }, h('button', { onClick: () => app.unhide() }, 'show all')),
      ),
    );
    for (const id of ids.slice(0, 200)) {
      const node = model.get(id);
      const color = kindColor(node.kind);
      section.append(
        h('div', { class: 'check', title: node.fullName ?? node.name },
          h('span', { class: 'swatch', style: { background: color, color } }),
          h('a', { href: '#', class: 'name', title: 'Show it on the map', onClick: (e) => (e.preventDefault(), app.reveal(id)) }, shortName(node)),
          h('span', { class: 'count' }, node.kind),
          h('button', { class: 'small', title: 'Show it again', onClick: () => app.unhide([id]) }, 'show'),
        ),
      );
    }

    if (ids.length > 200) section.append(h('div', { class: 'small faint' }, `… ${ids.length - 200} more`));
    return section;
  }

  /** Call-flow controls: the entry point, how deep to follow calls, the sequence diagram. */
  flowSection() {
    const { app } = this;
    const { model, state } = app;
    const roots = state.flowRoots.map((id) => model.get(id)).filter(Boolean);
    const entries = app.getEntryPoints();
    const section = h('div', { class: 'section' },
      h('h3', { title: 'Calls followed in source order, through interfaces to the implementation the DI container injects' }, 'Call flow'),
      h('div', { class: 'flow-roots' }, roots.map((n) => h('span', { class: 'chip', title: n.fullName ?? n.name }, shortName(n)))),
      h('div', { class: 'row', title: 'How many calls deep to follow' },
        h('label', {}, `Depth limit: ${state.flowDepth}`),
        h('input', { type: 'range', min: 1, max: 16, value: state.flowDepth, onChange: (e) => app.setState({ flowDepth: Number(e.target.value) }) }),
      ),
      h('div', { class: 'btns' },
        h('button', { class: 'small primary', onClick: () => app.sequence.show(app.flow) }, 'Sequence diagram'),
      ),
    );

    if (entries.length) {
      section.append(h('div', { class: 'small faint', style: { margin: '10px 0 4px' } }, 'Entry points (or select a method → “Call flow”):'));
      const select = h('select', { class: 'entry-select', onChange: (e) => e.target.value && app.showFlow([e.target.value]) },
        h('option', { value: '' }, 'Choose an entry point…'),
        groupBy(entries, (e) => e.title).map(([title, list]) =>
          h('optgroup', { label: title }, list.map((e) => h('option', { value: e.node.id, selected: roots.length && roots.every((r) => r.typeNode?.id === e.node.id || r.id === e.node.id) }, `${e.node.name} · ${e.methods.length} → ${e.reach} methods`))),
        ),
      );
      section.append(select);
    }

    return section;
  }

  // ------------------------------------------------------------------ insights

  buildInsights(el) {
    const { app } = this;
    const { model } = app;
    const analysis = model.doc.analysis ?? {};

    this.renderEntryInsights(el);
    this.renderDiInsights(el, analysis.di);
    this.renderLayerInsights(el, analysis.layers ?? []);
    this.renderCouplingInsights(el, analysis.changeCoupling ?? []);

    const cycles = analysis.cycles ?? [];
    const cycleSection = h('div', { class: 'section' }, h('h3', {}, `Dependency cycles (${cycles.length})`));
    if (!cycles.length) cycleSection.append(h('div', { class: 'small faint' }, 'No cycles – nice layering!'));
    for (const cycle of cycles.slice(0, 40)) {
      const names = cycle.nodes.map((id) => shortName(model.get(id)) || id);
      cycleSection.append(
        h('div', { class: 'cycle', onClick: () => app.showCycle(cycle) },
          h('div', {}, h('b', {}, cycle.level), ` · ${cycle.nodes.length} nodes`),
          h('div', { class: 'members' }, names.slice(0, 6).join(' ⇄ ') + (names.length > 6 ? ' …' : '')),
        ),
      );
    }

    el.append(cycleSection);

    const ranking = (title, items, hint, render = (i) => fmt(i.score)) => {
      if (!items?.length) return;
      const section = h('div', { class: 'section' }, h('h3', { title: hint }, title));
      for (const item of items.slice(0, 15)) {
        const node = model.get(item.id);
        if (!node) continue;
        section.append(
          h('div', { class: 'insight', title: node.fullName, onClick: () => app.reveal(node.id) },
            h('span', { class: 'swatch', style: { width: '8px', height: '8px', borderRadius: '50%', background: kindColor(node.kind), flex: 'none' } }),
            h('span', { class: 'name' }, shortName(node)),
            h('span', { class: 'score' }, render(item)),
          ),
        );
      }

      el.append(section);
    };

    ranking('Hotspots', analysis.hotspots, 'Complex code that changes often – the best refactoring candidates', (i) => (i.score * 100).toFixed(0) + '%');
    if (!analysis.hotspots?.length && !model.hasGit) el.append(h('div', { class: 'section small faint' }, 'Hotspots need git history (run codemap inside a git repository).'));
    ranking('Most complex types', analysis.mostComplex, 'Sum of cyclomatic complexity of members');
    ranking('Most depended upon', analysis.mostDepended, 'Afferent coupling: number of types that use it');

    const unused = analysis.unusedCandidates ?? [];
    if (unused.length) {
      const section = h('div', { class: 'section' }, h('h3', { title: 'Non-public symbols nothing refers to' }, `Possibly unused (${unused.length})`));
      for (const id of unused.slice(0, 40)) {
        const node = model.get(id);
        if (!node) continue;
        section.append(
          h('div', { class: 'insight', title: node.fullName, onClick: () => app.reveal(id) },
            h('span', { class: 'name' }, shortName(node)),
            h('span', { class: 'score' }, node.kind),
          ),
        );
      }

      el.append(section);
    }

    const roles = new Map();
    for (const node of model.nodes) {
      if (node.level !== 'type' || node.external) continue;
      for (const tag of node.tags) if (TAG_COLORS[tag]) roles.set(tag, (roles.get(tag) ?? 0) + 1);
    }

    if (roles.size) {
      const section = h('div', { class: 'section' }, h('h3', {}, 'Recognised roles'));
      section.append(
        h('div', { class: 'chips' },
          [...roles.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) =>
            h('span', { class: 'chip', style: { cursor: 'pointer', borderColor: TAG_COLORS[tag] }, onClick: () => app.setState({ colorMode: 'role' }, 'recolor') }, `${tag} ${count}`),
          ),
        ),
      );
      el.append(section);
    }
  }

  renderEntryInsights(el) {
    const { app } = this;
    const entries = app.getEntryPoints();
    if (!entries.length) return;
    const section = h('div', { class: 'section' },
      h('h3', { title: 'Where requests and jobs start: follow what they call, down to the database' }, `Entry points (${entries.length})`,
        h('span', { class: 'links' }, h('button', { onClick: () => app.setView('flow') }, 'open view')),
      ),
    );
    for (const entry of entries.slice(0, 12)) {
      section.append(
        h('div', { class: 'insight', title: `${entry.node.fullName}: ${entry.methods.map((m) => m.name).join(', ')}`, onClick: () => app.showFlow([entry.node.id]) },
          h('span', { class: 'chip role' }, entry.role),
          h('span', { class: 'name' }, entry.node.name),
          h('span', { class: 'score', title: 'methods reached' }, `→ ${entry.reach}`),
        ),
      );
    }

    el.append(section);
  }

  renderDiInsights(el, di) {
    if (!di) return;
    const { app } = this;
    const { model } = app;
    const counts = LIFETIMES.filter((l) => l.id !== 'missing')
      .map((l) => [l, di.registrations.filter((r) => (r.effective ?? r.lifetime) === l.id).length])
      .filter(([, n]) => n > 0);
    const section = h('div', { class: 'section' },
      h('h3', { title: 'Registrations found in code, resolved like the container would' }, 'Dependency injection',
        h('span', { class: 'links' }, h('button', { onClick: () => app.setView('di') }, 'open view')),
      ),
      h('div', { class: 'chips' }, counts.map(([l, n]) => h('span', { class: 'chip', style: { borderColor: l.color, color: l.color } }, `${n} ${l.title.toLowerCase()}`))),
    );
    if (!di.issues.length) section.append(h('div', { class: 'small faint' }, 'No captive dependencies or missing registrations.'));
    for (const issue of di.issues.slice(0, 30)) {
      const consumer = model.get(issue.consumer);
      section.append(
        h('div', { class: `issue ${issue.severity}`, title: issue.message, onClick: () => app.showDiIssue(issue) },
          h('div', { class: 'issue-head' },
            h('span', { class: 'chip ' + (issue.severity === 'error' ? 'danger' : issue.severity === 'info' ? 'note' : 'warn') }, issue.kind.replaceAll('-', ' ')),
            h('b', {}, consumer ? shortName(consumer) : issue.consumer),
          ),
          h('div', { class: 'small muted' }, issue.message),
        ),
      );
    }

    el.append(section);
  }

  renderLayerInsights(el, layering) {
    const { app } = this;
    const { model } = app;
    const info = layering.find((l) => l.level === 'namespace') ?? layering[0];
    if (!info) return;
    const section = h('div', { class: 'section' },
      h('h3', { title: 'Dependencies that point up in the computed layering: cutting them removes every cycle' }, `Upward dependencies (${info.upward.length})`,
        h('span', { class: 'links' }, h('button', { onClick: () => app.showLayers(info.level) }, 'open view')),
      ),
      h('div', { class: 'small faint' }, `${info.layers.length} ${info.level} layers over all dependency kinds (the view layers only the relationships enabled in Filters).`),
    );
    for (const edge of info.upward.slice(0, 20)) {
      const source = model.get(edge.source);
      const target = model.get(edge.target);
      section.append(
        h('div', { class: 'insight', title: `${source?.fullName ?? edge.source} → ${target?.fullName ?? edge.target}`, onClick: () => app.showUpward(info.level, edge.source, edge.target) },
          h('span', { class: 'name' }, `${shortName(source) || edge.source} → ${shortName(target) || edge.target}`),
          h('span', { class: 'score' }, `${edge.weight}×`),
        ),
      );
    }

    el.append(section);
  }

  renderCouplingInsights(el, coupling) {
    const hidden = coupling.filter((c) => c.hidden);
    if (!coupling.length) return;
    const { app } = this;
    const { model } = app;
    const section = h('div', { class: 'section' },
      h('h3', { title: 'Changed in the same commits although neither uses the other' }, `Hidden change coupling (${hidden.length})`),
    );
    if (!hidden.length) section.append(h('div', { class: 'small faint' }, 'Everything that changes together is also connected in code.'));
    for (const pair of hidden.slice(0, 20)) {
      const a = model.get(pair.source);
      const b = model.get(pair.target);
      section.append(
        h('div', { class: 'insight', title: `${pair.sharedCommits} shared commits · strength ${Math.round(pair.strength * 100)}%`, onClick: () => app.showCoupling(pair) },
          h('span', { class: 'name' }, `${shortName(a) || pair.source} ⇄ ${shortName(b) || pair.target}`),
          h('span', { class: 'score' }, `${pair.sharedCommits} · ${Math.round(pair.strength * 100)}%`),
        ),
      );
    }

    el.append(section);
  }

  // ------------------------------------------------------------------ data

  /** How the map is drawn and laid out on this machine, and a choice of renderer (applies after a reload). */
  renderGraphics(kv) {
    const stage = this.app.stage;
    const layout = this.app.view?.layout?.kind ?? layoutKind(Infinity, stage);
    const names = { webgpu: 'WebGPU', webgl: 'WebGL 2' };
    const choice = rendererPreference();
    const select = h('select', {
      onChange: (e) => {
        rememberRenderer(e.target.value);
        note.textContent = 'Reload the page to switch.';
      },
    }, ['auto', 'webgpu', 'webgl'].map((value) => h('option', { value, selected: value === choice }, value === 'auto' ? 'Automatic (WebGPU if available)' : names[value])));
    const note = h('div', { class: 'small faint' });
    return h('div', { class: 'section' }, h('h3', {}, 'Graphics'),
      kv([
        ['renderer', `${names[stage.backend] ?? '–'}${stage.software ? ' (software, no GPU)' : ''}`],
        ['GPU', stage.adapter],
        ['layout', ({ gpu: 'GPU compute', worker: 'web worker', main: 'main thread' }[layout] ?? layout) + (this.app.view?.layout?.mode === 'grid' ? ' (grid)' : '')],
      ]),
      h('label', { class: 'small' }, 'Renderer ', select),
      note,
      h('button', { class: 'small', title: 'Side-by-side 3D for AR glasses such as the XREAL 1S / One / One Pro', onClick: () => this.app.ar.openPanel() }, 'View in AR glasses…'),
    );
  }

  buildAbout(el) {
    const { model } = this.app;
    const doc = model.doc;
    const stats = doc.stats ?? {};
    const kv = (pairs) => h('div', { class: 'kv' }, pairs.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [h('div', { class: 'k' }, k), h('div', {}, v)]));

    el.append(...[
      h('div', { class: 'section' }, h('h3', {}, 'Source'),
        kv([
          ['name', doc.source?.name],
          ['kind', doc.source?.kind],
          ['path', h('code', { style: { wordBreak: 'break-all' } }, doc.source?.path ?? '')],
          ['generated', doc.generatedAt ? new Date(doc.generatedAt).toLocaleString() : ''],
          ['generator', `${doc.generator?.name ?? ''} ${doc.generator?.version ?? ''}`],
          ['format', `${doc.format} ${doc.version}`],
          ['git', doc.source?.git ? `${doc.source.git.branch} @ ${(doc.source.git.commit ?? '').slice(0, 8)} (${doc.source.git.commitsAnalyzed} commits)` : ''],
        ]),
      ),
      h('div', { class: 'section' }, h('h3', {}, 'Statistics'),
        kv(Object.entries(stats).filter(([k]) => !k.startsWith('edges.')).map(([k, v]) => [k, fmt(v)])),
      ),
      h('div', { class: 'section' }, h('h3', {}, 'Relationships'),
        kv(Object.entries(stats).filter(([k]) => k.startsWith('edges.')).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k.slice(6), fmt(v)])),
      ),
      this.renderGraphics(kv),
      // Downloads are blocked inside sandboxed frames (embedded previews), so only offer them top-level.
      (host || window.self === window.top) && h('div', { class: 'section' },
        h('button', {
          class: 'small',
          onClick: () => {
            if (host) return host.save(`${doc.source?.name ?? 'codemap'}.codemap.json`, serializeDoc(doc), 'application/json');
            const blob = new Blob([serializeDoc(doc)], { type: 'application/json' });
            const a = h('a', { href: URL.createObjectURL(blob), download: `${doc.source?.name ?? 'codemap'}.codemap.json` });
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          },
        }, 'Download JSON'),
      ),
    ].filter(Boolean));

    if (doc.analysis?.warnings?.length) {
      el.append(h('div', { class: 'section' }, h('h3', {}, `Warnings (${doc.analysis.warnings.length})`), doc.analysis.warnings.slice(0, 30).map((w) => h('div', { class: 'small faint' }, w))));
    }
  }
}

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }

  return [...groups];
}

/** Kinds in the palette's order, then any others. */
function orderedKinds(present) {
  return [...Object.keys(KIND_COLORS).filter((k) => present.has(k)), ...[...present].filter((k) => !(k in KIND_COLORS)).sort()];
}

const KIND_WORDS = { constructor: 'ctor', recordStruct: 'record struct', typeAlias: 'type alias' };

/** "● class · ◆ interface · …" for the kinds shown at a level. */
function shapeLegend(model, level) {
  const present = new Set(model.nodes.filter((n) => n.level === level && !n.external).map((n) => n.kind));
  const seen = new Set();
  const parts = [];
  for (const kind of orderedKinds(present)) {
    const word = KIND_WORDS[kind] ?? kind;
    if (seen.has(word)) continue;
    seen.add(word);
    parts.push(`${SHAPE_GLYPHS[KIND_SHAPES[kind] ?? 'sphere']} ${word}`);
  }

  return parts.slice(0, 8).join(' · ');
}

/** Bottom legend for the current colour mode. */
export function renderLegend(el, app) {
  const { model, state } = app;
  clear(el);
  const item = (color, label) => h('span', { class: 'li' }, h('span', { class: 'sw', style: { background: color, boxShadow: `0 0 6px ${color}` } }), label);
  const line = (color, label) => h('span', { class: 'li' }, h('span', { class: 'ln', style: { background: color, boxShadow: `0 0 6px ${color}` } }), label);
  switch (state.colorMode) {
    case 'project':
      for (const p of model.projects.slice(0, 14)) if (!state.hiddenProjects.has(p.id)) el.append(item('#' + p.baseColor.getHexString(), p.name));
      break;
    case 'kind': {
      const present = new Set(model.nodes.filter((n) => n.level === state.level || (state.view === 'city' && n.level === 'type')).map((n) => n.kind));
      for (const kind of orderedKinds(present)) el.append(item(kindColor(kind), kind));
      break;
    }
    case 'role':
      for (const [tag, color] of Object.entries(TAG_COLORS)) if (model.nodes.some((n) => n.tags.includes(tag))) el.append(item(color, tag));
      el.append(item('#3a4560', 'other'));
      break;
    case 'lifetime':
      for (const l of LIFETIMES.filter((x) => x.id !== 'missing')) el.append(item(l.color, l.title.toLowerCase()));
      el.append(item('#ff4545', 'DI problem'), item('#2c3550', 'not in the container'));
      break;
    case 'cycles':
      el.append(item('#ff5252', 'in a dependency cycle'), item('#ffd54f', 'possibly unused'), item('#35435f', 'other'));
      break;
    default: {
      const stops = Array.from({ length: 11 }, (_, i) => turboCss(0.08 + 0.92 * (i / 10))).join(',');
      el.append(
        h('span', { class: 'li' }, METRICS[state.colorMode]?.label ?? state.colorMode),
        h('span', { class: 'li' }, 'low', h('span', { class: 'ramp', style: { background: `linear-gradient(90deg, ${stops})` } }), 'high'),
      );
    }
  }

  if (state.view === 'layers') {
    el.append(line(VIOLATION_COLORS.error, 'upward dependency (against the layering)'));
  } else if (state.view === 'matrix') {
    el.append(item('#5fa8e0', 'dependency (taller, brighter: more references)'), item(VIOLATION_COLORS.error, 'against the layers (above the diagonal)'), line('#ff8a3d', 'cycle (framed block)'));
    el.append(h('span', { class: 'li faint' }, 'row uses column · height = number of references · bands = layers'));
    return;
  } else if (state.view === 'flow') {
    el.append(line(EDGE_KINDS.calls.color, 'calls'), line(EDGE_KINDS.implements.color, 'dispatch to implementation'), line(VIOLATION_COLORS.warning, 'recursion'));
    el.append(h('span', { class: 'li faint' }, 'top plane = entry point · each plane = one call deeper'));
    return;
  } else if (state.view === 'trace') {
    el.append(item('#ff4d4d', 'thrown here'), item('#ff9f43', 'wraps an inner exception'), line(EDGE_KINDS.calls.color, 'calls (frame to frame)'), line(VIOLATION_COLORS.warning, 'recursion'));
    el.append(h('span', { class: 'li faint' }, 'top plane = entry (last frame in the code) · each plane = one call deeper'));
    return;
  } else if (state.view === 'di') {
    for (const l of LIFETIMES) el.append(item(l.color, `${l.title} plane`));
    el.append(line(VIOLATION_COLORS.error, 'captive (singleton → scoped)'), line(VIOLATION_COLORS.warning, 'warning'));
    if (model.doc.analysis?.di?.issues?.some((i) => i.severity === 'info')) el.append(line(VIOLATION_COLORS.info, 'note (scope spreads)'));
    return;
  }

  const shapes = (state.view === 'galaxy' || state.view === 'layers') && state.level !== 'project' && state.level !== 'namespace'
    ? shapeLegend(model, state.level)
    : state.view === 'city' ? `height = ${METRICS[state.heightMetric]?.label ?? state.heightMetric} · footprint = ${METRICS[state.footprintMetric]?.label ?? state.footprintMetric}` : '';
  if (shapes) el.append(h('span', { class: 'li faint' }, shapes));
}
