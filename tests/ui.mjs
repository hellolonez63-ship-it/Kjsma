import { harness } from './dom.mjs';
import { readFile } from 'node:fs/promises';

const { getById, listeners } = harness;
const fire = (id, type, extra = {}) => {
  const el = getById(id);
  const hits = listeners.filter((l) => l.el === el && l.type === type);
  if (!hits.length) throw new Error(`no ${type} listener on #${id}`);
  for (const h of hits) h.fn({ target: el, preventDefault(){}, stopPropagation(){}, ...extra });
  return hits.length;
};

await new Promise((r) => setTimeout(r, 120));

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ': ' + detail : ''}`); }
};

console.log('\nui');

// --- the reported bug ---
check('#convert has a click listener', listeners.some((l) => l.el === getById('convert') && l.type === 'click'));

// With no model, pressing Convert must explain itself rather than do nothing.
const toastEl = getById('toast');
toastEl.textContent = '';
const n = fire('convert', 'click');
check('Convert responds with no model loaded', toastEl.textContent.length > 0, `toast: "${toastEl.textContent}"`);

// --- real conversion through the button ---
// A real ball keeps this honest. It is gitignored, so skip cleanly when absent.
let glb;
try {
  glb = await readFile(new URL('../fixtures/ui-ball.glb', import.meta.url));
} catch {
  console.log('\nui (skipped: fixtures/ui-ball.glb not present)');
  console.log('\n0 passed, 0 failed\n');
  process.exit(0);
}
const file = new File([glb], 'Adidas Fussballliebe Euro 2024 Winter.glb', { type: 'model/gltf-binary' });

const input = getById('fileInput');
Object.defineProperty(input, 'files', { value: [file], configurable: true });
fire('fileInput', 'change');

// handleModelFile is async; give the bake time to finish.
for (let i = 0; i < 80; i++) {
  await new Promise((r) => setTimeout(r, 100));
  const hint = getById('convertHint').textContent || '';
  if (/Baked in|Could not read|Bake failed/.test(hint)) break;
}

const hint = getById('convertHint').textContent;
check('model loaded and baked', /Baked in/.test(hint), `hint: "${hint}"`);
check('Convert button enabled after load', getById('convert').disabled === false);
check('download PNG enabled', getById('downloadPng').disabled === false);
check('size hint updated', /1024/.test(getById('sizeHint').textContent));

// pressing Convert again re-bakes without exploding
fire('convert', 'click');
await new Promise((r) => setTimeout(r, 300));
check('Convert re-runs cleanly', /Baked in/.test(getById('convertHint').textContent));

// changing size re-bakes
fire('sizeChips', 'click', { target: { closest: () => ({ dataset: { size: '512' }, classList: { toggle(){} } }) } });
await new Promise((r) => setTimeout(r, 1200));
check('size chip triggers a re-bake', /Baked in/.test(getById('convertHint').textContent));

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
