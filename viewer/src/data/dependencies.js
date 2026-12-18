import { EDGE_KINDS } from './palette.js';
import { LEVELS } from './model.js';

/** Views where the map can show only an element's dependencies (the galaxy includes the semantic zoom). */
export const FOCUS_VIEWS = new Set(['galaxy', 'city', 'layers', 'matrix']);

/** The level dependencies are counted at: the map's (types in the city, the semantic zoom and the DI view). */
export function dependencyLevel(state) {
  if (state.view === 'city' || state.view === 'di' || (state.view === 'galaxy' && state.semantic)) return 'type';
  if (state.view === 'flow') return 'member';
  return state.level;
}

/**
 * Everything an element depends on (`dependencies`) or everything that depends on it (`dependents`), transitively, as
 * a breadth-first tree over the whole map at the map's level. The element is taken as its container at that level (a
 * method: its type), or, when it is coarser, as its contents (a namespace: its types). The walk follows the
 * relationship kinds enabled in Filters (change coupling is not a dependency) and the minimum strength, and sees what
 * the map shows: no tests or external code unless included, nothing hidden; it does not go through a hidden element.
 *
 * @returns {{ root, level, direction, kinds: string[], minWeight: number, start: string[], items: object[],
 *   children: Map<string, object[]>, links: object[], found: number, depth: number, projects: number } | null}
 *   items in breadth-first order: { id, node, depth, via (the id it was first reached from), kinds, weight };
 *   the start (depth 0) first. links: every link between the items.
 */
export function dependencyTree(model, rootId, state, direction = 'dependencies') {
  const root = model.get(rootId);
  if (!root) return null;
  const level = dependencyLevel(state);
  const li = LEVELS.indexOf(level);
  const kinds = new Set([...state.edgeKinds].filter((k) => k !== 'changesWith'));
  const walk = { ...state, level, scope: null, focusIds: null, edgeKinds: kinds };
  const units = model.units(walk);
  const isUnit = new Set(units.map((u) => u.id));
  const start = root.levelIndex >= li || root.external
    ? [root.anc[li] ?? root].filter((u) => isUnit.has(u.id))
    : units.filter((u) => model.isDescendant(u, root.id));

  const { links } = model.aggregate(units, walk);
  const out = direction !== 'dependents';
  const next = new Map();
  for (const link of links) {
    const from = out ? link.source : link.target;
    let list = next.get(from);
    if (!list) next.set(from, (list = []));
    list.push({ id: out ? link.target : link.source, link });
  }

  // The strongest relationships first, so the tree reads from the most to the least important.
  const name = (id) => model.get(id)?.name ?? id;
  for (const list of next.values()) list.sort((a, b) => b.link.weight - a.link.weight || name(a.id).localeCompare(name(b.id)));

  const items = new Map();
  for (const unit of start) items.set(unit.id, { id: unit.id, node: unit, depth: 0, via: null, kinds: null, weight: 0 });
  const queue = [...items.keys()];
  for (let head = 0; head < queue.length; head++) {
    const item = items.get(queue[head]);
    for (const { id, link } of next.get(item.id) ?? []) {
      if (items.has(id)) continue;
      items.set(id, { id, node: model.get(id), depth: item.depth + 1, via: item.id, kinds: link.kinds, weight: link.weight });
      queue.push(id);
    }
  }

  const children = new Map();
  let depth = 0;
  const projects = new Set();
  for (const item of items.values()) {
    if (!item.via) continue;
    depth = Math.max(depth, item.depth);
    projects.add(item.node.projectNode?.id ?? item.node.id);
    let list = children.get(item.via);
    if (!list) children.set(item.via, (list = []));
    list.push(item);
  }

  return {
    root,
    level,
    direction: out ? 'dependencies' : 'dependents',
    kinds: [...kinds].filter((k) => model.edgeKindCounts[k]).sort(),
    minWeight: state.minWeight ?? 1,
    start: start.map((u) => u.id),
    items: [...items.values()],
    children,
    links: links.filter((l) => items.has(l.source) && items.has(l.target)),
    found: items.size - start.length,
    depth,
    projects: projects.size,
  };
}

/** "34 types in 3 projects, up to 5 steps" (in the map's words). */
export function treeSummary(model, tree) {
  const word = (level, n) => (model.labels[level]?.[n === 1 ? 0 : 1] ?? level).toLowerCase();
  if (!tree.found) return tree.direction === 'dependencies' ? 'Depends on nothing on the map' : 'Nothing on the map depends on it';
  const projects = tree.level === 'project' ? '' : ` in ${tree.projects} ${word('project', tree.projects)}`;
  return `${tree.found} ${word(tree.level, tree.found)}${projects}, up to ${tree.depth} step${tree.depth === 1 ? '' : 's'}`;
}

/** "calls 3, injects 1": a link's relationship kinds, the strongest first. */
export function kindsText(kinds) {
  return Object.entries(kinds ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([kind, weight]) => `${EDGE_KINDS[kind]?.label ?? kind} ${weight}`)
    .join(', ');
}

/** Where an element lives, for a reader: its namespace (or folder), else its project. */
function placeOf(node) {
  const space = node.namespaceNode && node.namespaceNode !== node ? node.namespaceNode : null;
  if (space) return space.fullName ?? space.name;
  const project = node.projectNode && node.projectNode !== node ? node.projectNode : null;
  return project?.name ?? '';
}

const code = (text) => '`' + String(text).replace(/`/g, "'") + '`';
const where = (node) => (node.location ? `${node.location.file}:${node.location.line}` : '');

/** The tree as an indented Markdown list: name, namespace, relationship and weight, file:line. */
export function treeMarkdown(model, tree) {
  const words = model.labels[tree.level]?.[1]?.toLowerCase() ?? tree.level;
  const title = tree.direction === 'dependencies' ? 'Dependencies of' : 'What depends on';
  const relationships = tree.kinds.map((k) => EDGE_KINDS[k]?.label ?? k).join(', ') || 'none';
  const lines = [
    `# ${title} ${tree.root.fullName ?? tree.root.name}`,
    '',
    `Map: ${model.doc.source?.name ?? 'CodeMap'} · level: ${words} · relationships: ${relationships}${tree.minWeight > 1 ? ` · min. strength ${tree.minWeight}` : ''}`,
    `${treeSummary(model, tree)}${tree.direction === 'dependents' ? ' (each one uses the one above it)' : ''}.`,
    '',
  ];
  const line = (item, indent) => {
    const parts = [code(item.node.name), placeOf(item.node), kindsText(item.kinds), where(item.node)].filter(Boolean);
    lines.push(`${'  '.repeat(indent)}- ${parts.join(' · ')}`);
    for (const child of tree.children.get(item.id) ?? []) line(child, indent + 1);
  };
  for (const id of tree.start) line(tree.items.find((i) => i.id === id), 0);
  return lines.join('\n') + '\n';
}

/** The tree as JSON (format `codemap-dependencies`, version 1; described in docs/viewer.md). */
export function treeJson(model, tree) {
  const node = (n) => ({ id: n.id, name: n.name, fullName: n.fullName, kind: n.kind, level: n.level });
  return JSON.stringify({
    format: 'codemap-dependencies',
    version: 1,
    map: { name: model.doc.source?.name, path: model.doc.source?.path },
    root: node(tree.root),
    direction: tree.direction,
    level: tree.level,
    relationships: tree.kinds,
    minWeight: tree.minWeight,
    start: tree.start,
    elements: tree.items.map((item) => ({
      ...node(item.node),
      depth: item.depth,
      via: item.via,
      kinds: item.kinds ?? undefined,
      weight: item.via ? item.weight : undefined,
      project: item.node.projectNode && item.node.projectNode !== item.node ? item.node.projectNode.name : undefined,
      location: item.node.location ? { file: item.node.location.file, line: item.node.location.line } : undefined,
    })),
    links: tree.links.map((l) => ({ source: l.source, target: l.target, weight: l.weight, kinds: l.kinds })),
  }, null, 2);
}
