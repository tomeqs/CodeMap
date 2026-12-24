/**
 * Call flow: what happens when an entry point runs. Follows `calls` edges in source order (edges carry the
 * line of the first call), through interface and abstract members to their implementations. When the DI
 * analysis knows which implementation the caller receives, only that one is followed.
 */

const ROLE_ENTRIES = [
  { role: 'controller', title: 'Controllers', methods: (m) => isPublicInstance(m) },
  { role: 'hub', title: 'SignalR hubs', methods: (m) => isPublicInstance(m) },
  { role: 'hosted-service', title: 'Background services', methods: (m) => /^(ExecuteAsync|StartAsync|StopAsync)$/.test(m.name) },
  { role: 'handler', title: 'Handlers', methods: (m) => /^(Handle|HandleAsync|Consume|ConsumeAsync|Execute|ExecuteAsync)$/.test(m.name) },
  { role: 'middleware', title: 'Middleware', methods: (m) => /^(Invoke|InvokeAsync)$/.test(m.name) },
  { role: 'entrypoint', title: 'Program entry', methods: (m) => m.tags.includes('entrypoint') },
];

function isPublicInstance(m) {
  return m.kind === 'method' && m.accessibility === 'public' && !m.modifiers?.includes('static');
}

/** Members a flow can run through (and dispatch to through implements / overrides). */
const CALLABLE = new Set(['method', 'constructor', 'function']);
/** Members that can start a flow. */
const ENTRY_KINDS = new Set(['method', 'function']);

/** How a call to a member reads on a sequence diagram: `place()`, or a route as it is (`GET /orders/:id`). */
export function callLabel(node) {
  return node.tags?.includes('route') ? node.name : `${node.name}()`;
}

/** Who a member belongs to on a sequence diagram: its class (C# type, TypeScript class), else its file. */
function ownerOf(node) {
  return node?.ownerNode ?? node?.typeNode ?? null;
}

/**
 * Indexes the model once: calls in source order, the constructors each creation runs, implementations of
 * abstract members, DI wiring.
 */
export function flowIndex(model) {
  if (model._flowIndex) return model._flowIndex;
  const calls = new Map();
  const implementors = new Map();
  for (const e of model.edges) {
    if (e.kind === 'calls' || e.kind === 'instantiates') {
      if (!calls.has(e.source)) calls.set(e.source, []);
      calls.get(e.source).push(e);
    } else if ((e.kind === 'implements' || e.kind === 'overrides') && CALLABLE.has(model.get(e.source)?.kind)) {
      if (!implementors.has(e.target)) implementors.set(e.target, []);
      implementors.get(e.target).push(e.source);
    }
  }

  // `new X(…)` also calls X's constructor: the constructor runs under that creation, not next to it as a call.
  const constructors = new Map();
  for (const [source, list] of calls) {
    list.sort((a, b) => (a.line || 1e9) - (b.line || 1e9) || (a.kind === b.kind ? 0 : a.kind === 'instantiates' ? -1 : 1) || cmp(a.target, b.target));
    const created = new Set(list.filter((e) => e.kind === 'instantiates').map((e) => e.target));
    if (!created.size) continue;
    const kept = [];
    for (const e of list) {
      const target = e.kind === 'calls' ? model.get(e.target) : null;
      if (target?.kind === 'constructor' && created.has(target.parent)) {
        const key = source + '\u0000' + target.parent;
        if (!constructors.has(key)) constructors.set(key, []);
        constructors.get(key).push(e);
      } else {
        kept.push(e);
      }
    }

    calls.set(source, kept);
  }

  const injected = new Map();
  for (const d of model.doc.analysis?.di?.dependencies ?? []) {
    if (d.implementations?.length) injected.set(d.consumer + '\u0000' + d.service, { implementations: d.implementations, many: !!d.many });
  }

  model._flowIndex = { calls, constructors, implementors, injected };
  return model._flowIndex;
}

function isAbstractMember(node) {
  return ownerOf(node)?.kind === 'interface' || !!node.modifiers?.includes('abstract');
}

/**
 * @param roots method ids (a type id expands to its entry methods)
 * @returns {{ roots: object[], tree: object[], nodes: Map, links: object[], depthOf: Map, stats: object }}
 *   tree nodes: { id, node, kind: 'call'|'create', line, children, dispatch?, repeat?, recursive?, truncated? };
 *   the children of a creation are the constructors it runs
 */
export function buildCallFlow(model, rootIds, { maxDepth = 8, maxNodes = 600, showTests = true, hiddenProjects = new Set(), hidden = null } = {}) {
  const index = flowIndex(model);
  const roots = expandRoots(model, rootIds);
  const mask = model.hiddenMask(hidden);
  const visible = (n) => n && !n.external && (showTests || !n.isTest) && !hiddenProjects.has(n.projectNode?.id) && !mask?.[n.idx];
  const expanded = new Set();
  let count = 0;
  let truncated = false;

  const implementationsOf = (target, caller) => {
    const all = (index.implementors.get(target.id) ?? []).filter((id) => visible(model.get(id)));
    if (!all.length || !isAbstractMember(target)) return null;
    const wired = ownerOf(caller) && index.injected.get(ownerOf(caller).id + '\u0000' + ownerOf(target)?.id);
    if (wired) {
      const allowed = new Set(wired.implementations);
      const narrowed = all.filter((id) => allowed.has(ownerOf(model.get(id))?.id));
      // IEnumerable<T>: the caller gets every implementation and typically calls each one.
      if (narrowed.length) return { ids: narrowed, narrowed: true, many: wired.many, total: all.length };
    }

    return { ids: all.slice(0, 6), narrowed: false, many: false, total: all.length };
  };

  const expand = (id, depth, path, line = 0) => {
    const node = model.get(id);
    const t = { id, node, kind: 'call', line, children: [] };
    count++;
    const outgoing = index.calls.get(id) ?? [];
    if (path.has(id)) return Object.assign(t, { recursive: true });
    if (expanded.has(id)) return Object.assign(t, { repeat: outgoing.length > 0 });
    if (!outgoing.length) return t;
    if (depth >= maxDepth || count >= maxNodes) {
      truncated = true;
      return Object.assign(t, { truncated: true });
    }

    expanded.add(id);
    path.add(id);
    for (const call of outgoing) {
      const target = model.get(call.target);
      if (!visible(target)) continue;
      if (call.kind === 'instantiates') {
        // Its children are the constructors it runs.
        const constructors = (index.constructors.get(id + '\u0000' + target.id) ?? []).filter((c) => visible(model.get(c.target)));
        t.children.push({ id: target.id, node: target, kind: 'create', line: call.line ?? 0, children: constructors.map((c) => expand(c.target, depth + 1, path, c.line ?? 0)) });
        continue;
      }

      const implementations = implementationsOf(target, node);
      if (implementations) {
        count++;
        t.children.push({
          id: target.id,
          node: target,
          kind: 'call',
          line: call.line ?? 0,
          children: [],
          dispatch: { ...implementations, targets: implementations.ids.map((impl) => expand(impl, depth + 1, path, call.line ?? 0)) },
        });
      } else {
        t.children.push(expand(target.id, depth + 1, path, call.line ?? 0));
      }
    }

    path.delete(id);
    return t;
  };

  const tree = roots.map((root) => expand(root.id, 0, new Set()));
  const graph = flowGraph(tree);
  const types = new Set([...graph.nodes.values()].map((n) => n.typeNode?.id).filter(Boolean)); // units: types, or files
  return {
    roots,
    tree,
    ...graph,
    stats: { methods: graph.nodes.size, types: types.size, depth: Math.max(0, ...graph.depthOf.values()), truncated, maxDepth },
  };
}

function expandRoots(model, rootIds) {
  const result = [];
  for (const id of rootIds) {
    const node = model.get(id);
    if (!node) continue;
    // A member that holds members (a TypeScript class) starts its flows like a type.
    if (node.level === 'member' && !model.childrenOf(node.id).some((c) => c.level === 'member')) result.push(node);
    else result.push(...entryMethodsOf(model, node));
  }

  return result;
}

/**
 * The methods of a type that start a flow: members marked as routes or entry points (Express and Nest
 * handlers), else by role: actions of a controller, ExecuteAsync of a hosted service...
 */
export function entryMethodsOf(model, type) {
  const members = [];
  const pending = [...model.childrenOf(type.id)];
  while (pending.length) {
    const member = pending.shift();
    if (member.level !== 'member') continue;
    if (ENTRY_KINDS.has(member.kind)) members.push(member);
    pending.push(...model.childrenOf(member.id));
  }

  const marked = members.filter((m) => m.tags.includes('route') || m.tags.includes('entrypoint'));
  if (marked.length) return marked;
  for (const entry of ROLE_ENTRIES) {
    if (!type.tags.includes(entry.role)) continue;
    const methods = members.filter(entry.methods);
    if (methods.length) return methods;
  }

  const outgoing = flowIndex(model).calls;
  const publicMethods = members.filter((m) => m.accessibility === 'public' && outgoing.has(m.id));
  return publicMethods.length ? publicMethods : members.filter((m) => outgoing.has(m.id));
}

/** Unique methods and call / dispatch links of a flow tree, with the shortest call depth of each method. */
export function flowGraph(tree) {
  const nodes = new Map();
  const links = new Map();
  const depthOf = new Map();
  const link = (source, target, kind, recursive) => {
    const key = source + '\u0000' + target;
    const existing = links.get(key);
    if (existing) return existing.weight++;
    links.set(key, { source, target, kind, kinds: { [kind]: 1 }, weight: 1, recursive });
  };

  const visit = (t, depth) => {
    nodes.set(t.id, t.node);
    if (!(depthOf.get(t.id) <= depth)) depthOf.set(t.id, depth);
    // A creation is not a method; the constructors it runs are, called from here.
    for (const child of t.children.flatMap((c) => (c.kind === 'create' ? c.children : [c]))) {
      link(t.id, child.id, 'calls', !!child.recursive);
      visit(child, depth + 1);
    }

    for (const target of t.dispatch?.targets ?? []) {
      link(t.id, target.id, 'implements', !!target.recursive);
      visit(target, depth); // dispatch is not a call level: the implementation sits next to its interface
    }
  };

  for (const root of tree) visit(root, 0);
  return { nodes, links: [...links.values()], depthOf };
}

/** Likely entry points, best first: controllers, hubs, background services, handlers, middleware, Main. */
export function findEntryPoints(model, { limit = 40 } = {}) {
  const index = flowIndex(model);
  const result = [];
  for (const type of model.nodes) {
    // Types, and classes that are members of a file (TypeScript).
    if (!(type.level === 'type' || (type.level === 'member' && type.ownerNode === type)) || type.external || type.isTest) continue;
    const entry = ROLE_ENTRIES.find((e) => type.tags.includes(e.role));
    if (!entry) continue;
    const methods = entryMethodsOf(model, type).filter((m) => index.calls.has(m.id));
    if (!methods.length) continue;
    result.push({ node: type, role: entry.role, title: entry.title, methods });
  }

  // A file whose entry methods are all a class' (a NestJS controller and its file): the class is enough.
  const ofClasses = new Set(result.filter((r) => r.node.level === 'member').flatMap((r) => r.methods.map((m) => m.id)));
  for (let i = result.length - 1; i >= 0; i--) {
    if (result[i].node.level === 'type' && result[i].methods.every((m) => ofClasses.has(m.id))) result.splice(i, 1);
  }

  for (const r of result) r.reach = buildCallFlow(model, [r.node.id], { maxDepth: 12, maxNodes: 400 }).nodes.size;
  const order = new Map(ROLE_ENTRIES.map((e, i) => [e.role, i]));
  result.sort((a, b) => order.get(a.role) - order.get(b.role) || b.reach - a.reach || cmp(a.node.name, b.node.name));
  return result.slice(0, limit);
}

// ---------------------------------------------------------------------- sequence diagram

/**
 * Flattens one flow tree into sequence-diagram steps. Participants are types; a call through an
 * interface goes straight to the implementation (labelled with the interface), several possible
 * implementations become an `alt` block. Object creation is shown only for types that also take part; what a
 * constructor calls is shown under its creation.
 */
export function sequenceOf(root) {
  const participants = [];
  const indexOf = new Map();
  const participant = (node) => {
    const type = ownerOf(node) ?? node;
    if (!indexOf.has(type.id)) {
      indexOf.set(type.id, participants.length);
      participants.push({ id: type.id, node: type, name: type.name });
    }

    return indexOf.get(type.id);
  };

  // Participants first, so creations can be filtered to types that are called.
  const called = new Set();
  const collect = (t) => {
    // A creation takes part through the constructors it runs, when they call anything.
    if (t.kind === 'create') return t.children.filter(runs).forEach(collect);
    called.add((ownerOf(t.node) ?? t.node).id);
    t.children.forEach(collect);
    t.dispatch?.targets.forEach(collect);
  };
  collect(root);

  const steps = [];
  const walk = (t, from) => {
    for (const child of t.children) {
      if (child.kind === 'create') {
        if (called.has(child.node.id)) create(child, from);
        continue;
      }

      if (child.dispatch) {
        const targets = child.dispatch.targets;
        const via = ownerOf(child.node)?.name ?? '';
        if (targets.length === 1) {
          message(targets[0], from, callLabel(child.node), via);
        } else if (child.dispatch.many) {
          steps.push({ type: 'loop', label: `each ${via}` });
          for (const target of targets) message(target, from, callLabel(child.node), via);
          steps.push({ type: 'end' });
        } else {
          targets.forEach((target, i) => {
            steps.push({ type: i === 0 ? 'alt' : 'else', label: ownerOf(target.node)?.name ?? target.node.name });
            message(target, from, callLabel(child.node), via);
          });
          steps.push({ type: 'end' });
        }

        continue;
      }

      message(child, from, callLabel(child.node));
    }
  };

  const message = (t, from, label, via) => {
    const to = participant(t.node);
    steps.push({ type: 'call', from, to, label, via, id: t.id, note: noteOf(t) });
    if (t.children.length) activation(to, [t]);
  };

  // `new X`, then what X's constructors call, on X's activation bar; a constructor followed earlier is "see above".
  const create = (t, from) => {
    const to = participant(t.node);
    const constructors = t.children.filter(runs);
    const note = constructors.length && constructors.every((c) => !c.children.length) ? noteOf(constructors[0]) : null;
    steps.push({ type: 'create', from, to, label: `new ${t.node.name}`, id: t.id, note });
    const bodies = constructors.filter((c) => c.children.length);
    if (bodies.length) activation(to, bodies);
  };

  const activation = (at, callers) => {
    const mark = steps.length;
    steps.push({ type: 'activate', at });
    for (const t of callers) walk(t, at);
    // Only hidden creations inside: no activation bar.
    if (steps.length === mark + 1) steps.pop();
    else steps.push({ type: 'deactivate', at });
  };

  const start = participant(root.node);
  steps.push({ type: 'start', at: start, label: callLabel(root.node) + (root.throws ? ` (throws ${root.throws})` : ''), id: root.id });
  walk(root, start);
  return { participants, steps };
}

/** Mermaid `sequenceDiagram` text for one flow tree. */
export function toMermaid(root) {
  const { participants, steps } = sequenceOf(root);
  const esc = (text) => text.replace(/[<>;#"]/g, (c) => `#${c.charCodeAt(0)};`);
  const lines = ['sequenceDiagram', '    autonumber'];
  participants.forEach((p, i) => lines.push(`    participant P${i} as ${esc(p.name)}`));
  let indent = '    ';
  for (const s of steps) {
    switch (s.type) {
      case 'start':
        lines.push(`${indent}Note over P${s.at}: ${esc(s.label)}`);
        break;
      case 'call':
        lines.push(`${indent}P${s.from}->>P${s.to}: ${esc(s.label + (s.via ? ` [${s.via}]` : '') + (s.note ? ` (${s.note})` : ''))}`);
        break;
      case 'create':
        lines.push(`${indent}P${s.from}-)P${s.to}: ${esc(s.label + (s.note ? ` (${s.note})` : ''))}`);
        break;
      case 'activate':
        lines.push(`${indent}activate P${s.at}`);
        break;
      case 'deactivate':
        lines.push(`${indent}deactivate P${s.at}`);
        break;
      case 'alt':
      case 'loop':
        lines.push(`${indent}${s.type} ${esc(s.label)}`);
        indent += '    ';
        break;
      case 'else':
        lines.push(`${indent.slice(4)}else ${esc(s.label)}`);
        break;
      case 'end':
        indent = indent.slice(4);
        lines.push(`${indent}end`);
        break;
    }
  }

  return lines.join('\n') + '\n';
}

function noteOf(t) {
  return t.throws ? `throws ${t.throws}` : t.recursive ? 'recursion' : t.repeat ? 'see above' : t.truncated ? '…' : null;
}

/** A constructor step that calls anything (or would, but was followed earlier or cut off). */
function runs(t) {
  return t.children.length > 0 || !!t.repeat || !!t.truncated || !!t.recursive;
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
