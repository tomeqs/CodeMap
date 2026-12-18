import { prefs } from '../data/prefs.js';

const DEFAULTS = { left: 300, right: 360 };
const MIN = 220;
const STEP = 16;
const NAMES = { left: 'filters', right: 'details' };

/** The widest a panel may be: two of them still leave the map in the middle. */
const widest = () => Math.max(MIN, Math.min(640, Math.round(window.innerWidth * 0.45)));

/**
 * The widths of the left (filters) and right (details) panels. Each panel has a handle on its inner edge: drag it, or
 * focus it and use the arrow keys; a double-click gives the default width back. The widths are CSS variables on #app,
 * which everything placed beside a panel (toggle, legend, HUD, sequence diagram) is written from, and are remembered for
 * every map. On narrow screens the panels are full width and the handles are hidden by the styles.
 */
export class PanelSizes {
  constructor(root = document.getElementById('app')) {
    this.root = root;
    this.widths = { ...DEFAULTS };
    this.handles = {};
    for (const side of ['left', 'right']) this.handles[side] = this.handle(side, document.getElementById(side));
    this.restore();
    window.addEventListener('resize', () => this.apply());
  }

  /** The remembered widths (VS Code sends them with the first graph, so this runs again then). */
  restore() {
    const saved = prefs.get('panels') ?? {};
    for (const side of ['left', 'right']) this.widths[side] = Number.isFinite(saved[side]) ? saved[side] : DEFAULTS[side];
    this.apply();
  }

  /** Writes the widths, each within its limits for the current window (a stored width is kept as it was). */
  apply() {
    for (const side of ['left', 'right']) {
      const width = this.clamp(this.widths[side]);
      this.root.style.setProperty(`--${side}-w`, `${width}px`);
      const handle = this.handles[side];
      handle.setAttribute('aria-valuenow', String(width));
      handle.setAttribute('aria-valuemax', String(widest()));
    }
  }

  clamp(width) {
    return Math.round(Math.min(widest(), Math.max(MIN, width)));
  }

  width(side) {
    return this.clamp(this.widths[side]);
  }

  set(side, width, { save = true } = {}) {
    this.widths[side] = this.clamp(width);
    this.apply();
    if (save) this.save();
  }

  reset(side) {
    this.widths[side] = DEFAULTS[side];
    this.apply();
    this.save();
  }

  save() {
    const changed = ['left', 'right'].some((side) => this.widths[side] !== DEFAULTS[side]);
    prefs.set('panels', changed ? { left: this.widths.left, right: this.widths.right } : undefined);
  }

  handle(side, panel) {
    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    handle.tabIndex = 0;
    handle.title = 'Drag to change the width · double-click: default width';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', `Width of the ${NAMES[side]} panel`);
    handle.setAttribute('aria-valuemin', String(MIN));
    panel.append(handle);

    // The left panel grows to the right, the right one to the left.
    const sign = side === 'left' ? 1 : -1;
    let start = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      start = { x: e.clientX, width: this.width(side) };
      document.body.classList.add('resizing');
    });
    handle.addEventListener('pointermove', (e) => {
      if (!start) return;
      this.set(side, start.width + sign * (e.clientX - start.x), { save: false });
    });
    const end = (e) => {
      if (!start) return;
      start = null;
      document.body.classList.remove('resizing');
      if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      this.save();
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    handle.addEventListener('dblclick', () => this.reset(side));
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? STEP * 4 : STEP;
      // The arrow points where the edge goes.
      if (e.key === 'ArrowLeft') this.set(side, this.width(side) - sign * step);
      else if (e.key === 'ArrowRight') this.set(side, this.width(side) + sign * step);
      else if (e.key === 'Home') this.set(side, MIN);
      else if (e.key === 'End') this.set(side, widest());
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    return handle;
  }
}
