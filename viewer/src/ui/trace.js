import { exceptionName, frameLabel, frameRows, traceMarkdown, traceSummary } from '../data/stacktrace.js';
import { copyMarkdown } from './details.js';
import { clear, h } from './dom.js';

/** What each status says on a frame's row. */
const STATUS = {
  code: { badge: '', title: 'Its method on the map' },
  file: { badge: 'by file:line', title: 'Found by its file and line, not by its name: renamed, or a build older than the map' },
  missing: { badge: 'not on the map', title: 'Its file is not on the map: generated code, another repository, a project left out' },
  outside: { badge: '', title: 'Outside the analyzed code: .NET, ASP.NET or a package' },
};

const PLACEHOLDER = 'Paste an exception: Exception.ToString(), a log, a crash report. Ctrl+V on the map does it too.';

/**
 * The Stack trace panel of the Trace view: the box to paste into, the exceptions and their frames (runs of frames
 * outside the code folded), a filter, Copy as Markdown and Show only these.
 */
export function traceSection(app) {
  const trace = app.trace;
  const section = h('div', { class: 'section trace' },
    h('h3', { title: 'The frames of a .NET exception on the map: from the entry (top) down to where it was thrown (red)' }, 'Stack trace',
      trace ? h('span', { class: 'links' }, h('button', { onClick: () => app.clearTrace() }, 'clear')) : null,
    ),
  );

  const area = h('textarea', { class: 'trace-input', rows: trace ? 3 : 9, spellcheck: 'false', placeholder: PLACEHOLDER, 'aria-label': 'Stack trace' });
  area.value = app.traceDraft ?? '';
  area.addEventListener('input', () => (app.traceDraft = area.value));
  const show = () => app.showTrace(area.value);
  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.preventDefault(), show());
  });
  section.append(area, h('div', { class: 'btns' }, h('button', { class: 'small primary', title: 'Ctrl+Enter', onClick: show }, 'Show on the map')));
  if (!trace) {
    section.append(h('div', { class: 'small faint' }, 'Each frame is matched to its method on the map, also when the trace comes from a build server (by the end of its path) or in another language.'));
    return section;
  }

  const s = trace.stats;
  section.append(
    h('div', { class: 'trace-summary' }, traceSummary(trace)),
    h('div', { class: 'small muted' }, `${s.inCode} of ${s.frames} frame${s.frames === 1 ? '' : 's'} in the code · ${s.methods} method${s.methods === 1 ? '' : 's'} in ${s.types} type${s.types === 1 ? '' : 's'}`),
  );

  const buttons = [];
  if (trace.tree.length) buttons.push(h('button', { class: 'small', onClick: () => app.sequence.show(trace) }, 'Sequence diagram'));
  buttons.push(h('button', { class: 'small', title: 'Each exception and its frames, with the map\'s ids and file:line: for an issue, a review or a prompt', onClick: (e) => copyMarkdown(e.currentTarget, traceMarkdown(trace)) }, 'Copy as Markdown'));
  if (trace.nodes.size) {
    const shown = app.state.focus?.trace;
    buttons.push(shown
      ? h('button', { class: 'small', onClick: () => app.showAll() }, 'Show all')
      : h('button', { class: 'small', title: 'Only the trace\'s methods and their types in the other views', onClick: () => app.showOnlyTrace() }, 'Show only these'));
  }

  section.append(h('div', { class: 'btns' }, buttons));
  if (!trace.nodes.size) section.append(h('div', { class: 'small warn-text' }, 'None of its frames is in the analyzed code: is it the right map?'));

  const filter = h('input', { type: 'search', class: 'trace-filter', placeholder: 'Filter frames…', value: app.traceFilter ?? '', 'aria-label': 'Filter frames' });
  const list = h('div', { class: 'trace-list' });
  filter.addEventListener('input', () => {
    app.traceFilter = filter.value;
    renderList(list, app, filter.value);
  });
  section.append(filter, list);
  renderList(list, app, app.traceFilter ?? '');
  return section;
}

function renderList(list, app, query) {
  const trace = app.trace;
  const q = query.trim().toLowerCase();
  const matches = (f) => !q || [f.text, frameLabel(f), f.node?.id ?? '', f.note ?? ''].some((t) => t.toLowerCase().includes(q));
  const selected = app.selection?.nodeId;
  clear(list);
  for (const e of trace.exceptions) {
    const frames = e.frames.filter(matches);
    if (q && !frames.length) continue;
    const thrown = e.frames.some((f) => f.node && trace.throwSites.has(f.node.id));
    const block = h('div', { class: 'trace-exc', style: { marginLeft: `${Math.min(e.depth, 6) * 10}px` } },
      h('div', { class: 'trace-head' + (thrown ? ' thrown' : ''), title: e.message || undefined },
        h('b', {}, e.type ? exceptionName(e) : 'Frames'),
        e.depth ? h('span', { class: 'faint' }, ' inner') : null,
        e.message ? h('span', { class: 'muted' }, ': ' + e.message.split('\n')[0]) : null,
      ),
    );
    // Filtered: the frames that match, none folded.
    const rows = q ? frames.map((frame) => ({ frame })) : frameRows(e);
    for (const row of rows) {
      if (row.frame) {
        block.append(frameRow(app, row.frame, selected));
        continue;
      }

      const fold = h('details', { class: 'trace-outside', 'data-key': `${e.index}:${row.outside[0].index}` },
        h('summary', { title: STATUS.outside.title }, `${row.outside.length} frame${row.outside.length === 1 ? '' : 's'} of ${row.group}`));
      fold.addEventListener('toggle', () => {
        if (fold.open && fold.children.length === 1) fold.append(...row.outside.map((f) => frameRow(app, f, selected)));
      });
      block.append(fold);
    }

    list.append(block);
  }

  if (!list.children.length) list.append(h('div', { class: 'small faint' }, 'No frame matches.'));
}

function frameRow(app, frame, selected) {
  const status = STATUS[frame.status];
  const throws = frame.node && app.trace.throwSites.has(frame.node.id) && frame.index === 0;
  const where = frame.file ? `${frame.file.replace(/\\/g, '/').split('/').pop()}:${frame.line}` : '';
  const title = [frame.text, frame.node ? frame.node.id : status.title, frame.note, frame.lineOutside ? `Line ${frame.line} is outside it: the code changed since that build` : null]
    .filter(Boolean).join('\n');
  const row = h('div', {
    class: `trace-frame ${frame.status}${frame.node && frame.node.id === selected ? ' selected' : ''}${throws ? ' throws' : ''}`,
    title,
    tabindex: frame.node ? 0 : -1,
    'data-node': frame.node?.id,
  },
  h('span', { class: 'n' }, frame.index + 1),
  h('div', { class: 'body' },
    h('div', { class: 'name' }, frameLabel(frame)),
    where || frame.note || status.badge
      ? h('div', { class: 'meta' },
        where ? h('span', { class: 'where' + (frame.lineOutside ? ' moved' : '') }, where) : null,
        frame.note ? h('span', { class: 'note' }, frame.note) : null,
        status.badge ? h('span', { class: 'badge' }, status.badge) : null)
      : null,
  ),
  );
  row.addEventListener('click', () => app.selectFrame(frame));
  row.addEventListener('dblclick', () => app.openFrame(frame));
  row.addEventListener('keydown', (e) => e.key === 'Enter' && app.openFrame(frame));
  return row;
}
