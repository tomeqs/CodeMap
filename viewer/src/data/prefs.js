import { host } from './host.js';

/**
 * What the map remembers between visits: the panels' widths (for every map) and what is hidden (per map).
 * In a browser it is kept in localStorage, which may be blocked (a sandboxed frame, a private window): then nothing is
 * remembered. In VS Code a webview's storage does not last, so the extension keeps the values: they come with each
 * graph (`receive`) and every change goes back to it (`remember`).
 */
const PREFIX = 'codemap.';
const kept = new Map();

export const prefs = {
  get(key) {
    if (host) return kept.get(key);
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw === null ? undefined : JSON.parse(raw);
    } catch {
      return undefined;
    }
  },

  /** `undefined` forgets the key. */
  set(key, value) {
    if (host) {
      if (value === undefined) kept.delete(key);
      else kept.set(key, value);
      host.post('remember', { key, value: value ?? null });
      return;
    }

    try {
      if (value === undefined) localStorage.removeItem(PREFIX + key);
      else localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch {
      // storage blocked: the value just isn't remembered
    }
  },

  /** VS Code: the values the extension kept, sent with a graph. */
  receive(values) {
    if (!values || typeof values !== 'object') return;
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === undefined) kept.delete(key);
      else kept.set(key, value);
    }
  },
};
