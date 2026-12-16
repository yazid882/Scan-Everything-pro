import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../web/js/logic.js');

/* ---------------- helpers ---------------- */

function makeImg(w, h, fill) {
  const img = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const c = fill(x, y);
      img.data[p] = c[0];
      img.data[p + 1] = c[1];
      img.data[p + 2] = c[2];
      img.data[p + 3] = c.length > 3 ? c[3] : 255;
    }
  }
  return img;
}

function px(img, x, y) {
  const p = (y * img.width + x) * 4;
  return [img.data[p], img.data[p + 1], img.data[p + 2], img.data[p + 3]];
}

function meanLum(img) {
  let sum = 0;
  for (let p = 0; p < img.data.length; p += 4) {
    sum += 0.299 * img.data[p] + 0.587 * img.data[p + 1] + 0.114 * img.data[p + 2];
  }
  return sum / (img.width * img.height);
}

/** White page with thin black "text" bars. */
function textPage(w = 160, h = 120) {
  return makeImg(w, h, (x, y) => {
    const inBar = y % 20 >= 8 && y % 20 <= 10 && x >= 15 && x < w - 15 && x % 24 < 18;
    return inBar ? [20, 20, 20] : [245, 245, 245];
  });
}

/* ---------------- basics ---------------- */

test('clamp and CATEGORIES', () => {
  assert.equal(L.clamp(5, 0, 10), 5);
  assert.equal(L.clamp(-3, 0, 10), 0);
  assert.equal(L.clamp(99, 0, 10), 10);
  assert.deepEqual(L.CATEGORIES, [
    'documents', 'identity', 'passports', 'education',
    'work', 'contracts', 'receipts', 'personal',
  ]);
});

test('original filter returns an independent copy', () => {
  const img = textPage(40, 30);
  const out = L.applyFilter(img, 'original');
  assert.deepEqual([...out.data], [...img.data]);
  out.data[0] = 0;
  assert.notEqual(img.data[0], 0);
  assert.throws(() => L.applyFilter(img, 'sepia'), /invalid_filter/);
});

/* ---------------- filters ---------------- */

test('bw: only pure black/white, text black, background white', () => {
  const img = textPage();
  const out = L.applyFilter(img, 'bw');
  for (let p = 0; p < out.data.length; p += 4) {
    assert.ok(out.data[p] === 0 || out.data[p] === 255, `value ${out.data[p]}`);
    assert.equal(out.data[p], out.data[p + 1]);
    assert.equal(out.data[p], out.data[p + 2]);
    assert.equal(out.data[p + 3], 255);
  }
  assert.equal(px(out, 30, 9)[0], 0); // on a text bar
  assert.equal(px(out, 5, 5)[0], 255); // background
  // input untouched
  assert.equal(px(img, 30, 9)[0], 20);
});

test('bw: blackLevel raises the amount of black', () => {
  // Mid-gray text on white: only captured with a high black level.
  const img = makeImg(120, 90, (x, y) =>
    (y % 20 >= 8 && y % 20 <= 10 && x >= 15 && x < 105) ? [150, 150, 150] : [245, 245, 245]);
  const blackCount = (im) => {
    let n = 0;
    for (let p = 0; p < im.data.length; p += 4) if (im.data[p] === 0) n++;
    return n;
  };
  const low = blackCount(L.applyFilter(img, 'bw', { blackLevel: 0 }));
  const high = blackCount(L.applyFilter(img, 'bw', { blackLevel: 100 }));
  assert.ok(high > low, `high ${high} should exceed low ${low}`);
});

test('grayscale: R=G=B and luminance is right', () => {
  const img = makeImg(4, 1, (x) => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [10, 20, 30]][x]);
  const out = L.applyFilter(img, 'grayscale');
  for (let x = 0; x < 4; x++) {
    const [r, g, b] = px(out, x, 0);
    assert.equal(r, g);
    assert.equal(g, b);
  }
  assert.ok(Math.abs(px(out, 0, 0)[0] - 76) <= 1); // 0.299*255
  assert.ok(Math.abs(px(out, 1, 0)[0] - 150) <= 1); // 0.587*255
});

test('clean: whitens shadowed background, keeps dark text dark', () => {
  // Paper under a shadow gradient (130 left -> 210 right), thin dark text.
  const img = makeImg(160, 120, (x, y) => {
    const paper = 130 + (x / 159) * 80;
    const inBar = y % 20 >= 8 && y % 20 <= 10 && x >= 15 && x < 145 && x % 24 < 18;
    return inBar ? [35, 35, 35] : [paper, paper, paper];
  });
  const out = L.applyFilter(img, 'clean');
  assert.ok(px(out, 4, 4)[0] > 235, `shadow bg ${px(out, 4, 4)[0]}`);
  assert.ok(px(out, 155, 4)[0] > 235, `lit bg ${px(out, 155, 4)[0]}`);
  assert.ok(px(out, 30, 9)[0] < 90, `text ${px(out, 30, 9)[0]}`);
});

test('highcontrast: stretches a washed-out scan', () => {
  const img = makeImg(100, 80, (x, y) =>
    (y % 20 >= 8 && y % 20 <= 10 && x >= 10 && x < 90) ? [120, 120, 120] : [190, 190, 190]);
  const out = L.applyFilter(img, 'highcontrast');
  assert.ok(px(out, 5, 5)[0] > 230, `bg ${px(out, 5, 5)[0]}`);
  assert.ok(px(out, 20, 9)[0] < 40, `text ${px(out, 20, 9)[0]}`);
  const [r, g, b] = px(out, 20, 9);
  assert.equal(r, g);
  assert.equal(g, b);
});

test('colorcopy: whitens paper but keeps colour hue roughly', () => {
  // Grayish paper (205) with a red stamp patch in the middle.
  const img = makeImg(160, 160, (x, y) =>
    (x >= 65 && x < 95 && y >= 65 && y < 95) ? [200, 40, 40] : [205, 200, 190]);
  const out = L.applyFilter(img, 'colorcopy');
  const bg = px(out, 5, 5);
  assert.ok(bg[0] > 235 && bg[1] > 235 && bg[2] > 225, `bg ${bg}`);
  const stamp = px(out, 80, 80);
  assert.ok(stamp[0] > 180, `stamp R ${stamp[0]}`);
  assert.ok(stamp[0] - stamp[1] > 80, `stamp still red: ${stamp}`);
  assert.ok(Math.abs(stamp[1] - stamp[2]) < 40, `stamp G~B: ${stamp}`);
});

test('sharp: increases edge contrast at a step edge', () => {
  const img = makeImg(60, 40, (x) => (x < 30 ? [100, 100, 100] : [160, 160, 160]));
  const out = L.applyFilter(img, 'sharp');
  const left = px(out, 29, 20)[0];
  const right = px(out, 30, 20)[0];
  assert.ok(left < 100, `left of edge darkened: ${left}`);
  assert.ok(right > 160, `right of edge brightened: ${right}`);
  assert.ok(right - left > 60, `edge contrast ${right - left} > original 60`);
});

test('adjustments: brightness/contrast/saturation/sharpness/blackLevel', () => {
  const img = makeImg(50, 50, (x) => [100 + x, 80, 60]);
  const base = meanLum(img);
  assert.ok(meanLum(L.adjustImage(img, { brightness: 40 })) > base + 30);
  assert.ok(meanLum(L.adjustImage(img, { brightness: -40 })) < base - 30);
  // Saturation -100 -> grayscale
  const desat = L.adjustImage(img, { saturation: -100 });
  const [r, g, b] = px(desat, 25, 25);
  assert.ok(Math.abs(r - g) <= 1 && Math.abs(g - b) <= 1);
  // Contrast spreads values around mid-gray
  const two = makeImg(2, 1, (x) => (x === 0 ? [100, 100, 100] : [156, 156, 156]));
  const boosted = L.adjustImage(two, { contrast: 50 });
  assert.ok(px(boosted, 0, 0)[0] < 100);
  assert.ok(px(boosted, 1, 0)[0] > 156);
  // blackLevel 100 darkens mid-tones but keeps white white
  const mid = makeImg(2, 1, (x) => (x === 0 ? [128, 128, 128] : [255, 255, 255]));
  const darkened = L.adjustImage(mid, { blackLevel: 100 });
  assert.ok(px(darkened, 0, 0)[0] < 110, `mid ${px(darkened, 0, 0)[0]}`);
  assert.equal(px(darkened, 1, 0)[0], 255);
  // sharpness option sharpens an edge
  const edge = makeImg(60, 40, (x) => (x < 30 ? [100, 100, 100] : [160, 160, 160]));
  const sharpened = L.adjustImage(edge, { sharpness: 80 });
  assert.ok(px(sharpened, 30, 20)[0] - px(sharpened, 29, 20)[0] > 60);
  // neutral adjustments return an equal but independent copy; alpha kept
  const withAlpha = makeImg(3, 3, () => [10, 20, 30, 77]);
  const copy = L.adjustImage(withAlpha, {});
  assert.deepEqual([...copy.data], [...withAlpha.data]);
  assert.equal(px(L.adjustImage(withAlpha, { brightness: 10 }), 0, 0)[3], 77);
});

test('filters preserve alpha', () => {
  const img = makeImg(30, 30, () => [200, 100, 50, 90]);
  for (const f of ['bw', 'grayscale', 'clean', 'highcontrast', 'colorcopy', 'sharp']) {
    assert.equal(px(L.applyFilter(img, f), 15, 15)[3], 90, f);
  }
});

/* ---------------- geometry ---------------- */

test('resizeImageData: dims, solid colour, bilinear midpoint', () => {
  const solid = makeImg(10, 10, () => [50, 100, 150]);
  const big = L.resizeImageData(solid, 37, 23);
  assert.equal(big.width, 37);
  assert.equal(big.height, 23);
  assert.deepEqual(px(big, 18, 11), [50, 100, 150, 255]);
  const grad = makeImg(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255]));
  const wide = L.resizeImageData(grad, 5, 1);
  assert.equal(px(wide, 0, 0)[0], 0);
  assert.equal(px(wide, 4, 0)[0], 255);
  assert.ok(Math.abs(px(wide, 2, 0)[0] - 128) <= 2);
  const same = L.resizeImageData(solid, 10, 10);
  assert.deepEqual([...same.data], [...solid.data]);
  assert.notEqual(same.data, solid.data);
});

test('rotateImageData: 90/180/270 clockwise', () => {
  // 2x3: A B / C D / E F  (distinct reds)
  const vals = { A: 10, B: 20, C: 30, D: 40, E: 50, F: 60 };
  const img = makeImg(2, 3, (x, y) => {
    const v = [vals.A, vals.B, vals.C, vals.D, vals.E, vals.F][y * 2 + x];
    return [v, 0, 0];
  });
  const r90 = L.rotateImageData(img, 90);
  assert.equal(r90.width, 3);
  assert.equal(r90.height, 2);
  // clockwise: E C A / F D B
  assert.deepEqual([0, 1, 2].map((x) => px(r90, x, 0)[0]), [50, 30, 10]);
  assert.deepEqual([0, 1, 2].map((x) => px(r90, x, 1)[0]), [60, 40, 20]);
  const r180 = L.rotateImageData(img, 180);
  assert.deepEqual([px(r180, 0, 0)[0], px(r180, 1, 2)[0]], [60, 10]);
  const r270 = L.rotateImageData(img, 270);
  assert.deepEqual([0, 1, 2].map((x) => px(r270, x, 0)[0]), [20, 40, 60]);
  assert.deepEqual([...L.rotateImageData(r90, 270).data], [...img.data]);
  assert.throws(() => L.rotateImageData(img, 45), /invalid_rotation/);
});

test('flipImageData and cropImageData', () => {
  const img = makeImg(3, 2, (x, y) => [y * 3 + x, 0, 0]); // 0 1 2 / 3 4 5
  const fh = L.flipImageData(img, 'h');
  assert.deepEqual([0, 1, 2].map((x) => px(fh, x, 0)[0]), [2, 1, 0]);
  const fv = L.flipImageData(img, 'v');
  assert.deepEqual([0, 1, 2].map((x) => px(fv, x, 0)[0]), [3, 4, 5]);
  assert.throws(() => L.flipImageData(img, 'd'), /invalid_axis/);

  const cropped = L.cropImageData(img, 1, 0, 2, 2);
  assert.equal(cropped.width, 2);
  assert.equal(px(cropped, 0, 0)[0], 1);
  assert.equal(px(cropped, 1, 1)[0], 5);
  // clamped to bounds
  const clamped = L.cropImageData(img, -5, -5, 100, 100);
  assert.equal(clamped.width, 3);
  assert.equal(clamped.height, 2);
  const partial = L.cropImageData(img, 2, 1, 10, 10);
  assert.deepEqual([partial.width, partial.height, px(partial, 0, 0)[0]], [1, 1, 5]);
  assert.throws(() => L.cropImageData(img, 10, 10, 5, 5), /invalid_crop/);
});

function applyH(H, x, y) {
  const d = H[6] * x + H[7] * y + 1;
  return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
}

test('homography: identity and a known mapping', () => {
  const quad = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }];
  const id = L.homography(quad, quad);
  const [ix, iy] = applyH(id, 37, 41);
  assert.ok(Math.abs(ix - 37) < 1e-6 && Math.abs(iy - 41) < 1e-6);

  const dst = [{ x: 10, y: 20 }, { x: 210, y: 20 }, { x: 210, y: 180 }, { x: 10, y: 180 }];
  const H = L.homography(quad, dst);
  for (let i = 0; i < 4; i++) {
    const [X, Y] = applyH(H, quad[i].x, quad[i].y);
    assert.ok(Math.abs(X - dst[i].x) < 1e-6, `corner ${i} X`);
    assert.ok(Math.abs(Y - dst[i].y) < 1e-6, `corner ${i} Y`);
  }
  // centre maps to centre for this affine case
  const [cx, cy] = applyH(H, 50, 40);
  assert.ok(Math.abs(cx - 110) < 1e-6 && Math.abs(cy - 100) < 1e-6);
});

test('warpPerspective: corner colours land in the right corners', () => {
  // Four colour quadrants: TL red, TR green, BR blue, BL yellow.
  const img = makeImg(100, 100, (x, y) => {
    if (x < 50 && y < 50) return [255, 0, 0];
    if (x >= 50 && y < 50) return [0, 255, 0];
    if (x >= 50 && y >= 50) return [0, 0, 255];
    return [255, 255, 0];
  });
  const quad = [{ x: 0, y: 0 }, { x: 99, y: 0 }, { x: 99, y: 99 }, { x: 0, y: 99 }];
  const out = L.warpPerspective(img, quad, 50, 50);
  assert.deepEqual(px(out, 2, 2).slice(0, 3), [255, 0, 0]);
  assert.deepEqual(px(out, 47, 2).slice(0, 3), [0, 255, 0]);
  assert.deepEqual(px(out, 47, 47).slice(0, 3), [0, 0, 255]);
  assert.deepEqual(px(out, 2, 47).slice(0, 3), [255, 255, 0]);

  // Quad reaching outside the source -> white out-of-bounds.
  const outside = L.warpPerspective(img,
    [{ x: -50, y: -50 }, { x: 49, y: -50 }, { x: 49, y: 49 }, { x: -50, y: 49 }], 50, 50);
  assert.deepEqual(px(outside, 2, 2).slice(0, 3), [255, 255, 255]);
  assert.deepEqual(px(outside, 47, 47).slice(0, 3), [255, 0, 0]);
});

test('quadOutputSize from edge lengths, min 50', () => {
  const size = L.quadOutputSize([
    { x: 0, y: 0 }, { x: 300, y: 10 }, { x: 290, y: 410 }, { x: 5, y: 400 },
  ]);
  assert.ok(Math.abs(size.width - 300) <= 2, `w ${size.width}`);
  assert.ok(Math.abs(size.height - 400) <= 2, `h ${size.height}`);
  const tiny = L.quadOutputSize([
    { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
  ]);
  assert.deepEqual(tiny, { width: 50, height: 50 });
});

test('detectCorners: rotated white document on dark background', () => {
  const W = 240, H = 180, cx = 120, cy = 90, rw = 150, rh = 95;
  const angle = 18 * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const img = makeImg(W, H, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    return (Math.abs(u) <= rw / 2 && Math.abs(v) <= rh / 2)
      ? [240, 240, 240] : [35, 35, 35];
  });
  // True corners TL,TR,BR,BL in normalized coords.
  const trueCorners = [[-rw / 2, -rh / 2], [rw / 2, -rh / 2], [rw / 2, rh / 2], [-rw / 2, rh / 2]]
    .map(([u, v]) => ({
      x: (cx + u * cos - v * sin) / (W - 1),
      y: (cy + u * sin + v * cos) / (H - 1),
    }));
  const { quad, confidence } = L.detectCorners(img);
  assert.equal(quad.length, 4);
  for (let i = 0; i < 4; i++) {
    const dist = Math.hypot(quad[i].x - trueCorners[i].x, quad[i].y - trueCorners[i].y);
    assert.ok(dist < 0.07, `corner ${i} off by ${dist.toFixed(3)}`);
    assert.ok(quad[i].x >= 0 && quad[i].x <= 1 && quad[i].y >= 0 && quad[i].y <= 1);
  }
  assert.ok(confidence > 0.5, `confidence ${confidence}`);
});

test('detectCorners: uniform image is degenerate with low confidence', () => {
  const img = makeImg(120, 90, () => [128, 128, 128]);
  const { quad, confidence } = L.detectCorners(img);
  assert.ok(confidence <= 0.2, `confidence ${confidence}`);
  assert.equal(quad.length, 4);
  assert.ok(quad[0].x < quad[1].x && quad[0].y < quad[3].y);
});

/* ---------------- A4 layout ---------------- */

test('a4Layout: counts 1/2/4/6/8, both orientations', () => {
  for (const orientation of ['portrait', 'landscape']) {
    for (const count of [1, 2, 4, 6, 8]) {
      const marginMm = 10, spacingMm = 5, imgAspect = 0.707; // ~A-series
      const layout = L.a4Layout({ count, orientation, marginMm, spacingMm, imgAspect });
      assert.equal(layout.pageWmm, orientation === 'portrait' ? 210 : 297);
      assert.equal(layout.pageHmm, orientation === 'portrait' ? 297 : 210);
      assert.equal(layout.placements.length, count);
      assert.ok(layout.cols * layout.rows >= count);
      for (const p of layout.placements) {
        assert.ok(p.x >= marginMm - 1e-9, `x ${p.x}`);
        assert.ok(p.y >= marginMm - 1e-9, `y ${p.y}`);
        assert.ok(p.x + p.w <= layout.pageWmm - marginMm + 1e-9);
        assert.ok(p.y + p.h <= layout.pageHmm - marginMm + 1e-9);
        assert.ok(Math.abs(p.w / p.h - imgAspect) < 1e-9, 'aspect preserved');
      }
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const a = layout.placements[i], b = layout.placements[j];
          const overlap = a.x < b.x + b.w - 1e-9 && b.x < a.x + a.w - 1e-9 &&
            a.y < b.y + b.h - 1e-9 && b.y < a.y + a.h - 1e-9;
          assert.ok(!overlap, `${orientation} x${count}: ${i} overlaps ${j}`);
        }
      }
    }
  }
  // Single copy in portrait fills the usable width for a tall image.
  const one = L.a4Layout({ count: 1, orientation: 'portrait', marginMm: 10, spacingMm: 5, imgAspect: 0.5 });
  assert.equal(one.cols, 1);
  assert.equal(one.rows, 1);
  assert.ok(Math.abs(one.placements[0].h - 277) < 1e-9);
});

/* ---------------- PDF ---------------- */

// A real 4x4 red JPEG (generated fixture, embedded as base64).
const JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDgKKKK+eP2E//Z';

test('buildPdfFromJpegs: structure, page count, xref offsets', () => {
  const jpeg = new Uint8Array(Buffer.from(JPEG_B64, 'base64'));
  assert.equal(jpeg[0], 0xFF);
  assert.equal(jpeg[1], 0xD8); // SOI: it really is a JPEG
  const pdf = L.buildPdfFromJpegs([
    { jpeg, width: 4, height: 4, pageWpt: 595, pageHpt: 842 },
    { jpeg, width: 4, height: 4, pageWpt: 842, pageHpt: 595, marginPt: 36 },
  ]);
  const text = Buffer.from(pdf).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.equal((text.match(/\/Type \/Page[^s]/g) || []).length, 2);
  assert.equal((text.match(/\/DCTDecode/g) || []).length, 2);
  assert.ok(text.includes('/Count 2'));
  assert.ok(text.includes('xref'));
  assert.ok(text.includes('trailer'));
  // startxref must point exactly at the xref table.
  const m = text.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(m, 'startxref present');
  assert.equal(text.slice(Number(m[1]), Number(m[1]) + 4), 'xref');
  // Every xref offset must point at its "N 0 obj" header.
  const xrefBody = text.slice(Number(m[1]));
  const entries = [...xrefBody.matchAll(/^(\d{10}) 00000 n /gm)];
  assert.equal(entries.length, 8); // catalog, pages, 2x(page+content+image)
  entries.forEach((entry, i) => {
    const off = Number(entry[1]);
    assert.ok(text.startsWith(`${i + 1} 0 obj`, off), `object ${i + 1} offset`);
  });
  assert.throws(() => L.buildPdfFromJpegs([]), /no_pages/);
});

/* ---------------- page ranges ---------------- */

test('parsePageRanges: valid forms', () => {
  assert.deepEqual(L.parsePageRanges('1-3,5,8-', 10), [0, 1, 2, 4, 7, 8, 9]);
  assert.deepEqual(L.parsePageRanges('3', 5), [2]);
  assert.deepEqual(L.parsePageRanges(' 2 - 4 , 1 ', 5), [0, 1, 2, 3]);
  assert.deepEqual(L.parsePageRanges('2,2,1-2', 5), [0, 1]); // dedup + sort
  assert.deepEqual(L.parsePageRanges('-2', 5), [0, 1]);
  assert.deepEqual(L.parsePageRanges('5-', 5), [4]);
});

test('parsePageRanges: invalid input throws invalid_range', () => {
  for (const bad of ['', 'abc', '0', '6', '3-2', '1,,2', '1.5', '1-9', '-', '2-a']) {
    assert.throws(() => L.parsePageRanges(bad, 5), /invalid_range/, JSON.stringify(bad));
  }
});

/* ---------------- library ---------------- */

test('library: add/rename/category/favorite/trash/restore/delete', () => {
  const lib = L.createLibrary();
  assert.deepEqual(lib, { docs: [], folders: [], seq: 1 });
  const a = L.addDoc(lib, { title: 'Passport scan', category: 'passports', kind: 'image', pages: 1, sizeBytes: 1234, dataRef: 'ref-a', createdAt: 1000 });
  const b = L.addDoc(lib, { title: 'Contract 2026', category: 'contracts', createdAt: 2000 });
  assert.equal(a.id, 'doc1');
  assert.equal(b.id, 'doc2');
  assert.equal(a.createdAt, 1000);
  assert.equal(a.updatedAt, 1000);
  assert.equal(a.folderId, null);
  assert.equal(a.favorite, false);
  assert.equal(a.trashed, false);
  assert.equal(b.kind, 'pdf'); // default
  assert.throws(() => L.addDoc(lib, { title: 'x', category: 'nope' }), /invalid_category/);

  L.renameDoc(lib, a.id, 'My passport');
  assert.equal(L.searchDocs(lib, { query: 'passport' })[0].title, 'My passport');
  L.setCategory(lib, a.id, 'identity');
  assert.equal(a.category, 'identity');
  assert.equal(L.toggleFavorite(lib, a.id).favorite, true);
  assert.equal(L.toggleFavorite(lib, a.id).favorite, false);
  L.toggleFavorite(lib, a.id);

  L.trashDoc(lib, b.id);
  assert.equal(L.searchDocs(lib, {}).length, 1); // trashed hidden by default
  assert.deepEqual(L.searchDocs(lib, { trashed: true }).map((d) => d.id), [b.id]);
  L.restoreDoc(lib, b.id);
  assert.equal(L.searchDocs(lib, {}).length, 2);

  const removed = L.permanentDelete(lib, b.id);
  assert.equal(removed.id, b.id);
  assert.equal(L.permanentDelete(lib, b.id), null);
  assert.equal(L.renameDoc(lib, 'missing', 'x'), null);
  assert.equal(lib.docs.length, 1);
});

test('library: folders and search/sort', () => {
  const lib = L.createLibrary();
  const work = L.addFolder(lib, 'Work');
  const home = L.addFolder(lib, 'Home');
  assert.notEqual(work.id, home.id);
  const d1 = L.addDoc(lib, { title: 'Invoice March', category: 'receipts', folderId: work.id, createdAt: 300 });
  const d2 = L.addDoc(lib, { title: 'invoice april', category: 'receipts', folderId: work.id, createdAt: 100, favorite: true });
  const d3 = L.addDoc(lib, { title: 'Diploma', category: 'education', createdAt: 200 });

  // query is case-insensitive on title
  assert.deepEqual(L.searchDocs(lib, { query: 'INVOICE', sort: 'dateAsc' }).map((d) => d.id), [d2.id, d1.id]);
  assert.deepEqual(L.searchDocs(lib, { category: 'receipts', sort: 'dateDesc' }).map((d) => d.id), [d1.id, d2.id]);
  assert.deepEqual(L.searchDocs(lib, { folderId: work.id, sort: 'nameAsc' }).map((d) => d.id), [d2.id, d1.id]);
  assert.deepEqual(L.searchDocs(lib, { folderId: null }).map((d) => d.id), [d3.id]); // unfiled
  assert.deepEqual(L.searchDocs(lib, { favoriteOnly: true }).map((d) => d.id), [d2.id]);
  assert.deepEqual(L.searchDocs(lib, { sort: 'nameDesc' }).map((d) => d.title),
    ['Invoice March', 'invoice april', 'Diploma']);
  assert.deepEqual(L.searchDocs(lib, { sort: 'dateAsc' }).map((d) => d.id), [d2.id, d3.id, d1.id]);

  L.renameFolder(lib, home.id, 'Maison');
  assert.equal(lib.folders.find((f) => f.id === home.id).name, 'Maison');
  const removedFolder = L.deleteFolder(lib, work.id);
  assert.equal(removedFolder.id, work.id);
  assert.equal(d1.folderId, null); // docs unfiled, not deleted
  assert.equal(d2.folderId, null);
  assert.equal(lib.docs.length, 3);
  assert.equal(L.deleteFolder(lib, 'missing'), null);
});

test('library: JSON round-trip preserves everything', () => {
  const lib = L.createLibrary();
  const folder = L.addFolder(lib, 'IDs');
  L.addDoc(lib, {
    title: 'CIN', category: 'identity', folderId: folder.id, favorite: true,
    kind: 'image', pages: 2, sizeBytes: 98765, dataRef: 'blob-1',
    createdAt: 111, updatedAt: 222,
  });
  L.addDoc(lib, { title: 'Old scan', trashed: true, createdAt: 333 });
  const restored = JSON.parse(JSON.stringify(lib));
  assert.deepEqual(restored, lib);
  // seq survives, so new ids never collide after a reload
  const next = L.addDoc(restored, { title: 'New' });
  assert.ok(!lib.docs.some((d) => d.id === next.id));
});

/* ---------------- crypto / bytes ---------------- */

test('sha256Hex: known vectors', () => {
  assert.equal(L.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(L.sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(L.sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592');
  assert.equal(L.sha256Hex('1234').length, 64);
  assert.notEqual(L.sha256Hex('1234'), L.sha256Hex('1235'));
});

test('crc32: known value', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(L.crc32(bytes), 0xCBF43926);
  assert.equal(L.crc32(new Uint8Array(0)), 0);
});

test('removeWhiteBackground: alpha by whiteness, RGB kept', () => {
  const img = makeImg(4, 1, (x) => [
    [255, 255, 255], // pure white -> transparent
    [0, 0, 0],       // black -> opaque
    [225, 225, 225], // inside feather band (210..240) -> half alpha
    [255, 0, 0],     // saturated red -> opaque despite bright channel
  ][x]);
  const out = L.removeWhiteBackground(img);
  assert.equal(px(out, 0, 0)[3], 0);
  assert.equal(px(out, 1, 0)[3], 255);
  assert.ok(Math.abs(px(out, 2, 0)[3] - 128) <= 2, `feather alpha ${px(out, 2, 0)[3]}`);
  assert.equal(px(out, 3, 0)[3], 255);
  assert.deepEqual(px(out, 0, 0).slice(0, 3), [255, 255, 255]); // RGB preserved
  assert.equal(px(img, 0, 0)[3], 255); // input untouched
  // custom threshold/feather
  const strict = L.removeWhiteBackground(img, 200, 0);
  assert.equal(px(strict, 2, 0)[3], 0);
  assert.equal(px(strict, 1, 0)[3], 255);
});

test('zipStore: PK signatures and entry names', () => {
  const zip = L.zipStore([
    { name: 'a.txt', data: new TextEncoder().encode('hello') },
    { name: 'dir/b.txt', data: new TextEncoder().encode('world!') },
  ]);
  const text = Buffer.from(zip).toString('latin1');
  assert.equal(zip[0], 0x50); // P
  assert.equal(zip[1], 0x4B); // K
  assert.equal(zip[2], 0x03);
  assert.equal(zip[3], 0x04); // local header
  assert.ok(text.includes('PK\x01\x02'), 'central directory');
  assert.ok(text.includes('PK\x05\x06'), 'end of central directory');
  assert.ok(text.includes('a.txt'));
  assert.ok(text.includes('dir/b.txt'));
  assert.ok(text.includes('hello')); // stored, not compressed
  // End record: entry count 2
  const eocd = text.lastIndexOf('PK\x05\x06');
  assert.equal(zip[eocd + 10] + (zip[eocd + 11] << 8), 2);
});

test('buildDocx: real OOXML package with escaped text', () => {
  const docx = L.buildDocx('First line\nSecond <line> & "quotes"\n\nLast', 'My Title');
  const text = Buffer.from(docx).toString('latin1');
  assert.equal(docx[0], 0x50);
  assert.equal(docx[1], 0x4B);
  assert.ok(text.includes('[Content_Types].xml'));
  assert.ok(text.includes('_rels/.rels'));
  assert.ok(text.includes('word/document.xml'));
  assert.ok(text.includes('My Title'));
  assert.ok(text.includes('First line'));
  assert.ok(text.includes('Second &lt;line&gt; &amp; &quot;quotes&quot;'));
  assert.ok(!text.includes('Second <line>'));
});

/* ---------------- backup / text ---------------- */

test('backup export/import round-trip and validation', () => {
  const lib = L.createLibrary();
  const folder = L.addFolder(lib, 'Work');
  L.addDoc(lib, { title: 'Contract', category: 'contracts', folderId: folder.id, dataRef: 'ref-1' });
  const files = { 'ref-1': 'aGVsbG8=' };
  const json = L.exportBackup(lib, files);
  const parsed = JSON.parse(json);
  assert.equal(parsed.app, 'ScanEverythingPro');
  assert.equal(parsed.version, 1);
  assert.ok(parsed.exportedAt);
  const restored = L.importBackup(json);
  assert.deepEqual(restored.library, lib);
  assert.deepEqual(restored.files, files);

  for (const bad of ['not json', '{}', '{"app":"Other","version":1,"library":{"docs":[],"folders":[],"seq":1},"files":{}}',
    '{"app":"ScanEverythingPro","version":2,"library":{"docs":[],"folders":[],"seq":1},"files":{}}',
    '{"app":"ScanEverythingPro","version":1,"library":{"docs":[]},"files":{}}',
    '{"app":"ScanEverythingPro","version":1,"library":{"docs":[],"folders":[],"seq":1},"files":{"a":5}}']) {
    assert.throws(() => L.importBackup(bad), /invalid_backup/);
  }
});

test('ocrCleanText normalizes whitespace and blank lines', () => {
  assert.equal(L.ocrCleanText('  hello   world  \n\n\n\n\nnext\tline  \n'),
    'hello world\n\nnext line');
  assert.equal(L.ocrCleanText('\n\n\na\nb\n\n\n'), 'a\nb');
  assert.equal(L.ocrCleanText('a\r\nb'), 'a\nb');
  assert.equal(L.ocrCleanText(''), '');
});

test('searchInText: count and positions, case-insensitive', () => {
  const res = L.searchInText('Scan the scan, SCANNER!', 'scan');
  assert.equal(res.count, 3);
  assert.deepEqual(res.positions, [0, 9, 15]);
  assert.deepEqual(L.searchInText('hello', ''), { count: 0, positions: [] });
  assert.deepEqual(L.searchInText('hello', 'xyz'), { count: 0, positions: [] });
  assert.equal(L.searchInText('aaaa', 'aa').count, 2); // non-overlapping
});

test('formatBytes and suggestDocName', () => {
  assert.equal(L.formatBytes(0), '0 B');
  assert.equal(L.formatBytes(512), '512 B');
  assert.equal(L.formatBytes(1024), '1 KB');
  assert.equal(L.formatBytes(1536), '1.5 KB');
  assert.equal(L.formatBytes(Math.round(1.2 * 1024 * 1024)), '1.2 MB');
  assert.equal(L.formatBytes(3 * 1024 * 1024 * 1024), '3 GB');

  const date = new Date(2026, 11, 16, 14, 30);
  assert.equal(L.suggestDocName('Scan', date), 'Scan 2026-12-16 14.30');
  assert.equal(L.suggestDocName('Receipt', new Date(2026, 0, 5, 9, 7)),
    'Receipt 2026-01-05 09.07');
});
