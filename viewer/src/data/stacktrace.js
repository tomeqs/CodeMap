/**
 * .NET stack traces on the map. Reads the text of an exception (Exception.ToString(), a log, a crash report), finds the
 * member of the analyzed code each frame ran in, and lays the frames out as a call chain: from the entry (the last
 * frame) down to where the exception was thrown. Inner exceptions continue the chain of the exception that wraps them.
 *
 * The C# port (CodeMap.Insights.StackTraceMap, codemap mcp's stack_trace) gives the same result: both are checked against
 * tests/CodeMap.Tests/Golden/*.traces.txt (made by Golden/traces.mjs).
 */

import { callLabel, flowGraph } from './flow.js';

/**
 * `at Ns.Type.Method(Int32 id) in /src/File.cs:line 42`, in any language: one word for "at", one for "in", one for
 * "line". Mono's `at Ns.Type.Method (System.Int32 id) [0x00012] in /src/File.cs:42` too.
 */
const FRAME = /^\s*\S+\s+([^\s(]+) ?\(([^()]*)\)(\+\w+\(\))?(?:\s*\[0x[0-9A-Fa-f]+\])?(?:\s+\S+\s+(.+):(?:\S+\s+)?(\d+))?\s*(<---)?$/;
/** `System.InvalidOperationException: message`, after a log's prefix too. */
const HEADER = /(?:^|\s)((?:[A-Za-z_]\w*[.+])+\w*Exception(?:`\d+)?)(?::(?:\s(.*))?)?$/;
/** An inner exception after ` ---> `: `Ns.FooException: …`, `(Inner Exception #1) Ns.FooException: …`. */
const INNER_HEADER = /^(?:\(Inner Exception #\d+\)\s*)?((?:[A-Za-z_]\w*[.+])+\w*Exception(?:`\d+)?)(?::(?:\s(.*))?)?$/;
/** Where an inner exception starts: on a line of its own (.NET), or on the header line of the outer one (.NET Framework). */
const INNER_ARROW = /\s*--->\s*/;
/** `--- End of inner exception stack trace ---`, `--- End of stack trace from previous location ---` (localized too). */
const SEPARATOR = /^\s*---\s*(.*?)\s*---$/;
/** The words for "inner" in the separator that ends an inner exception (English, German, Polish, French / Spanish / Italian, Russian, Japanese / Chinese, Korean). */
const INNER_END = /inner|innere|wewn|intern|внутрен|内部|내부/i;
const MAX_MESSAGE_LINES = 40;

// ---------------------------------------------------------------------- reading the text

/**
 * @returns {{ exceptions: object[] }} exceptions in the order they appear:
 *   { index, type (null: frames without a header), message, parent (index or null), depth, frames };
 *   frames from the top (where it was thrown) down:
 *   { index, text, method, params, stateMachine, file, line, boundary (an async boundary right above it) }
 */
export function parseStackTrace(text) {
  const exceptions = [];
  let stack = []; // open exceptions, the innermost last
  let boundary = false;
  let messageLines = 0;

  const open = (type, message, inner) => {
    const parent = inner && stack.length ? stack[stack.length - 1] : null;
    const e = { index: exceptions.length, type, message, parent: parent ? parent.index : null, depth: parent ? parent.depth + 1 : 0, frames: [] };
    exceptions.push(e);
    if (!parent) stack = [];
    stack.push(e);
    boundary = false;
    messageLines = 0;
    return e;
  };

  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;

    const frame = FRAME.exec(line);
    // A method has a type (`Ns.Type.Method`); only the methods the runtime makes have none (ASP.NET's `lambda_method12`).
    if (frame && (frame[1].includes('.') || /^lambda_method\d*$/.test(frame[1]))) {
      const current = stack[stack.length - 1] ?? open(null, '', false);
      current.frames.push({
        index: current.frames.length,
        text: line.trim().replace(/\s*<---$/, ''),
        method: frame[1],
        params: frame[2],
        stateMachine: !!frame[3],
        file: frame[4] && !frame[4].startsWith('<') ? frame[4] : null, // Mono's <filename unknown>
        line: frame[4] && !frame[4].startsWith('<') ? Number(frame[5]) : 0,
        boundary,
      });
      boundary = false;
      if (frame[6] && stack.length > 1) stack.pop();
      continue;
    }

    const separator = SEPARATOR.exec(line);
    if (separator) {
      if (INNER_END.test(separator[1])) {
        if (stack.length > 1) stack.pop();
      } else {
        boundary = true;
      }

      continue;
    }

    const headers = readHeaders(line);
    const current = stack[stack.length - 1];
    if (headers && (headers[0].inner || !current || current.frames.length)) {
      for (const h of headers) open(h.type, h.message, h.inner);
      continue;
    }

    // A message over several lines: what follows the header up to the first frame.
    if (current && current.type && !current.frames.length) {
      if (messageLines < MAX_MESSAGE_LINES) current.message += (current.message ? '\n' : '') + line.trim();
      messageLines++;
    } else if (current?.frames.length) {
      // Other text after the frames (a log's next entry): what comes next is another trace.
      stack = [];
      boundary = false;
    }
  }

  return { exceptions };
}

/** The exceptions a header line opens: `Outer: a`, ` ---> Inner: b`, `Outer: a ---> Inner: b ---> Innermost: c`. */
function readHeaders(line) {
  const chunks = line.split(INNER_ARROW);
  const headers = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i].trim();
    if (i === 0 && !chunk) continue;
    const inner = i > 0;
    const m = (inner ? INNER_HEADER : HEADER).exec(chunk);
    if (m) headers.push({ type: m[1], message: (m[2] ?? '').trim(), inner });
    else if (headers.length) headers[headers.length - 1].message += ' ---> ' + chunk;
    else return null;
  }

  return headers.length ? headers : null;
}

/**
 * What a frame's method is, with the names the compiler makes taken back to the member they belong to.
 * @returns {{ segments: string[], member: string, note: string|null }} segments: the type's name and the member's (several
 *   when the member implements an interface explicitly); member: how it reads (`Totals`, `.ctor`)
 */
export function decodeMethod(method, stateMachine = false) {
  let name = method.replace(/\[[^\]]*\]$/, ''); // Get[TKey]
  let special = null;
  for (const ctor of ['..cctor', '..ctor']) {
    if (name.endsWith(ctor)) {
      special = ctor.slice(1);
      name = name.slice(0, -ctor.length);
      break;
    }
  }

  const segments = splitDots(name.replace(/\+/g, '.'));
  if (special) segments.push(special);
  let machine = stateMachine;
  let lambda = false;
  let local = null;
  for (let changed = true; changed && segments.length > 1; ) {
    changed = false;
    const last = segments[segments.length - 1];
    let m;
    if (last === 'MoveNext' && /^<.+>d(__\w+)?$/.test(segments[segments.length - 2])) {
      // <PlaceAsync>d__4.MoveNext, <<Run>b__2_0>d.MoveNext: the state machine of an async method or an iterator
      segments.pop();
      const state = segments.pop();
      segments.push(state.slice(1, state.lastIndexOf('>')));
      machine = true;
      changed = true;
    } else if ((m = /^<(.+)>b__\w+$/.exec(last))) {
      // <>c.<Totals>b__3_0, <>c__DisplayClass4_0.<Capture>b__0: a lambda (its closure class goes too)
      segments.pop();
      if (/^<>c(__DisplayClass\w+)?$/.test(segments[segments.length - 1] ?? '')) segments.pop();
      segments.push(m[1]);
      lambda = true;
      changed = true;
    } else if ((m = /^<(.+)>g__([^|]+)\|\w+$/.exec(last))) {
      // <WithLocal>g__Check|5_0: a local function
      segments.pop();
      segments.push(m[1]);
      local ??= m[2];
      changed = true;
    }
  }

  const member = segments[segments.length - 1] ?? method;
  const kind = local ? `local function ${local}` : lambda ? (machine ? 'async lambda' : 'lambda') : machine ? 'async or iterator' : null;
  const note = kind ? `${kind} in ${readable(member)}` : special === '.cctor' ? 'static constructor' : null;
  return { segments, member, note };
}

function readable(member) {
  return member === '<Main>$' ? 'top-level statements' : member === '.ctor' ? 'constructor' : member === '.cctor' ? 'static constructor' : member;
}

/** Splits at dots outside `<…>`: `Program.<>c.<<Main>$>b__0_1` → Program, <>c, <<Main>$>b__0_1. */
function splitDots(name) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if (c === '<') depth++;
    else if (c === '>' && depth > 0) depth--;
    else if (c === '.' && depth === 0) {
      parts.push(name.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(name.slice(start));
  return parts.filter((p) => p.length);
}

// ---------------------------------------------------------------------- finding the frames on the map

/** Types by their name (the doc-id without `T:`, an assembly suffix or a file-local mark), members by type and name, members by file. */
function traceIndex(model) {
  if (model._traceIndex) return model._traceIndex;
  const types = new Map();
  const members = new Map();
  const files = new Map();
  for (const node of model.nodes) {
    if (node.external) continue;
    if (node.level === 'type' && node.id.startsWith('T:')) {
      const key = node.id.slice(2).replace(/@[^@]*$/, '').replace(/~[^.]*/g, '');
      if (!types.has(key)) types.set(key, []);
      types.get(key).push(node);
    } else if (node.level === 'member' && /^[MPEF]:/.test(node.id) && node.parent?.startsWith('T:')) {
      const body = node.parent.slice(2).replace(/@[^@]*$/, '');
      const rest = node.id.slice(2).replace(/@[^@()]*$/, '');
      if (!rest.startsWith(body + '.')) continue;
      const tail = rest.slice(body.length + 1);
      const paren = tail.indexOf('(');
      const name = (paren < 0 ? tail : tail.slice(0, paren)).replace(/``\d+$/, '');
      if (!members.has(node.parent)) members.set(node.parent, new Map());
      const byName = members.get(node.parent);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push({ node, kind: node.id[0], params: paren < 0 ? [] : docParams(tail.slice(paren + 1, tail.lastIndexOf(')'))) });
    }

    const file = node.location?.file;
    if (file && (node.level === 'member' || node.level === 'type')) {
      const base = baseName(file);
      if (!files.has(base)) files.set(base, []);
      files.get(base).push(node);
    }
  }

  model._traceIndex = { types, members, files };
  return model._traceIndex;
}

/** The parameters of a doc-id, each as the last part of its type's name (`*` for a generic parameter). */
function docParams(list) {
  if (!list) return [];
  const params = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= list.length; i++) {
    const c = list[i];
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if ((c === ',' && depth === 0) || i === list.length) {
      params.push(paramType(list.slice(start, i).replace(/\{.*\}/, '').replace(/\[.*\]/, '')));
      start = i + 1;
    }
  }

  return params;
}

/** The parameters of a frame (`Int32 id, Task& slot`), as the last part of each type's name. */
function frameParams(list) {
  return list.trim() ? list.split(',').map((p) => paramType(p.trim().split(/\s+/)[0] ?? '')) : [];
}

function paramType(type) {
  const plain = type.replace(/[@&*]/g, '').replace(/\[\]/g, '').replace(/`+\d+$/, '').trim();
  if (/^`+\d+$/.test(type.trim()) || !plain) return '*';
  const parts = plain.split(/[.+]/);
  return parts[parts.length - 1].toLowerCase();
}

/** How many trailing parts of two paths are the same (0: not even the file name). */
function pathMatch(a, b) {
  const x = a.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);
  const y = b.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);
  let n = 0;
  while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n++;
  return n;
}

function baseName(path) {
  const parts = path.replace(/\\/g, '/').toLowerCase().split('/');
  return parts[parts.length - 1];
}

function contains(node, line) {
  const loc = node.location;
  return !!loc && line >= loc.line && line <= (loc.endLine ?? loc.line);
}

/** The names a member can have on the map: `.ctor` is `#ctor`, `get_Total` the property `Total`, an explicit `Ns.IFoo.Run` is `Ns#IFoo#Run`. */
function memberNames(parts) {
  const last = parts[parts.length - 1];
  const prefix = parts.slice(0, -1).map((p) => p + '#').join('');
  if (parts.length === 1) {
    if (last === '.ctor') return [{ name: '#ctor', kinds: 'M' }];
    if (last === '.cctor') return [{ name: '#cctor', kinds: 'M' }];
    if (last === '<Main>$') return [{ name: '{Main}$', kinds: 'M' }];
  }

  const names = [];
  const accessor = /^(get|set|init|add|remove)_(.+)$/.exec(last);
  if (accessor) names.push({ name: prefix + accessor[2], kinds: accessor[1] === 'add' || accessor[1] === 'remove' ? 'E' : 'P' });
  names.push({ name: prefix + last, kinds: 'M' });
  return names;
}

/**
 * The node of the map a frame ran in.
 * @returns {{ status: 'code'|'file'|'outside'|'missing', node: object|null, note: string|null, lineOutside: boolean, group: string }}
 */
function matchFrame(index, frame) {
  const { segments, member, note } = decodeMethod(frame.method, frame.stateMachine);
  // What a run of frames outside the code is called: the first two parts of the namespace (`Microsoft.AspNetCore`).
  const group = segments.length > 1 ? segments.slice(0, Math.min(2, segments.length - 1)).join('.') : member.replace(/\d+$/, '');
  const result = (status, node) => ({ status, node, note: node ? note : null, group, lineOutside: status === 'code' && lineOutside(node, frame) });

  for (let k = segments.length - 1; k >= 1; k--) {
    const types = index.types.get(segments.slice(0, k).join('.'));
    if (!types) continue;
    // The same type in two assemblies: the one in the frame's file.
    const ordered = frame.file ? [...types].sort((a, b) => fileScore(b, frame) - fileScore(a, frame)) : types;
    for (const type of ordered) {
      const node = pickMember(index, type, segments.slice(k), frame);
      if (node) return result('code', node);
    }

    // Not a member of its own: a static constructor runs the field initializers, a renamed method still holds its
    // line. The member of the type on the frame's line, else the type. (A constructor that is not written: the type.)
    const type = ordered[0];
    const inType = member === '.ctor' ? null : byFile(index, frame, (n) => n.parent === type.id);
    return result('code', inType ?? type);
  }

  if (frame.file && frame.line) {
    const node = byFile(index, frame, () => true);
    if (node) return result('file', node);
  }

  return result(frame.file ? 'missing' : 'outside', null);
}

function fileScore(node, frame) {
  return node.location?.file ? pathMatch(node.location.file, frame.file) : 0;
}

function pickMember(index, type, parts, frame) {
  const byName = index.members.get(type.id);
  if (!byName) return null;
  const params = frameParams(frame.params);
  for (const { name, kinds } of memberNames(parts)) {
    const candidates = (byName.get(name) ?? []).filter((c) => kinds.includes(c.kind));
    if (!candidates.length) continue;
    let best = null;
    let bestScore = -1;
    for (const c of candidates) {
      const sameCount = c.kind !== 'M' || c.params.length === params.length;
      let same = 0;
      if (sameCount && c.kind === 'M') params.forEach((p, i) => (c.params[i] === '*' || c.params[i] === p) && same++);
      const inside = frame.line && fileScore(c.node, frame) > 0 && contains(c.node, frame.line) ? 1 : 0;
      const score = (sameCount ? 1000 : 0) + same * 10 + inside;
      if (score > bestScore) (best = c.node), (bestScore = score);
    }

    return best;
  }

  return null;
}

/** The innermost member (or type) whose file ends like the frame's and whose lines hold the frame's line. */
function byFile(index, frame, accept) {
  if (!frame.file || !frame.line) return null;
  let best = null;
  let bestKey = null;
  for (const node of index.files.get(baseName(frame.file)) ?? []) {
    if (!accept(node) || !contains(node, frame.line)) continue;
    const loc = node.location;
    const key = [pathMatch(loc.file, frame.file), node.level === 'member' ? 1 : 0, -((loc.endLine ?? loc.line) - loc.line)];
    if (!bestKey || key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] || (key[1] === bestKey[1] && key[2] > bestKey[2])))) {
      best = node;
      bestKey = key;
    }
  }

  return best;
}

function lineOutside(node, frame) {
  return !!(frame.line && node?.location && fileScore(node, frame) > 0 && !contains(node, frame.line));
}

// ---------------------------------------------------------------------- the chain

/**
 * Reads a stack trace and lays it out on the map.
 * @returns {{ exceptions: object[], tree: object[], nodes: Map, links: object[], depthOf: Map, throwSites: Set, wrapSites: Set, stats: object }}
 *   frames get { status, node, note, lineOutside, group }; tree: flow steps ({ id, node, kind: 'call', line, children,
 *   recursive?, throws?, frames, via }) as for a call flow, one root per exception that is not inside another
 */
export function buildStackTrace(model, text) {
  const { exceptions } = parseStackTrace(text);
  const index = traceIndex(model);
  for (const e of exceptions) {
    for (const frame of e.frames) Object.assign(frame, matchFrame(index, frame));
  }

  const childrenOf = new Map();
  for (const e of exceptions) {
    if (e.parent == null) continue;
    if (!childrenOf.has(e.parent)) childrenOf.set(e.parent, []);
    childrenOf.get(e.parent).push(e);
  }

  const tree = [];
  const throwSites = new Set();
  const wrapSites = new Set();
  const shortType = (type) => (type ? type.split(/[.+]/).pop() : null);
  const hasCode = (e) => e.frames.some((f) => f.node) || (childrenOf.get(e.index) ?? []).some(hasCode);

  // Steps of one exception, from its last frame up: one per method (its lambdas and iterators are the method too).
  const chainOf = (e) => {
    const steps = [];
    let outside = 0;
    for (const frame of [...e.frames].reverse()) {
      if (!frame.node) {
        outside++;
        continue;
      }

      const last = steps[steps.length - 1];
      if (last && last.node === frame.node) {
        last.frames.push(frame);
        last.via += outside;
      } else {
        steps.push({ id: frame.node.id, node: frame.node, kind: 'call', line: frame.line, children: [], frames: [frame], via: outside });
      }

      outside = 0;
    }

    return steps;
  };

  // The chain continues from `at` (the deepest step of the exception around it); `path` holds the ids above.
  const place = (e, at, path) => {
    const steps = chainOf(e);
    let tip = at;
    for (const step of steps) {
      if (tip && tip.node === step.node) {
        // The method that caught the inner exception and threw the outer one: the same step.
        tip.frames.push(...step.frames);
        continue;
      }

      if (path.has(step.id)) step.recursive = true;
      path.add(step.id);
      if (tip) tip.children.push(step);
      else tree.push(Object.assign(step, { title: `${exceptionName(e)} · ${callLabel(step.node)}` }));
      tip = step;
    }

    // Where it was thrown, as far as the code goes: red; where an exception that wraps another was thrown: orange.
    // A step notes the innermost exceptions thrown there.
    const inner = childrenOf.get(e.index) ?? [];
    if (tip && steps.length) {
      const name = shortType(e.type) ?? 'exception';
      if (tip.throwDepth === e.depth) {
        if (!tip.throws.split(', ').includes(name)) tip.throws += ', ' + name;
      } else if (!(tip.throwDepth > e.depth)) {
        tip.throws = name;
        tip.throwDepth = e.depth;
      }

      (inner.some(hasCode) ? wrapSites : throwSites).add(tip.id);
    }

    for (const child of inner) place(child, tip, new Set(path));
  };

  for (const e of exceptions) if (e.parent == null) place(e, null, new Set());
  for (const id of throwSites) wrapSites.delete(id);

  const graph = flowGraph(tree);
  const frames = exceptions.reduce((n, e) => n + e.frames.length, 0);
  const inCode = exceptions.reduce((n, e) => n + e.frames.filter((f) => f.node).length, 0);
  const types = new Set([...graph.nodes.values()].map((n) => (n.typeNode ?? n).id));
  return {
    exceptions,
    tree,
    ...graph,
    throwSites,
    wrapSites,
    stats: { exceptions: exceptions.length, frames, inCode, methods: graph.nodes.size, types: types.size, depth: Math.max(0, ...graph.depthOf.values()) },
  };
}

// ---------------------------------------------------------------------- text

/** The short name of an exception type: `InvalidOperationException`. */
export function exceptionName(e) {
  return e.type ? e.type.split(/[.+]/).pop() : 'Stack trace';
}

/** What went wrong, in a line: the exceptions of the first trace from the outer one in (`ApplicationException → DivideByZeroException`). */
export function traceSummary(trace) {
  const roots = trace.exceptions.filter((e) => e.parent == null);
  if (!roots.length) return 'No stack trace';
  const chain = [];
  for (let e = roots[0]; e && chain.length < 4; e = trace.exceptions.find((x) => x.parent === e.index)) chain.push(exceptionName(e));
  const more = roots.length - 1;
  return chain.join(' → ') + (more ? ` + ${more} more trace${more === 1 ? '' : 's'}` : '');
}

/** The frames that ran in a node of the map. */
export function framesOf(trace, id) {
  return trace ? trace.exceptions.flatMap((e) => e.frames.filter((f) => f.node?.id === id).map((frame) => ({ exception: e, frame }))) : [];
}

/**
 * Where a frame ran, in the map's paths (as CodeMap.Insights.StackTraceMap.Where): the node's file with the frame's line
 * when the trace names that file and the node's lines hold it, else where the node is declared; the trace's own file and
 * line for a frame not on the map (onMap false).
 */
export function frameWhere(frame) {
  const node = frame.node;
  if (node) {
    const loc = node.location;
    if (!loc) return null;
    return { file: loc.file, line: frame.line && fileScore(node, frame) > 0 && contains(node, frame.line) ? frame.line : loc.line, onMap: true };
  }

  return frame.file ? { file: frame.file, line: frame.line, onMap: false } : null;
}

/** What a method's tooltip adds in the Trace view: its frames, whether it threw, how many frames outside the code ran between it and its caller. */
export function traceTip(trace, id) {
  const hits = framesOf(trace, id);
  if (!hits.length) return null;
  const several = trace.exceptions.length > 1;
  const frames = hits.slice(0, 3).map(({ exception, frame }) => `frame ${frame.index + 1}${several ? ` of ${exceptionName(exception)}` : ''}`);
  const parts = [frames.join(', ') + (hits.length > 3 ? ` +${hits.length - 3}` : '')];
  if (trace.throwSites.has(id)) parts.push('thrown here');
  else if (trace.wrapSites.has(id)) parts.push('wraps an inner exception');
  let via = 0;
  const walk = (t) => {
    if (t.id === id) via = Math.max(via, t.via ?? 0);
    t.children.forEach(walk);
  };

  trace.tree.forEach(walk);
  if (via) parts.push(`called through ${via} frame${via === 1 ? '' : 's'} outside the code`);
  return parts.join(' · ');
}

/** How a frame reads in a list: the method on the map, else the frame's method without its namespace. */
export function frameLabel(frame) {
  if (frame.node) {
    const owner = frame.node.ownerNode ?? frame.node.typeNode;
    return owner && owner !== frame.node ? `${owner.name}.${frame.node.name}` : frame.node.name;
  }

  const { segments } = decodeMethod(frame.method, frame.stateMachine);
  return segments.slice(-2).join('.');
}

/**
 * Runs of frames outside the code collapsed into one line each.
 * @returns {Array<{ frame } | { outside: object[], group: string }>}
 */
export function frameRows(exception) {
  const rows = [];
  for (const frame of exception.frames) {
    const last = rows[rows.length - 1];
    if (frame.status === 'outside') {
      if (last?.outside && last.group === frame.group) last.outside.push(frame);
      else rows.push({ outside: [frame], group: frame.group });
    } else {
      rows.push({ frame });
    }
  }

  return rows;
}

/** Markdown for an issue, a review or a prompt: each exception with its frames, the map's ids and `file:line`. */
export function traceMarkdown(trace) {
  const lines = [];
  for (const e of trace.exceptions) {
    const indent = '  '.repeat(e.depth);
    const message = e.message ? `: ${e.message.split('\n')[0]}` : '';
    lines.push(`${indent}- **${e.type ?? 'Stack trace'}**${message}`);
    for (const row of frameRows(e)) {
      if (row.outside) {
        lines.push(`${indent}  - *${row.outside.length} frame${row.outside.length === 1 ? '' : 's'} of ${row.group}*`);
        continue;
      }

      const f = row.frame;
      const where = f.file ? ` · \`${f.file.replace(/\\/g, '/').split('/').slice(-2).join('/')}:${f.line}\`` : '';
      const node = f.node ? ` · \`${f.node.id}\`` : ' · not on the map';
      const note = [f.note, f.lineOutside ? `line ${f.line} is outside it` : null].filter(Boolean).join(', ');
      lines.push(`${indent}  ${f.index + 1}. \`${frameLabel(f)}\`${where}${node}${note ? ` (${note})` : ''}`);
    }
  }

  return lines.join('\n') + '\n';
}

/** The trace as plain text, one line per frame: the reference the C# port is checked against (Golden/traces.mjs). */
export function traceText(trace) {
  const out = [];
  for (const e of trace.exceptions) {
    out.push(`exception ${e.index} ${e.type ?? '-'} parent ${e.parent ?? '-'} depth ${e.depth}: ${e.message.replace(/\n/g, ' / ')}`);
    for (const f of e.frames) {
      const flags = [f.boundary ? 'after-boundary' : null, f.lineOutside ? 'line-outside' : null].filter(Boolean).join(' ');
      out.push(`  #${f.index} ${f.status} ${f.node?.id ?? '-'} | ${f.note ?? '-'} | ${f.group} | ${f.line || '-'}${flags ? ' | ' + flags : ''}`);
    }
  }

  const s = trace.stats;
  out.push(`frames ${s.frames}, in code ${s.inCode}, methods ${s.methods}, types ${s.types}, depth ${s.depth}`);
  out.push(`throws: ${[...trace.throwSites].join(', ') || '-'}`);
  out.push(`wraps: ${[...trace.wrapSites].join(', ') || '-'}`);
  return out.join('\n') + '\n';
}
