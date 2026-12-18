/** Tiny hyperscript helper: h('div', { class: 'x', onClick }, child, 'text'). */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'checked' || key === 'value' || key === 'selected' || key === 'disabled') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }

  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function fmt(value) {
  if (value === undefined || value === null || Number.isNaN(value)) return '–';
  if (Math.abs(value) >= 10000) return (value / 1000).toFixed(value >= 100000 ? 0 : 1) + 'k';
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(value < 1 ? 2 : 1);
}

export function shortName(node) {
  if (!node) return '';
  if (node.kind === 'namespace') return node.name;
  if (node.level === 'member') {
    // Qualified with its class (C# type, TypeScript class); a function or a class of a file stands on its own.
    const owner = node.ownerNode && node.ownerNode !== node ? node.ownerNode.name : null;
    return owner ? `${owner}.${node.name}` : node.name;
  }

  return node.name;
}

export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const FOCUSABLE = 'input, select, textarea, button, summary, a[href], [tabindex]';

/** The text of an element itself, without its children's (a heading's count, a group's swatch). */
function ownText(el) {
  return [...(el?.childNodes ?? [])].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim();
}

/** The section an element is in, named by its heading (the root itself when it is in none). */
function sectionOf(el, root) {
  const section = el.closest('.section');
  return section && root.contains(section) ? section : root;
}

const headingOf = (section, root) => (section === root ? '' : ownText(section.querySelector(':scope > h3')));
const detailsKey = (details, root) => `${headingOf(sectionOf(details, root), root)}|${details.dataset.key ?? ownText(details.querySelector(':scope > summary'))}`;

/**
 * Where the reader is in a panel that is about to be built again: how far it is scrolled, which groups are open and
 * which control has the keyboard focus. Elements are found again by the heading of their section and their place in it.
 */
export function readPlace(root, scroller = root) {
  const active = document.activeElement;
  let focus = null;
  if (active && active !== root && root.contains(active) && active.matches(FOCUSABLE)) {
    const section = sectionOf(active, root);
    focus = { heading: headingOf(section, root), index: [...section.querySelectorAll(FOCUSABLE)].indexOf(active) };
  }

  return {
    scrollTop: scroller?.scrollTop ?? 0,
    focus,
    open: new Map([...root.querySelectorAll('details')].map((d) => [detailsKey(d, root), d.open])),
  };
}

/** Puts the reader back where `readPlace` found them, in the panel built again. */
export function restorePlace(root, place, scroller = root) {
  for (const details of root.querySelectorAll('details')) {
    const open = place.open.get(detailsKey(details, root));
    if (open !== undefined) details.open = open;
  }

  if (scroller && place.scrollTop !== undefined) scroller.scrollTop = place.scrollTop;
  if (!place.focus) return;
  const sections = [root, ...root.querySelectorAll('.section')];
  const section = sections.find((s) => headingOf(s, root) === place.focus.heading);
  const target = section?.querySelectorAll(FOCUSABLE)[place.focus.index];
  target?.focus({ preventScroll: true });
}
