// Scan Everything Pro — PWA tests: manifest, icons, service worker shell,
// root redirect, install UX + browser OCR routing wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DICT = require('../web/js/i18n.js');
const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url));
const readText = (rel) => read(rel).toString('utf8');

function pngSize(buf) {
  assert.deepEqual([...buf.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature');
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('manifest: valid, standalone, RTL, relative start_url/scope', () => {
  const m = JSON.parse(readText('web/manifest.webmanifest'));
  assert.equal(m.name, 'Scan Everything Pro');
  assert.ok(m.short_name.length > 0 && m.short_name.length <= 12);
  assert.equal(m.lang, 'ar');
  assert.equal(m.dir, 'rtl');
  assert.equal(m.display, 'standalone');
  assert.equal(m.theme_color, '#0e5a56');
  assert.equal(m.background_color, '#eef3f2');
  // Served from /Scan-Everything-pro/web/ on GitHub Pages: must be relative.
  assert.ok(m.start_url.startsWith('./'), m.start_url);
  assert.ok(m.scope.startsWith('./'), m.scope);
  const byPurpose = {};
  for (const icon of m.icons) {
    assert.ok(existsSync(new URL('../web/' + icon.src, import.meta.url)),
      'icon file exists: ' + icon.src);
    byPurpose[icon.purpose + ':' + icon.sizes] = icon;
  }
  assert.ok(byPurpose['any:192x192'], '192 any icon');
  assert.ok(byPurpose['any:512x512'], '512 any icon');
  assert.ok(byPurpose['maskable:512x512'], '512 maskable icon');
});

test('icons: real PNGs with declared dimensions', () => {
  assert.deepEqual(pngSize(read('web/icons/icon-192.png')), [192, 192]);
  assert.deepEqual(pngSize(read('web/icons/icon-512.png')), [512, 512]);
  assert.deepEqual(pngSize(read('web/icons/icon-maskable-512.png')), [512, 512]);
  assert.deepEqual(pngSize(read('web/icons/apple-touch-icon.png')), [180, 180]);
});

test('service worker: versioned cache, shell list matches real files', () => {
  const sw = readText('web/sw.js');
  assert.match(sw, /se-pro-shell-v[\w.-]+/);
  const list = sw.match(/var SHELL = \[([\s\S]*?)\];/)[1];
  const entries = [...list.matchAll(/"(\.\/[^"]*)"/g)].map((x) => x[1]);
  assert.ok(entries.length >= 12, 'shell entries: ' + entries.length);
  for (const e of entries) {
    if (e === './') continue;
    assert.ok(existsSync(new URL('../web/' + e.slice(2), import.meta.url)),
      'cached file exists: ' + e);
  }
  for (const must of ['./index.html', './manifest.webmanifest', './css/style.css',
    './js/app.js', './js/vendor/pdf-lib.min.js', './icons/icon-192.png'])
    assert.ok(entries.includes(must), 'shell includes ' + must);
  // Cross-origin (translation API / OCR CDN) must never be cached.
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  // Updates must not wipe IndexedDB (library + OCR packs).
  assert.ok(!/indexedDB\.deleteDatabase/.test(sw));
  assert.match(sw, /se-pro-shell-/);
});

test('index.html: manifest, theme-color, icons linked', () => {
  const html = readText('web/index.html');
  assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
  assert.match(html, /name="theme-color" content="#0e5a56"/);
  assert.match(html, /rel="apple-touch-icon" href="icons\/apple-touch-icon\.png"/);
  assert.match(html, /rel="icon"[^>]*icons\/icon-192\.png/);
});

test('root index.html redirects to web/', () => {
  const html = readText('index.html');
  assert.match(html, /http-equiv="refresh" content="0; url=web\/"/);
  assert.match(html, /href="web\/"/);
});

test('app: SW registration guarded (secure context, not native shell)', () => {
  const app = readText('web/js/app.js');
  assert.match(app, /serviceWorker" in navigator && window\.isSecureContext/);
  assert.match(app, /navigator\.serviceWorker\.register\("sw\.js"\)/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /display-mode: standalone/);
});

test('app: browser OCR routes Latin to Tesseract eng+fra, Arabic ara+fra+eng', () => {
  const app = readText('web/js/app.js');
  assert.match(app, /ocrTesseractDataUrl\(dataUrl, \["eng", "fra"\]\)/);
  assert.match(app, /ocrTesseractDataUrl\(dataUrl, \["ara", "fra", "eng"\]\)/);
  assert.match(app, /capture", "environment"|"environment"/);
});

test('i18n: install + browser-OCR strings in all languages', () => {
  for (const lang of ['ar', 'fr', 'en'])
    for (const k of ['installApp', 'installHint', 'installSteps', 'installDone',
      'browserOcrNote', 'latinPack', 'printFallback'])
      assert.ok(DICT[lang][k] && DICT[lang][k].trim().length > 0, `${lang}.${k}`);
});
