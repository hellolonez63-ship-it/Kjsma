// Minimal DOM/browser stub so app.js can be executed under Node and any
// top-level throw becomes visible instead of a silently dead page.
import { readFile } from 'node:fs/promises';

const ROOT = new URL('..', import.meta.url);
const html = await readFile(new URL('index.html', ROOT), 'utf8');
const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

const listeners = [];
const makeEl = (tag = 'div', id = null) => {
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    className: '',
    textContent: '',
    innerHTML: '',
    value: '',
    files: [],
    checked: false,
    disabled: false,
    width: 300,
    height: 150,
    dataset: {},
    style: {},
    children: [],
    classList: { add(){}, remove(){}, toggle(){}, contains(){ return false; } },
    addEventListener(type, fn, opts) { listeners.push({ el, type, fn }); },
    removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    removeChild() {}, remove() {},
    insertAdjacentHTML() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    getContext(kind) {
      if (kind === '2d') {
        return {
          canvas: el, imageSmoothingEnabled: true,
          clearRect(){}, fillRect(){}, drawImage(){}, putImageData(){},
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, fill(){}, stroke(){},
          save(){}, restore(){}, translate(){}, rotate(){}, scale(){}, setTransform(){},
          measureText: () => ({ width: 10 }), fillText(){},
          createLinearGradient: () => ({ addColorStop(){} }),
        };
      }
      return null; // no webgl2 -> exercise the graceful-degradation path
    },
    getBoundingClientRect: () => ({ width: 300, height: 150, top: 0, left: 0 }),
    click() { const l = listeners.filter((x) => x.el === el && x.type === 'click'); for (const x of l) x.fn({ target: el, preventDefault(){} }); },
    focus() {}, blur() {},
  };
  return el;
};

const cache = new Map();
const getById = (id) => {
  if (!cache.has(id)) cache.set(id, makeEl('div', id));
  return cache.get(id);
};

const document = {
  getElementById: (id) => (ids.has(id) ? getById(id) : null),
  querySelector: (sel) => (ids.has(sel.replace(/^#/, '')) ? getById(sel.replace(/^#/, '')) : makeEl('div', sel)),
  querySelectorAll: () => [],
  createElement: (tag) => makeEl(tag),
  addEventListener(type, fn) { listeners.push({ el: document, type, fn }); },
  body: makeEl('body'),
  documentElement: makeEl('html'),
  readyState: 'complete',
};

const win = {
  document,
  devicePixelRatio: 1,
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener(){}, removeEventListener(){} }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
  setTimeout: (fn) => { try { fn(); } catch (e) { console.log('[timers]', e.message); } return 0; },
  clearTimeout() {},
  setInterval: () => 0,
  clearInterval() {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  location: { href: 'http://localhost/', search: '', hash: '' },
  navigator: { userAgent: 'node', storage: { estimate: async () => ({ usage: 1024, quota: 1e9 }) } },
  performance: { now: () => Date.now() },
  Blob: globalThis.Blob,
  File: globalThis.File,
  URL: globalThis.URL,
  console,
  innerWidth: 1200,
  innerHeight: 800,
};

globalThis.window = win;
globalThis.document = document;
Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true, writable: true });
globalThis.localStorage = win.localStorage;
globalThis.location = win.location;
globalThis.requestAnimationFrame = win.requestAnimationFrame;
globalThis.devicePixelRatio = 1;
globalThis.indexedDB = undefined; // store.js must tolerate this
globalThis.ImageData = class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close(){} });

export const harness = { document, listeners, cache, getById, makeEl, win };
globalThis.__HARNESS = harness;

const errors = [];
process.on('unhandledRejection', (e) => errors.push('unhandledRejection: ' + (e?.message || e)));
process.on('uncaughtException', (e) => errors.push('uncaughtException: ' + (e?.message || e)));

try {
  await import(new URL('../app.js', import.meta.url).href);
} catch (err) {
  errors.push('import threw: ' + err.message + '\n' + (err.stack || '').split('\n').slice(1, 4).join('\n'));
}

await new Promise((r) => setImmediate(r));

console.log('listeners registered:', listeners.length);
for (const l of listeners) console.log(`  ${l.type.padEnd(10)} on #${l.el.id || l.el.tagName}`);
console.log('\nerrors:', errors.length ? '\n  ' + errors.join('\n  ') : 'none');
