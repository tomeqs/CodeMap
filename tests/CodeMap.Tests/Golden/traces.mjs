// The viewer's reading of the stack traces in Golden/traces/<map>.*.txt, as text: the reference the C# port
// (CodeMap.Insights.StackTraceMap) is checked against. A file holds one paste, or several after `===== name` lines.
// node tests/CodeMap.Tests/Golden/traces.mjs <map.codemap.json>  (needs npm ci in viewer/)
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CodeModel } from '../../../viewer/src/data/model.js';
import { buildStackTrace, traceText } from '../../../viewer/src/data/stacktrace.js';
import { toMermaid } from '../../../viewer/src/data/flow.js';

const mapPath = process.argv[2];
const name = basename(mapPath).replace(/\.codemap\.json$/, '');
const model = new CodeModel(JSON.parse(readFileSync(mapPath, 'utf8')));
const dir = join(dirname(mapPath), 'traces');
const files = readdirSync(dir).filter((f) => f.startsWith(name + '.') && f.endsWith('.txt')).sort();

const out = [];
for (const file of files) {
  for (const { title, text } of pastes(readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n'))) {
    out.push(`## ${file}${title ? ' ' + title : ''}`);
    const trace = buildStackTrace(model, text);
    out.push(traceText(trace));
    for (const root of trace.tree) out.push(toMermaid(root));
  }
}

process.stdout.write(out.join('\n'));

function pastes(text) {
  const parts = text.split(/^===== (.*)\n/m);
  const result = parts[0].trim() ? [{ title: '', text: parts[0] }] : [];
  for (let i = 1; i < parts.length; i += 2) result.push({ title: parts[i].trim(), text: parts[i + 1] ?? '' });
  return result;
}
