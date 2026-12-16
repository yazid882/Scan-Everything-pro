/*
 * Scan Everything Pro — pure logic module.
 * No DOM access. Works in the browser (window.SELogic) and in Node
 * (module.exports). ES2019-compatible syntax for older WebViews.
 *
 * Image objects are { data: Uint8ClampedArray (RGBA), width, height }.
 * Image functions never mutate their input; they return new image objects.
 * (Library functions are the exception: they mutate the library object
 * passed in, as documented per function.)
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function clamp(v, min, max) {
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  var CATEGORIES = [
    'documents', 'identity', 'passports', 'education',
    'work', 'contracts', 'receipts', 'personal'
  ];

  function makeImage(width, height) {
    return {
      data: new Uint8ClampedArray(width * height * 4),
      width: width,
      height: height
    };
  }

  function cloneImage(img) {
    var out = makeImage(img.width, img.height);
    out.data.set(img.data);
    return out;
  }

  function luminanceArray(img) {
    var w = img.width, h = img.height, d = img.data;
    var lum = new Float32Array(w * h);
    for (var i = 0, p = 0; i < lum.length; i++, p += 4) {
      lum[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }
    return lum;
  }

  /*
   * Separable sliding-window box blur of a single Float32 channel.
   * O(w*h) regardless of radius; edge windows shrink (no wraparound),
   * so border means are computed over the pixels that actually exist.
   */
  function boxBlurChannel(src, w, h, radius) {
    var tmp = new Float32Array(w * h);
    var out = new Float32Array(w * h);
    if (radius < 1) {
      out.set(src);
      return out;
    }
    var x, y, row, sum, count, lo, hi;
    // Horizontal pass.
    for (y = 0; y < h; y++) {
      row = y * w;
      sum = 0;
      hi = Math.min(w - 1, radius);
      for (x = 0; x <= hi; x++) sum += src[row + x];
      for (x = 0; x < w; x++) {
        lo = Math.max(0, x - radius);
        hi = Math.min(w - 1, x + radius);
        count = hi - lo + 1;
        tmp[row + x] = sum / count;
        if (x - radius >= 0) sum -= src[row + x - radius];
        if (x + radius + 1 < w) sum += src[row + x + radius + 1];
      }
    }
    // Vertical pass with running column sums (row-major, cache friendly).
    var colSums = new Float64Array(w);
    hi = Math.min(h - 1, radius);
    for (y = 0; y <= hi; y++) {
      row = y * w;
      for (x = 0; x < w; x++) colSums[x] += tmp[row + x];
    }
    for (y = 0; y < h; y++) {
      lo = Math.max(0, y - radius);
      hi = Math.min(h - 1, y + radius);
      count = hi - lo + 1;
      row = y * w;
      for (x = 0; x < w; x++) out[row + x] = colSums[x] / count;
      if (y - radius >= 0) {
        var rOut = (y - radius) * w;
        for (x = 0; x < w; x++) colSums[x] -= tmp[rOut + x];
      }
      if (y + radius + 1 < h) {
        var rIn = (y + radius + 1) * w;
        for (x = 0; x < w; x++) colSums[x] += tmp[rIn + x];
      }
    }
    return out;
  }

  function extractChannel(img, channel) {
    var n = img.width * img.height;
    var out = new Float32Array(n);
    var d = img.data;
    for (var i = 0; i < n; i++) out[i] = d[i * 4 + channel];
    return out;
  }

  /* Unsharp mask: out = src + amount * (src - blur(src)). New image. */
  function unsharpMask(img, amount, radius) {
    var w = img.width, h = img.height;
    var out = cloneImage(img);
    var d = img.data, od = out.data;
    for (var c = 0; c < 3; c++) {
      var blurred = boxBlurChannel(extractChannel(img, c), w, h, radius);
      for (var i = 0; i < w * h; i++) {
        var p = i * 4 + c;
        od[p] = d[p] + amount * (d[p] - blurred[i]);
      }
    }
    return out;
  }

  function normalizeOpts(opts) {
    opts = opts || {};
    function num(v, def, min, max) {
      if (typeof v !== 'number' || !isFinite(v)) return def;
      return clamp(v, min, max);
    }
    return {
      brightness: num(opts.brightness, 0, -100, 100),
      contrast: num(opts.contrast, 0, -100, 100),
      saturation: num(opts.saturation, 0, -100, 100),
      sharpness: num(opts.sharpness, 0, 0, 100),
      blackLevel: num(opts.blackLevel, 50, 0, 100)
    };
  }

  /*
   * Apply brightness/contrast/saturation/blackLevel/sharpness to an image
   * we own (mutates and/or returns a replacement when sharpening).
   * blackLevel 50 is neutral; >50 darkens dark/mid pixels (gamma > 1,
   * white stays white), <50 lifts them. Skipped for the bw filter, where
   * blackLevel instead moves the adaptive threshold.
   */
  function applyAdjustmentsOwned(img, o, skipBlackLevel) {
    var brightnessAdd = o.brightness * 255 / 100;
    var contrastFactor = o.contrast >= 0
      ? 1 + o.contrast / 50
      : 1 + o.contrast / 100;
    var satFactor = 1 + o.saturation / 100;
    var gamma = skipBlackLevel ? 1 : 0.5 + o.blackLevel / 100;
    var needsPixelPass = brightnessAdd !== 0 || contrastFactor !== 1 ||
      satFactor !== 1 || gamma !== 1;
    if (needsPixelPass) {
      var lut = null;
      if (gamma !== 1) {
        lut = new Uint8ClampedArray(256);
        for (var i = 0; i < 256; i++) {
          lut[i] = 255 * Math.pow(i / 255, gamma);
        }
      }
      var d = img.data;
      for (var p = 0; p < d.length; p += 4) {
        var r = (d[p] - 128) * contrastFactor + 128 + brightnessAdd;
        var g = (d[p + 1] - 128) * contrastFactor + 128 + brightnessAdd;
        var b = (d[p + 2] - 128) * contrastFactor + 128 + brightnessAdd;
        if (satFactor !== 1) {
          var gray = 0.299 * r + 0.587 * g + 0.114 * b;
          r = gray + (r - gray) * satFactor;
          g = gray + (g - gray) * satFactor;
          b = gray + (b - gray) * satFactor;
        }
        if (lut) {
          d[p] = lut[clamp(Math.round(r), 0, 255)];
          d[p + 1] = lut[clamp(Math.round(g), 0, 255)];
          d[p + 2] = lut[clamp(Math.round(b), 0, 255)];
        } else {
          d[p] = r;
          d[p + 1] = g;
          d[p + 2] = b;
        }
        // Alpha (d[p + 3]) is preserved untouched.
      }
    }
    if (o.sharpness > 0) {
      return unsharpMask(img, o.sharpness / 100 * 1.2, 2);
    }
    return img;
  }

  /* Just the opts adjustments on the original image. New image. */
  function adjustImage(img, opts) {
    return applyAdjustmentsOwned(cloneImage(img), normalizeOpts(opts), false);
  }

  /* ------------------------------------------------------------------ */
  /* Filters                                                             */
  /* ------------------------------------------------------------------ */

  function filterBw(img, blackLevel) {
    var w = img.width, h = img.height;
    var lum = luminanceArray(img);
    // Integral image (summed-area table) for O(1) window means.
    var iw = w + 1;
    var integral = new Float64Array(iw * (h + 1));
    var x, y;
    for (y = 0; y < h; y++) {
      var rowSum = 0;
      var srcRow = y * w;
      var intRow = (y + 1) * iw;
      var intRowAbove = y * iw;
      for (x = 0; x < w; x++) {
        rowSum += lum[srcRow + x];
        integral[intRow + x + 1] = integral[intRowAbove + x + 1] + rowSum;
      }
    }
    var win = Math.max(15, (Math.min(w, h) / 16) | 0);
    if (win % 2 === 0) win += 1;
    var radius = win >> 1;
    // Higher blackLevel -> threshold closer to/above the local mean ->
    // more pixels become black. blackLevel 50 -> offset 8.
    var offset = 8 + (50 - blackLevel) * 0.4;
    var out = makeImage(w, h);
    var d = img.data, od = out.data;
    for (y = 0; y < h; y++) {
      var y0 = Math.max(0, y - radius);
      var y1 = Math.min(h - 1, y + radius);
      for (x = 0; x < w; x++) {
        var x0 = Math.max(0, x - radius);
        var x1 = Math.min(w - 1, x + radius);
        var sum = integral[(y1 + 1) * iw + x1 + 1] -
          integral[y0 * iw + x1 + 1] -
          integral[(y1 + 1) * iw + x0] +
          integral[y0 * iw + x0];
        var mean = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
        var i = y * w + x;
        var p = i * 4;
        // Very dark pixels are black even inside a large black region,
        // where the local mean would otherwise hide them.
        var v = (lum[i] < mean - offset || lum[i] < 32) ? 0 : 255;
        od[p] = v;
        od[p + 1] = v;
        od[p + 2] = v;
        od[p + 3] = d[p + 3];
      }
    }
    return out;
  }

  function filterGrayscale(img) {
    var out = makeImage(img.width, img.height);
    var d = img.data, od = out.data;
    for (var p = 0; p < d.length; p += 4) {
      var v = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
      od[p] = v;
      od[p + 1] = v;
      od[p + 2] = v;
      od[p + 3] = d[p + 3];
    }
    return out;
  }

  function backgroundRadius(w, h) {
    return clamp(Math.round(Math.min(w, h) / 8), 12, 100);
  }

  /*
   * Clean: estimate the paper background with a large box blur of the
   * luminance and divide it out, so shadows/uneven lighting flatten to
   * white while ink stays dark. A soft knee (ratio^1.25) darkens text.
   * Choice: output is near-grayscale — 85% cleaned luminance blended with
   * 15% per-channel division, so stamps/highlights keep a faint tint but
   * the page reads like clean paper.
   */
  function filterClean(img) {
    var w = img.width, h = img.height;
    var lum = luminanceArray(img);
    var bg = boxBlurChannel(lum, w, h, backgroundRadius(w, h));
    var out = makeImage(w, h);
    var d = img.data, od = out.data;
    for (var i = 0; i < w * h; i++) {
      var p = i * 4;
      var denom = Math.max(bg[i], 1);
      var ratio = clamp(lum[i] / denom, 0, 1);
      var cleaned = 255 * Math.pow(ratio, 1.25);
      for (var c = 0; c < 3; c++) {
        var scaled = clamp(d[p + c] / denom * 255, 0, 255);
        od[p + c] = cleaned * 0.85 + scaled * 0.15;
      }
      od[p + 3] = d[p + 3];
    }
    return out;
  }

  function filterHighContrast(img) {
    var w = img.width, h = img.height;
    var lum = luminanceArray(img);
    // Percentile stretch (1st..99th) so a gray scan uses the full range.
    var hist = new Uint32Array(256);
    var i;
    for (i = 0; i < lum.length; i++) {
      hist[clamp(Math.round(lum[i]), 0, 255)]++;
    }
    var total = lum.length;
    var loCount = total * 0.01, hiCount = total * 0.99;
    var acc = 0, lo = 0, hi = 255;
    for (i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= loCount) { lo = i; break; }
    }
    acc = 0;
    for (i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= hiCount) { hi = i; break; }
    }
    if (hi <= lo) { lo = 0; hi = 255; }
    var out = makeImage(w, h);
    var d = img.data, od = out.data;
    for (i = 0; i < lum.length; i++) {
      var v = clamp((lum[i] - lo) / (hi - lo), 0, 1);
      // Strong S-curve (smoothstep blend) on top of the stretch.
      var s = v * v * (3 - 2 * v);
      v = v * 0.35 + s * 0.65;
      var p = i * 4;
      var g = v * 255;
      od[p] = g;
      od[p + 1] = g;
      od[p + 2] = g;
      od[p + 3] = d[p + 3];
    }
    return out;
  }

  /*
   * Color copy: whiten the background per channel (divide by the blurred
   * background of that channel) so paper tint/shadow disappears while
   * colors survive. The denominator is softened (0.92*bg + 20.4, which
   * maps a white background to exactly 255) so strongly saturated areas
   * are not blown out to white. Saturation is then boosted slightly.
   */
  function filterColorCopy(img) {
    var w = img.width, h = img.height;
    var radius = backgroundRadius(w, h);
    var out = cloneImage(img);
    var d = img.data, od = out.data;
    for (var c = 0; c < 3; c++) {
      var bg = boxBlurChannel(extractChannel(img, c), w, h, radius);
      for (var i = 0; i < w * h; i++) {
        var p = i * 4 + c;
        var denom = bg[i] * 0.92 + 20.4;
        od[p] = clamp(d[p] / denom * 255, 0, 255);
      }
    }
    // Slight saturation boost (factor 1.15).
    for (var q = 0; q < od.length; q += 4) {
      var gray = 0.299 * od[q] + 0.587 * od[q + 1] + 0.114 * od[q + 2];
      od[q] = gray + (od[q] - gray) * 1.15;
      od[q + 1] = gray + (od[q + 1] - gray) * 1.15;
      od[q + 2] = gray + (od[q + 2] - gray) * 1.15;
    }
    return out;
  }

  /* 3x3 sharpen convolution + mild contrast. */
  function filterSharp(img) {
    var w = img.width, h = img.height;
    var out = cloneImage(img);
    var d = img.data, od = out.data;
    var a = 0.6; // neighbour weight; centre = 1 + 4a
    for (var y = 0; y < h; y++) {
      var yUp = Math.max(0, y - 1), yDn = Math.min(h - 1, y + 1);
      for (var x = 0; x < w; x++) {
        var xL = Math.max(0, x - 1), xR = Math.min(w - 1, x + 1);
        var p = (y * w + x) * 4;
        var pUp = (yUp * w + x) * 4, pDn = (yDn * w + x) * 4;
        var pL = (y * w + xL) * 4, pR = (y * w + xR) * 4;
        for (var c = 0; c < 3; c++) {
          var v = d[p + c] * (1 + 4 * a) -
            a * (d[pUp + c] + d[pDn + c] + d[pL + c] + d[pR + c]);
          od[p + c] = (v - 128) * 1.1 + 128;
        }
      }
    }
    return out;
  }

  /*
   * applyFilter(img, filter, opts)
   * filter: 'original'|'bw'|'grayscale'|'clean'|'highcontrast'|
   *         'colorcopy'|'sharp'
   * opts: {brightness, contrast, saturation (-100..100, default 0),
   *        sharpness (0..100, default 0), blackLevel (0..100, default 50)}
   * Adjustments are applied after the filter itself.
   */
  function applyFilter(img, filter, opts) {
    var o = normalizeOpts(opts);
    var base;
    switch (filter) {
      case 'original': base = cloneImage(img); break;
      case 'bw': base = filterBw(img, o.blackLevel); break;
      case 'grayscale': base = filterGrayscale(img); break;
      case 'clean': base = filterClean(img); break;
      case 'highcontrast': base = filterHighContrast(img); break;
      case 'colorcopy': base = filterColorCopy(img); break;
      case 'sharp': base = filterSharp(img); break;
      default: throw new Error('invalid_filter');
    }
    return applyAdjustmentsOwned(base, o, filter === 'bw');
  }

  /* ------------------------------------------------------------------ */
  /* Geometry                                                            */
  /* ------------------------------------------------------------------ */

  function resizeImageData(img, newW, newH) {
    newW = Math.max(1, Math.round(newW));
    newH = Math.max(1, Math.round(newH));
    if (newW === img.width && newH === img.height) return cloneImage(img);
    var w = img.width, h = img.height, d = img.data;
    var out = makeImage(newW, newH);
    var od = out.data;
    var xRatio = w / newW, yRatio = h / newH;
    for (var y = 0; y < newH; y++) {
      var sy = clamp((y + 0.5) * yRatio - 0.5, 0, h - 1);
      var y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1);
      var fy = sy - y0;
      for (var x = 0; x < newW; x++) {
        var sx = clamp((x + 0.5) * xRatio - 0.5, 0, w - 1);
        var x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1);
        var fx = sx - x0;
        var p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
        var p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
        var po = (y * newW + x) * 4;
        for (var c = 0; c < 4; c++) {
          var top = d[p00 + c] + (d[p10 + c] - d[p00 + c]) * fx;
          var bot = d[p01 + c] + (d[p11 + c] - d[p01 + c]) * fx;
          od[po + c] = top + (bot - top) * fy;
        }
      }
    }
    return out;
  }

  /* Rotate clockwise by 90, 180 or 270 degrees (0 also accepted). */
  function rotateImageData(img, deg) {
    var norm = ((Math.round(deg) % 360) + 360) % 360;
    var w = img.width, h = img.height, d = img.data;
    if (norm === 0) return cloneImage(img);
    if (norm !== 90 && norm !== 180 && norm !== 270) {
      throw new Error('invalid_rotation');
    }
    var newW = norm === 180 ? w : h;
    var newH = norm === 180 ? h : w;
    var out = makeImage(newW, newH);
    var od = out.data;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var dx, dy;
        if (norm === 90) { dx = h - 1 - y; dy = x; }
        else if (norm === 180) { dx = w - 1 - x; dy = h - 1 - y; }
        else { dx = y; dy = w - 1 - x; }
        var p = (y * w + x) * 4;
        var po = (dy * newW + dx) * 4;
        od[po] = d[p];
        od[po + 1] = d[p + 1];
        od[po + 2] = d[p + 2];
        od[po + 3] = d[p + 3];
      }
    }
    return out;
  }

  /* axis 'h' mirrors left-right, 'v' mirrors top-bottom. */
  function flipImageData(img, axis) {
    if (axis !== 'h' && axis !== 'v') throw new Error('invalid_axis');
    var w = img.width, h = img.height, d = img.data;
    var out = makeImage(w, h);
    var od = out.data;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var sx = axis === 'h' ? w - 1 - x : x;
        var sy = axis === 'v' ? h - 1 - y : y;
        var p = (sy * w + sx) * 4;
        var po = (y * w + x) * 4;
        od[po] = d[p];
        od[po + 1] = d[p + 1];
        od[po + 2] = d[p + 2];
        od[po + 3] = d[p + 3];
      }
    }
    return out;
  }

  function cropImageData(img, x, y, w, h) {
    var x0 = clamp(Math.round(x), 0, img.width);
    var y0 = clamp(Math.round(y), 0, img.height);
    var x1 = clamp(Math.round(x + w), 0, img.width);
    var y1 = clamp(Math.round(y + h), 0, img.height);
    if (x1 <= x0 || y1 <= y0) throw new Error('invalid_crop');
    var newW = x1 - x0, newH = y1 - y0;
    var out = makeImage(newW, newH);
    var d = img.data, od = out.data;
    for (var row = 0; row < newH; row++) {
      var srcStart = ((y0 + row) * img.width + x0) * 4;
      od.set(d.subarray(srcStart, srcStart + newW * 4), row * newW * 4);
    }
    return out;
  }

  /*
   * Homography mapping srcQuad -> dstQuad (each [{x,y} x4]).
   * Returns [a,b,c,d,e,f,g,h,1] with
   *   X = (a*x + b*y + c) / (g*x + h*y + 1)
   *   Y = (d*x + e*y + f) / (g*x + h*y + 1)
   * Solved as an 8x8 linear system by Gaussian elimination with
   * partial pivoting.
   */
  function homography(srcQuad, dstQuad) {
    var A = [];
    var i;
    for (i = 0; i < 4; i++) {
      var x = srcQuad[i].x, y = srcQuad[i].y;
      var X = dstQuad[i].x, Y = dstQuad[i].y;
      A.push([x, y, 1, 0, 0, 0, -x * X, -y * X, X]);
      A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y, Y]);
    }
    var n = 8;
    for (var col = 0; col < n; col++) {
      var pivot = col;
      var best = Math.abs(A[col][col]);
      for (var r = col + 1; r < n; r++) {
        var v = Math.abs(A[r][col]);
        if (v > best) { best = v; pivot = r; }
      }
      if (best < 1e-12) throw new Error('singular_homography');
      if (pivot !== col) {
        var swap = A[col]; A[col] = A[pivot]; A[pivot] = swap;
      }
      var pivVal = A[col][col];
      for (r = col + 1; r < n; r++) {
        var factor = A[r][col] / pivVal;
        if (factor === 0) continue;
        for (var c = col; c <= n; c++) {
          A[r][c] -= factor * A[col][c];
        }
      }
    }
    var sol = new Array(n);
    for (var row = n - 1; row >= 0; row--) {
      var s = A[row][n];
      for (var cc = row + 1; cc < n; cc++) s -= A[row][cc] * sol[cc];
      sol[row] = s / A[row][row];
    }
    return [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1];
  }

  /*
   * Warp the source quad [TL,TR,BR,BL] (source pixels) onto an
   * outW x outH rectangle. Inverse mapping + bilinear sampling;
   * samples outside the source are white.
   */
  function warpPerspective(img, quad, outW, outH) {
    outW = Math.max(1, Math.round(outW));
    outH = Math.max(1, Math.round(outH));
    var dstRect = [
      { x: 0, y: 0 },
      { x: outW - 1, y: 0 },
      { x: outW - 1, y: outH - 1 },
      { x: 0, y: outH - 1 }
    ];
    var H = homography(dstRect, quad); // output -> source (inverse map)
    var w = img.width, h = img.height, d = img.data;
    var out = makeImage(outW, outH);
    var od = out.data;
    for (var y = 0; y < outH; y++) {
      for (var x = 0; x < outW; x++) {
        var po = (y * outW + x) * 4;
        var denom = H[6] * x + H[7] * y + 1;
        var sx = (H[0] * x + H[1] * y + H[2]) / denom;
        var sy = (H[3] * x + H[4] * y + H[5]) / denom;
        if (sx < 0 || sx > w - 1 || sy < 0 || sy > h - 1) {
          od[po] = 255; od[po + 1] = 255; od[po + 2] = 255; od[po + 3] = 255;
          continue;
        }
        var x0 = Math.floor(sx), y0 = Math.floor(sy);
        var x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
        var fx = sx - x0, fy = sy - y0;
        var p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4;
        var p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
        for (var c = 0; c < 4; c++) {
          var top = d[p00 + c] + (d[p10 + c] - d[p00 + c]) * fx;
          var bot = d[p01 + c] + (d[p11 + c] - d[p01 + c]) * fx;
          od[po + c] = top + (bot - top) * fy;
        }
      }
    }
    return out;
  }

  function quadOutputSize(quad) {
    function dist(p, q) {
      var dx = p.x - q.x, dy = p.y - q.y;
      return Math.sqrt(dx * dx + dy * dy);
    }
    var width = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
    var height = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
    return {
      width: Math.max(50, Math.round(width)),
      height: Math.max(50, Math.round(height))
    };
  }

  /*
   * Heuristic document corner detection (not ML): downscale, grayscale,
   * blur, Otsu threshold, take the brighter class as the document
   * (documents are usually lighter than the desk), keep its largest
   * connected component, and pick the component's extreme points in the
   * diagonal directions (min x+y = TL, max x-y = TR, max x+y = BR,
   * min x-y = BL) — these are hull vertices of the component.
   * Returns {quad: [{x,y} x4 normalized 0..1, TL,TR,BR,BL], confidence}.
   * Degenerate scenes (uniform image, tiny/huge foreground) return a
   * full-frame inset quad with low confidence so the UI can fall back
   * to manual adjustment.
   */
  function detectCorners(img) {
    var fallback = {
      quad: [
        { x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 },
        { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }
      ],
      confidence: 0.1
    };
    var scale = Math.min(1, 320 / img.width, 480 / img.height);
    var small = scale < 1
      ? resizeImageData(img, Math.max(2, Math.round(img.width * scale)),
          Math.max(2, Math.round(img.height * scale)))
      : img;
    var w = small.width, h = small.height;
    if (w < 8 || h < 8) return fallback;
    var lum = boxBlurChannel(luminanceArray(small), w, h, 2);

    // Otsu threshold.
    var hist = new Float64Array(256);
    var i;
    for (i = 0; i < lum.length; i++) {
      hist[clamp(Math.round(lum[i]), 0, 255)]++;
    }
    var total = lum.length;
    var sumAll = 0;
    for (i = 0; i < 256; i++) sumAll += i * hist[i];
    var sumBg = 0, weightBg = 0, bestVar = -1, threshold = 127;
    for (i = 0; i < 256; i++) {
      weightBg += hist[i];
      if (weightBg === 0) continue;
      var weightFg = total - weightBg;
      if (weightFg === 0) break;
      sumBg += i * hist[i];
      var meanBg = sumBg / weightBg;
      var meanFg = (sumAll - sumBg) / weightFg;
      var between = weightBg * weightFg * (meanBg - meanFg) * (meanBg - meanFg);
      if (between > bestVar) { bestVar = between; threshold = i; }
    }

    // Foreground = brighter class.
    var fg = new Uint8Array(w * h);
    var fgCount = 0, fgSum = 0, bgSum = 0, bgCount = 0;
    for (i = 0; i < lum.length; i++) {
      if (lum[i] > threshold) {
        fg[i] = 1; fgCount++; fgSum += lum[i];
      } else {
        bgCount++; bgSum += lum[i];
      }
    }
    var fgFraction = fgCount / total;
    if (fgFraction < 0.02 || fgFraction > 0.98) return fallback;
    var contrast = (fgCount ? fgSum / fgCount : 0) -
      (bgCount ? bgSum / bgCount : 0);
    if (contrast < 10) return fallback;

    // Largest 4-connected component (iterative flood fill).
    var visited = new Uint8Array(w * h);
    var largest = null;
    var stack = [];
    for (var start = 0; start < total; start++) {
      if (!fg[start] || visited[start]) continue;
      var component = [];
      stack.length = 0;
      stack.push(start);
      visited[start] = 1;
      while (stack.length) {
        var idx = stack.pop();
        component.push(idx);
        var cx = idx % w, cy = (idx / w) | 0;
        if (cx > 0 && fg[idx - 1] && !visited[idx - 1]) {
          visited[idx - 1] = 1; stack.push(idx - 1);
        }
        if (cx < w - 1 && fg[idx + 1] && !visited[idx + 1]) {
          visited[idx + 1] = 1; stack.push(idx + 1);
        }
        if (cy > 0 && fg[idx - w] && !visited[idx - w]) {
          visited[idx - w] = 1; stack.push(idx - w);
        }
        if (cy < h - 1 && fg[idx + w] && !visited[idx + w]) {
          visited[idx + w] = 1; stack.push(idx + w);
        }
      }
      if (!largest || component.length > largest.length) largest = component;
    }
    if (!largest || largest.length / total < 0.02) return fallback;

    // Extreme points in the diagonal directions.
    var tl = null, tr = null, br = null, bl = null;
    var minSum = Infinity, maxSum = -Infinity;
    var minDiff = Infinity, maxDiff = -Infinity;
    for (i = 0; i < largest.length; i++) {
      var px = largest[i] % w, py = (largest[i] / w) | 0;
      var s = px + py, diff = px - py;
      if (s < minSum) { minSum = s; tl = { x: px, y: py }; }
      if (s > maxSum) { maxSum = s; br = { x: px, y: py }; }
      if (diff > maxDiff) { maxDiff = diff; tr = { x: px, y: py }; }
      if (diff < minDiff) { minDiff = diff; bl = { x: px, y: py }; }
    }
    var corners = [tl, tr, br, bl];
    // Shoelace area of the quad, for fill-ratio confidence.
    var area2 = 0;
    for (i = 0; i < 4; i++) {
      var p1 = corners[i], p2 = corners[(i + 1) % 4];
      area2 += p1.x * p2.y - p2.x * p1.y;
    }
    var quadArea = Math.abs(area2) / 2;
    var quadFraction = quadArea / total;
    if (quadFraction < 0.03 || quadFraction > 0.985) return fallback;
    var fillRatio = quadArea > 0 ? clamp(largest.length / quadArea, 0, 1) : 0;
    var confidence = clamp(
      0.25 + 0.55 * fillRatio + 0.2 * Math.min(1, contrast / 120),
      0, 0.98
    );
    var quad = corners.map(function (p) {
      return {
        x: clamp(p.x / (w - 1), 0, 1),
        y: clamp(p.y / (h - 1), 0, 1)
      };
    });
    return { quad: quad, confidence: confidence };
  }

  /* ------------------------------------------------------------------ */
  /* A4 layout                                                           */
  /* ------------------------------------------------------------------ */

  /*
   * a4Layout({count, orientation, marginMm, spacingMm, imgAspect})
   * -> {pageWmm, pageHmm, cols, rows, placements:[{x,y,w,h}]} in mm
   * from the top-left. Each placement preserves imgAspect (w/h) and is
   * centred in its grid cell.
   */
  function a4Layout(opts) {
    opts = opts || {};
    var count = Math.max(1, Math.round(opts.count || 1));
    var landscape = opts.orientation === 'landscape';
    var margin = typeof opts.marginMm === 'number' ? opts.marginMm : 10;
    var spacing = typeof opts.spacingMm === 'number' ? opts.spacingMm : 5;
    var aspect = (typeof opts.imgAspect === 'number' && opts.imgAspect > 0)
      ? opts.imgAspect : 1;
    var pageWmm = landscape ? 297 : 210;
    var pageHmm = landscape ? 210 : 297;

    var cols, rows;
    // Sensible fixed grids for the common copy counts.
    var table = landscape
      ? { 1: [1, 1], 2: [2, 1], 4: [2, 2], 6: [3, 2], 8: [4, 2] }
      : { 1: [1, 1], 2: [1, 2], 4: [2, 2], 6: [2, 3], 8: [2, 4] };
    if (table[count]) {
      cols = table[count][0];
      rows = table[count][1];
    } else {
      cols = clamp(Math.round(Math.sqrt(count * pageWmm / pageHmm)), 1, count);
      rows = Math.ceil(count / cols);
    }

    var usableW = pageWmm - 2 * margin;
    var usableH = pageHmm - 2 * margin;
    var cellW = (usableW - spacing * (cols - 1)) / cols;
    var cellH = (usableH - spacing * (rows - 1)) / rows;
    var fitW, fitH;
    if (cellW / cellH > aspect) {
      fitH = cellH;
      fitW = fitH * aspect;
    } else {
      fitW = cellW;
      fitH = fitW / aspect;
    }
    var placements = [];
    for (var i = 0; i < count; i++) {
      var col = i % cols;
      var row = Math.floor(i / cols);
      var cellX = margin + col * (cellW + spacing);
      var cellY = margin + row * (cellH + spacing);
      placements.push({
        x: cellX + (cellW - fitW) / 2,
        y: cellY + (cellH - fitH) / 2,
        w: fitW,
        h: fitH
      });
    }
    return {
      pageWmm: pageWmm,
      pageHmm: pageHmm,
      cols: cols,
      rows: rows,
      placements: placements
    };
  }

  /* ------------------------------------------------------------------ */
  /* Byte helpers                                                        */
  /* ------------------------------------------------------------------ */

  function utf8Bytes(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          code = 0x10000 + ((code - 0xD800) * 0x400) + (next - 0xDC00);
          i++;
        }
      }
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code < 0x10000) {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F));
      } else {
        bytes.push(0xF0 | (code >> 18), 0x80 | ((code >> 12) & 0x3F),
          0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
      }
    }
    return new Uint8Array(bytes);
  }

  function concatBytes(chunks) {
    var total = 0, i;
    for (i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* PDF builder                                                         */
  /* ------------------------------------------------------------------ */

  function jpegInfo(bytes) {
    // Walk JPEG markers to the Start-Of-Frame for component count/depth.
    var info = { components: 3, bits: 8 };
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return info;
    var i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xFF) break;
      var marker = bytes[i + 1];
      if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
        info.bits = bytes[i + 4];
        info.components = bytes[i + 9];
        return info;
      }
      if (marker === 0xDA) break; // start of scan: no SOF found
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD9)) {
        i += 2;
        continue;
      }
      var segLen = (bytes[i + 2] << 8) + bytes[i + 3];
      if (segLen < 2) break;
      i += 2 + segLen;
    }
    return info;
  }

  function pdfNum(n) {
    var s = (Math.round(n * 100) / 100).toString();
    return s;
  }

  /*
   * buildPdfFromJpegs(pages) -> Uint8Array (complete PDF 1.4).
   * pages: [{jpeg:Uint8Array, width, height, pageWpt, pageHpt, marginPt?}]
   * Each JPEG is embedded as a DCTDecode XObject, fitted inside the page
   * (minus marginPt, default 0) preserving aspect, centred, on white.
   */
  function buildPdfFromJpegs(pages) {
    if (!pages || !pages.length) throw new Error('no_pages');
    var objects = []; // index 0 unused; objects[n] = array of byte chunks
    objects[1] = [utf8Bytes('<< /Type /Catalog /Pages 2 0 R >>')];
    var pageObjNums = [];
    var i;
    for (i = 0; i < pages.length; i++) {
      pageObjNums.push(3 + i * 3);
    }
    var kids = pageObjNums.map(function (n) { return n + ' 0 R'; }).join(' ');
    objects[2] = [utf8Bytes(
      '<< /Type /Pages /Kids [' + kids + '] /Count ' + pages.length + ' >>'
    )];

    for (i = 0; i < pages.length; i++) {
      var page = pages[i];
      var pageNum = 3 + i * 3;
      var contentNum = pageNum + 1;
      var imageNum = pageNum + 2;
      var margin = typeof page.marginPt === 'number' ? page.marginPt : 0;
      var availW = Math.max(1, page.pageWpt - 2 * margin);
      var availH = Math.max(1, page.pageHpt - 2 * margin);
      var imgAspect = page.width / page.height;
      var drawW, drawH;
      if (availW / availH > imgAspect) {
        drawH = availH;
        drawW = drawH * imgAspect;
      } else {
        drawW = availW;
        drawH = drawW / imgAspect;
      }
      var drawX = (page.pageWpt - drawW) / 2;
      var drawY = (page.pageHpt - drawH) / 2; // PDF origin is bottom-left
      var content =
        '1 1 1 rg 0 0 ' + pdfNum(page.pageWpt) + ' ' + pdfNum(page.pageHpt) +
        ' re f\n' +
        'q ' + pdfNum(drawW) + ' 0 0 ' + pdfNum(drawH) + ' ' +
        pdfNum(drawX) + ' ' + pdfNum(drawY) + ' cm /Im0 Do Q\n';
      var contentBytes = utf8Bytes(content);

      objects[pageNum] = [utf8Bytes(
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
        pdfNum(page.pageWpt) + ' ' + pdfNum(page.pageHpt) + '] ' +
        '/Resources << /XObject << /Im0 ' + imageNum + ' 0 R >> >> ' +
        '/Contents ' + contentNum + ' 0 R >>'
      )];
      objects[contentNum] = [
        utf8Bytes('<< /Length ' + contentBytes.length + ' >>\nstream\n'),
        contentBytes,
        utf8Bytes('endstream')
      ];
      var info = jpegInfo(page.jpeg);
      var colorSpace = info.components === 1 ? '/DeviceGray'
        : info.components === 4 ? '/DeviceCMYK' : '/DeviceRGB';
      var decode = info.components === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : '';
      objects[imageNum] = [
        utf8Bytes(
          '<< /Type /XObject /Subtype /Image /Width ' + page.width +
          ' /Height ' + page.height +
          ' /ColorSpace ' + colorSpace +
          ' /BitsPerComponent ' + info.bits +
          ' /Filter /DCTDecode' + decode +
          ' /Length ' + page.jpeg.length + ' >>\nstream\n'
        ),
        page.jpeg,
        utf8Bytes('\nendstream')
      ];
    }

    var chunks = [utf8Bytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
    var offset = chunks[0].length;
    var offsets = [0];
    var objCount = 2 + pages.length * 3;
    for (i = 1; i <= objCount; i++) {
      offsets[i] = offset;
      var header = utf8Bytes(i + ' 0 obj\n');
      var footer = utf8Bytes('\nendobj\n');
      chunks.push(header);
      offset += header.length;
      for (var j = 0; j < objects[i].length; j++) {
        chunks.push(objects[i][j]);
        offset += objects[i][j].length;
      }
      chunks.push(footer);
      offset += footer.length;
    }
    var xrefOffset = offset;
    var xref = 'xref\n0 ' + (objCount + 1) + '\n';
    xref += '0000000000 65535 f \n';
    for (i = 1; i <= objCount; i++) {
      var off = String(offsets[i]);
      while (off.length < 10) off = '0' + off;
      xref += off + ' 00000 n \n';
    }
    xref += 'trailer\n<< /Size ' + (objCount + 1) + ' /Root 1 0 R >>\n' +
      'startxref\n' + xrefOffset + '\n%%EOF\n';
    chunks.push(utf8Bytes(xref));
    return concatBytes(chunks);
  }

  /* ------------------------------------------------------------------ */
  /* Page ranges                                                         */
  /* ------------------------------------------------------------------ */

  /*
   * parsePageRanges("1-3,5,8-", total) -> sorted unique 0-based indices.
   * Throws Error('invalid_range') on garbage or out-of-bounds input.
   */
  function parsePageRanges(str, total) {
    if (typeof str !== 'string' || !str.trim() ||
        typeof total !== 'number' || total < 1) {
      throw new Error('invalid_range');
    }
    var seen = {};
    var result = [];
    function addRange(start, end) { // 1-based inclusive
      if (start < 1 || end > total || start > end) {
        throw new Error('invalid_range');
      }
      for (var p = start; p <= end; p++) {
        if (!seen[p]) {
          seen[p] = true;
          result.push(p - 1);
        }
      }
    }
    var tokens = str.split(',');
    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i].trim();
      var m = token.match(/^(\d+)\s*-\s*(\d*)$/);
      if (m) {
        addRange(parseInt(m[1], 10),
          m[2] === '' ? total : parseInt(m[2], 10));
        continue;
      }
      m = token.match(/^-\s*(\d+)$/);
      if (m) {
        addRange(1, parseInt(m[1], 10));
        continue;
      }
      m = token.match(/^(\d+)$/);
      if (m) {
        addRange(parseInt(m[1], 10), parseInt(m[1], 10));
        continue;
      }
      throw new Error('invalid_range');
    }
    result.sort(function (a, b) { return a - b; });
    return result;
  }

  /* ------------------------------------------------------------------ */
  /* Library                                                             */
  /* ------------------------------------------------------------------ */

  function createLibrary() {
    return { docs: [], folders: [], seq: 1 };
  }

  function findDoc(lib, id) {
    for (var i = 0; i < lib.docs.length; i++) {
      if (lib.docs[i].id === id) return lib.docs[i];
    }
    return null;
  }

  function findFolder(lib, id) {
    for (var i = 0; i < lib.folders.length; i++) {
      if (lib.folders[i].id === id) return lib.folders[i];
    }
    return null;
  }

  function checkCategory(cat) {
    if (CATEGORIES.indexOf(cat) === -1) throw new Error('invalid_category');
  }

  /*
   * addDoc(lib, fields) -> doc. Assigns id 'doc<seq>' and timestamps
   * (Date.now() unless createdAt/updatedAt are provided). Mutates lib.
   */
  function addDoc(lib, fields) {
    fields = fields || {};
    var category = fields.category || 'documents';
    checkCategory(category);
    var now = Date.now();
    var createdAt = typeof fields.createdAt === 'number'
      ? fields.createdAt : now;
    var doc = {
      id: 'doc' + (lib.seq++),
      title: fields.title || 'Untitled',
      category: category,
      folderId: fields.folderId || null,
      favorite: !!fields.favorite,
      trashed: !!fields.trashed,
      createdAt: createdAt,
      updatedAt: typeof fields.updatedAt === 'number'
        ? fields.updatedAt : createdAt,
      kind: fields.kind || 'pdf',
      pages: typeof fields.pages === 'number' ? fields.pages : 1,
      sizeBytes: typeof fields.sizeBytes === 'number' ? fields.sizeBytes : 0,
      dataRef: fields.dataRef || null
    };
    lib.docs.push(doc);
    return doc;
  }

  function touch(doc) {
    doc.updatedAt = Date.now();
    return doc;
  }

  function renameDoc(lib, id, title) {
    var doc = findDoc(lib, id);
    if (!doc) return null;
    doc.title = title;
    return touch(doc);
  }

  function setCategory(lib, id, cat) {
    checkCategory(cat);
    var doc = findDoc(lib, id);
    if (!doc) return null;
    doc.category = cat;
    return touch(doc);
  }

  function toggleFavorite(lib, id) {
    var doc = findDoc(lib, id);
    if (!doc) return null;
    doc.favorite = !doc.favorite;
    return touch(doc);
  }

  function trashDoc(lib, id) {
    var doc = findDoc(lib, id);
    if (!doc) return null;
    doc.trashed = true;
    return touch(doc);
  }

  function restoreDoc(lib, id) {
    var doc = findDoc(lib, id);
    if (!doc) return null;
    doc.trashed = false;
    return touch(doc);
  }

  function permanentDelete(lib, id) {
    for (var i = 0; i < lib.docs.length; i++) {
      if (lib.docs[i].id === id) {
        return lib.docs.splice(i, 1)[0];
      }
    }
    return null;
  }

  function addFolder(lib, name) {
    var folder = {
      id: 'folder' + (lib.seq++),
      name: (name && String(name).trim()) || 'Folder'
    };
    lib.folders.push(folder);
    return folder;
  }

  function renameFolder(lib, id, name) {
    var folder = findFolder(lib, id);
    if (!folder) return null;
    folder.name = name;
    return folder;
  }

  /* Deleting a folder unfiles its docs (folderId -> null). */
  function deleteFolder(lib, id) {
    var removed = null;
    for (var i = 0; i < lib.folders.length; i++) {
      if (lib.folders[i].id === id) {
        removed = lib.folders.splice(i, 1)[0];
        break;
      }
    }
    if (!removed) return null;
    for (var j = 0; j < lib.docs.length; j++) {
      if (lib.docs[j].folderId === id) lib.docs[j].folderId = null;
    }
    return removed;
  }

  /*
   * searchDocs(lib, {query, category, folderId, favoriteOnly, trashed,
   * sort}) -> new array (lib order untouched).
   * folderId undefined = all folders, null = unfiled only.
   * sort: 'dateDesc' (default) | 'dateAsc' | 'nameAsc' | 'nameDesc',
   * dates by createdAt.
   */
  function searchDocs(lib, opts) {
    opts = opts || {};
    var query = (opts.query || '').toLowerCase();
    var category = opts.category || null;
    var favoriteOnly = !!opts.favoriteOnly;
    var trashed = !!opts.trashed;
    var sort = opts.sort || 'dateDesc';
    var out = lib.docs.filter(function (doc) {
      if (!!doc.trashed !== trashed) return false;
      if (category && doc.category !== category) return false;
      if (opts.folderId !== undefined && doc.folderId !== opts.folderId) {
        return false;
      }
      if (favoriteOnly && !doc.favorite) return false;
      if (query && doc.title.toLowerCase().indexOf(query) === -1) return false;
      return true;
    });
    out.sort(function (a, b) {
      if (sort === 'dateAsc') return a.createdAt - b.createdAt;
      if (sort === 'nameAsc' || sort === 'nameDesc') {
        var an = a.title.toLowerCase(), bn = b.title.toLowerCase();
        var cmp = an < bn ? -1 : an > bn ? 1 : 0;
        return sort === 'nameAsc' ? cmp : -cmp;
      }
      return b.createdAt - a.createdAt; // dateDesc
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* SHA-256 (pure JS, for PIN hashing)                                  */
  /* ------------------------------------------------------------------ */

  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Hex(str) {
    var bytes = utf8Bytes(String(str));
    var bitLen = bytes.length * 8;
    var paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
    var msg = new Uint8Array(paddedLen);
    msg.set(bytes);
    msg[bytes.length] = 0x80;
    // 64-bit big-endian bit length (high word 0 for realistic inputs).
    var lenPos = paddedLen - 4;
    msg[lenPos] = (bitLen >>> 24) & 0xFF;
    msg[lenPos + 1] = (bitLen >>> 16) & 0xFF;
    msg[lenPos + 2] = (bitLen >>> 8) & 0xFF;
    msg[lenPos + 3] = bitLen & 0xFF;
    var highBits = Math.floor(bitLen / 4294967296);
    msg[paddedLen - 8] = (highBits >>> 24) & 0xFF;
    msg[paddedLen - 7] = (highBits >>> 16) & 0xFF;
    msg[paddedLen - 6] = (highBits >>> 8) & 0xFF;
    msg[paddedLen - 5] = highBits & 0xFF;

    var H = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];
    var w = new Uint32Array(64);
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

    for (var block = 0; block < paddedLen; block += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        var o = block + t * 4;
        w[t] = (msg[o] << 24) | (msg[o + 1] << 16) |
          (msg[o + 2] << 8) | msg[o + 3];
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3];
      var e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }
    var hex = '';
    for (var i = 0; i < 8; i++) {
      var part = H[i].toString(16);
      while (part.length < 8) part = '0' + part;
      hex += part;
    }
    return hex;
  }

  /* ------------------------------------------------------------------ */
  /* White-background removal                                            */
  /* ------------------------------------------------------------------ */

  /*
   * Near-white pixels become transparent with a feathered edge.
   * "Whiteness" is min(r,g,b), so saturated colours stay opaque.
   * RGB is kept; alpha scales down between (threshold - feather) and
   * threshold, reaching 0 at/above threshold.
   */
  function removeWhiteBackground(img, threshold, feather) {
    if (typeof threshold !== 'number') threshold = 240;
    if (typeof feather !== 'number') feather = 30;
    var out = cloneImage(img);
    var d = img.data, od = out.data;
    for (var p = 0; p < d.length; p += 4) {
      var m = Math.min(d[p], d[p + 1], d[p + 2]);
      if (m >= threshold) {
        od[p + 3] = 0;
      } else if (feather > 0 && m > threshold - feather) {
        od[p + 3] = d[p + 3] * (threshold - m) / feather;
      }
      // else alpha unchanged (already copied)
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* CRC32 + ZIP (stored) + DOCX                                         */
  /* ------------------------------------------------------------------ */

  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC_TABLE[n] = c >>> 0;
      }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /*
   * zipStore(files) -> Uint8Array ZIP archive with stored (uncompressed)
   * entries. files: [{name, data:Uint8Array}].
   */
  function zipStore(files) {
    var chunks = [];
    var central = [];
    var offset = 0;
    var dosDate = 0x21; // 1980-01-01
    function u16(v) { return [v & 0xFF, (v >> 8) & 0xFF]; }
    function u32(v) {
      return [v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >>> 24) & 0xFF];
    }
    for (var i = 0; i < files.length; i++) {
      var nameBytes = utf8Bytes(files[i].name);
      var data = files[i].data instanceof Uint8Array
        ? files[i].data : new Uint8Array(files[i].data);
      var crc = crc32(data);
      var localHeader = new Uint8Array([].concat(
        u32(0x04034B50), // local file header signature
        u16(20),         // version needed
        u16(0x0800),     // flags: UTF-8 names
        u16(0),          // method: stored
        u16(0),          // mod time
        u16(dosDate),    // mod date
        u32(crc),
        u32(data.length), // compressed size
        u32(data.length), // uncompressed size
        u16(nameBytes.length),
        u16(0)           // extra length
      ));
      chunks.push(localHeader, nameBytes, data);
      central.push(new Uint8Array([].concat(
        u32(0x02014B50), // central directory signature
        u16(20),         // version made by
        u16(20),         // version needed
        u16(0x0800),
        u16(0),
        u16(0),
        u16(dosDate),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(nameBytes.length),
        u16(0),          // extra
        u16(0),          // comment
        u16(0),          // disk number
        u16(0),          // internal attributes
        u32(0),          // external attributes
        u32(offset)      // local header offset
      )), nameBytes);
      offset += localHeader.length + nameBytes.length + data.length;
    }
    var centralSize = 0;
    for (i = 0; i < central.length; i++) centralSize += central[i].length;
    var end = new Uint8Array([].concat(
      u32(0x06054B50), // end of central directory signature
      u16(0), u16(0),
      u16(files.length),
      u16(files.length),
      u32(centralSize),
      u32(offset),
      u16(0)           // comment length
    ));
    return concatBytes(chunks.concat(central, [end]));
  }

  function xmlEscape(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /*
   * buildDocx(text, title) -> Uint8Array: a real .docx (OOXML zip with
   * stored entries) that Word/LibreOffice open. Title is a bold, larger,
   * centred paragraph; body paragraphs split on \n, XML-escaped.
   */
  function buildDocx(text, title) {
    var paragraphs = '';
    if (title) {
      paragraphs +=
        '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr>' +
        '<w:r><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr>' +
        '<w:t xml:space="preserve">' + xmlEscape(title) + '</w:t></w:r></w:p>';
    }
    var lines = String(text == null ? '' : text).split(/\r\n|\r|\n/);
    for (var i = 0; i < lines.length; i++) {
      if (lines[i] === '') {
        paragraphs += '<w:p/>';
      } else {
        paragraphs +=
          '<w:p><w:r><w:rPr><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>' +
          '<w:t xml:space="preserve">' + xmlEscape(lines[i]) +
          '</w:t></w:r></w:p>';
      }
    }
    var documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/' +
      'wordprocessingml/2006/main"><w:body>' + paragraphs +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>' +
      '</w:sectPr></w:body></w:document>';
    var contentTypes =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/' +
      'content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.' +
      'openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/' +
      'vnd.openxmlformats-officedocument.wordprocessingml.document.' +
      'main+xml"/></Types>';
    var rels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/' +
      'package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/' +
      'officeDocument/2006/relationships/officeDocument" ' +
      'Target="word/document.xml"/></Relationships>';
    return zipStore([
      { name: '[Content_Types].xml', data: utf8Bytes(contentTypes) },
      { name: '_rels/.rels', data: utf8Bytes(rels) },
      { name: 'word/document.xml', data: utf8Bytes(documentXml) }
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* Backup                                                              */
  /* ------------------------------------------------------------------ */

  function exportBackup(lib, filesMap) {
    return JSON.stringify({
      app: 'ScanEverythingPro',
      version: 1,
      exportedAt: new Date().toISOString(),
      library: lib,
      files: filesMap || {}
    });
  }

  function importBackup(jsonStr) {
    var parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (e) {
      throw new Error('invalid_backup');
    }
    if (!parsed || typeof parsed !== 'object' ||
        parsed.app !== 'ScanEverythingPro' ||
        parsed.version !== 1 ||
        !parsed.library || typeof parsed.library !== 'object' ||
        !Array.isArray(parsed.library.docs) ||
        !Array.isArray(parsed.library.folders) ||
        typeof parsed.library.seq !== 'number' ||
        !parsed.files || typeof parsed.files !== 'object' ||
        Array.isArray(parsed.files)) {
      throw new Error('invalid_backup');
    }
    for (var key in parsed.files) {
      if (Object.prototype.hasOwnProperty.call(parsed.files, key) &&
          typeof parsed.files[key] !== 'string') {
        throw new Error('invalid_backup');
      }
    }
    return { library: parsed.library, files: parsed.files };
  }

  /* ------------------------------------------------------------------ */
  /* Text utilities                                                      */
  /* ------------------------------------------------------------------ */

  function ocrCleanText(text) {
    var lines = String(text == null ? '' : text)
      .replace(/\r\n|\r/g, '\n')
      .replace(/[\u00A0\t]+/g, ' ')
      .split('\n')
      .map(function (line) {
        return line.replace(/ {2,}/g, ' ').trim();
      });
    // Collapse runs of blank lines to a single blank line, and trim
    // leading/trailing blank lines.
    var out = [];
    var blankRun = 0;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i] === '') {
        blankRun++;
        if (blankRun === 1 && out.length) out.push('');
      } else {
        blankRun = 0;
        out.push(lines[i]);
      }
    }
    while (out.length && out[out.length - 1] === '') out.pop();
    return out.join('\n');
  }

  function searchInText(text, query) {
    if (!query) return { count: 0, positions: [] };
    var haystack = String(text == null ? '' : text).toLowerCase();
    var needle = String(query).toLowerCase();
    var positions = [];
    var idx = haystack.indexOf(needle);
    while (idx !== -1) {
      positions.push(idx);
      idx = haystack.indexOf(needle, idx + needle.length);
    }
    return { count: positions.length, positions: positions };
  }

  function formatBytes(n) {
    if (typeof n !== 'number' || !isFinite(n) || n <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var unit = 0;
    var value = n;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    if (unit === 0) return Math.round(value) + ' B';
    var s = value.toFixed(1);
    if (s.slice(-2) === '.0') s = s.slice(0, -2);
    return s + ' ' + units[unit];
  }

  function suggestDocName(prefix, date) {
    var d = date instanceof Date ? date : new Date();
    function pad(v) { return (v < 10 ? '0' : '') + v; }
    var stamp = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' +
      pad(d.getDate()) + ' ' + pad(d.getHours()) + '.' + pad(d.getMinutes());
    var p = (prefix == null ? 'Scan' : String(prefix)).trim();
    return p ? p + ' ' + stamp : stamp;
  }

  /* ------------------------------------------------------------------ */
  /* Exports                                                             */
  /* ------------------------------------------------------------------ */

  var api = {
    clamp: clamp,
    CATEGORIES: CATEGORIES,
    applyFilter: applyFilter,
    adjustImage: adjustImage,
    resizeImageData: resizeImageData,
    rotateImageData: rotateImageData,
    flipImageData: flipImageData,
    cropImageData: cropImageData,
    homography: homography,
    warpPerspective: warpPerspective,
    quadOutputSize: quadOutputSize,
    detectCorners: detectCorners,
    a4Layout: a4Layout,
    buildPdfFromJpegs: buildPdfFromJpegs,
    parsePageRanges: parsePageRanges,
    createLibrary: createLibrary,
    addDoc: addDoc,
    renameDoc: renameDoc,
    setCategory: setCategory,
    toggleFavorite: toggleFavorite,
    trashDoc: trashDoc,
    restoreDoc: restoreDoc,
    permanentDelete: permanentDelete,
    addFolder: addFolder,
    renameFolder: renameFolder,
    deleteFolder: deleteFolder,
    searchDocs: searchDocs,
    sha256Hex: sha256Hex,
    removeWhiteBackground: removeWhiteBackground,
    crc32: crc32,
    zipStore: zipStore,
    buildDocx: buildDocx,
    exportBackup: exportBackup,
    importBackup: importBackup,
    ocrCleanText: ocrCleanText,
    searchInText: searchInText,
    formatBytes: formatBytes,
    suggestDocName: suggestDocName
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.SELogic = api;
  }
})(typeof window !== 'undefined' ? window
  : typeof globalThis !== 'undefined' ? globalThis : this);
