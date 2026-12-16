// Scan Everything Pro — integration tests: i18n parity, bundled pdf-lib
// operations (merge/split/rotate/numbers/watermark), docx + PDF writer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const L = require('../web/js/logic.js');
const DICT = require('../web/js/i18n.js');
const { PDFDocument, StandardFonts, degrees, rgb } =
  require('../web/js/vendor/pdf-lib.min.js');

test('i18n: AR/FR/EN key parity, no empty strings', () => {
  const langs = Object.keys(DICT).sort();
  assert.deepEqual(langs, ['ar', 'en', 'fr']);
  const base = Object.keys(DICT.ar).sort();
  assert.ok(base.length >= 120, `expected >=120 keys, got ${base.length}`);
  for (const lang of langs) {
    assert.deepEqual(Object.keys(DICT[lang]).sort(), base, `${lang} keys differ`);
    for (const k of base) assert.ok(DICT[lang][k].trim().length > 0, `${lang}.${k} empty`);
  }
});

test('i18n: honest-limit notes present in all languages', () => {
  for (const lang of ['ar', 'fr', 'en']) {
    assert.ok(DICT[lang].arabicOcrNote.length > 40);
    assert.ok(DICT[lang].passwordNote.length > 40);
    assert.ok(DICT[lang].sigLegal.length > 40);
    assert.ok(DICT[lang].translateNote.length > 40);
  }
});

async function makePdf(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595.28, 841.89]);
  return doc.save();
}

test('pdf-lib: merge preserves page counts', async () => {
  const a = await PDFDocument.load(await makePdf(2));
  const b = await PDFDocument.load(await makePdf(3));
  const out = await PDFDocument.create();
  for (const src of [a, b]) {
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach(p => out.addPage(p));
  }
  const bytes = await out.save();
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 5);
});

test('pdf-lib: split/extract + delete via copyPages', async () => {
  const src = await PDFDocument.load(await makePdf(6));
  const out = await PDFDocument.create();
  const idx = L.parsePageRanges('2-4,6', 6);
  assert.deepEqual(idx, [1, 2, 3, 5]);
  (await out.copyPages(src, idx)).forEach(p => out.addPage(p));
  assert.equal((await PDFDocument.load(await out.save())).getPageCount(), 4);
});

test('pdf-lib: rotate, page numbers, watermark', async () => {
  const doc = await PDFDocument.load(await makePdf(2));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.getPages().forEach((page, i) => {
    page.setRotation(degrees(90));
    page.drawText(`${i + 1} / 2`, { x: 280, y: 18, size: 10, font });
    page.drawText('CONFIDENTIEL', { x: 120, y: 420, size: 48, font,
      color: rgb(0.6, 0.6, 0.6), opacity: 0.28, rotate: degrees(35) });
  });
  const reloaded = await PDFDocument.load(await doc.save());
  assert.equal(reloaded.getPage(0).getRotation().angle, 90);
  assert.equal(reloaded.getPageCount(), 2);
});

test('buildPdfFromJpegs: valid multi-page PDF structure', async () => {
  // 1x1 white JPEG fixture
  const jpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==',
    'base64');
  const pdf = L.buildPdfFromJpegs([
    { jpeg: new Uint8Array(jpeg), width: 1, height: 1, pageWpt: 595.28, pageHpt: 841.89 },
    { jpeg: new Uint8Array(jpeg), width: 1, height: 1, pageWpt: 595.28, pageHpt: 841.89 },
  ]);
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 2);
});

test('buildDocx: real zip with document.xml, escaped text', () => {
  const docx = L.buildDocx('Ligne 1 <test> & "quotes"\nLigne 2', 'Titre');
  assert.equal(docx[0], 0x50); assert.equal(docx[1], 0x4b); // PK
  const text = Buffer.from(docx).toString('latin1');
  assert.ok(text.includes('word/document.xml'));
  assert.ok(text.includes('[Content_Types].xml'));
  assert.ok(text.includes('&lt;test&gt;'));
  assert.ok(!text.includes('<test>'));
});

test('vendor libs bundled with licenses noted', () => {
  const pdfjs = readFileSync(new URL('../web/js/vendor/pdf.min.js', import.meta.url), 'utf8');
  assert.ok(pdfjs.includes('Apache License'));
  const pdflib = readFileSync(new URL('../web/js/vendor/pdf-lib.min.js', import.meta.url), 'utf8');
  assert.ok(pdflib.length > 400000);
});
