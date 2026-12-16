/* Scan Everything Pro — app UI. All processing on-device.
   Native bridge (Android) for camera/pickers/OCR/translate/save/share/print;
   honest browser fallbacks (file input + download), never fake results. */
(function () {
  "use strict";
  var L = window.SELogic, N = window.SENative, DICT = window.SEI18N;
  var $app = document.getElementById("app");
  var $modal = document.getElementById("modal-root");
  var $toast = document.getElementById("toast-root");

  /* ---------- persistent state ---------- */
  var state = { lang: "ar", theme: "auto", pinHash: "", secure: false,
    library: null, signatures: [] };
  try {
    var raw = N.getState();
    if (raw) { var parsed = JSON.parse(raw); for (var k in parsed) state[k] = parsed[k]; }
  } catch (e) {}
  if (!state.library) state.library = L.createLibrary();
  if (!Array.isArray(state.signatures)) state.signatures = [];
  function persist() { try { N.setState(JSON.stringify(state)); } catch (e) {} }
  function t(key) { return (DICT[state.lang] && DICT[state.lang][key]) || DICT.en[key] || key; }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  /* ---------- IndexedDB blob store for library binaries ---------- */
  var idbPromise = null;
  function idb() {
    if (!idbPromise) idbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open("scan-everything-pro", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("files"); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return idbPromise;
  }
  function idbPut(key, base64) { return idb().then(function (db) { return new Promise(function (res, rej) {
    var tx = db.transaction("files", "readwrite"); tx.objectStore("files").put(base64, key);
    tx.oncomplete = res; tx.onerror = function () { rej(tx.error); }; }); }); }
  function idbGet(key) { return idb().then(function (db) { return new Promise(function (res, rej) {
    var r = db.transaction("files").objectStore("files").get(key);
    r.onsuccess = function () { res(r.result || null); }; r.onerror = function () { rej(r.error); }; }); }); }
  function idbDel(key) { return idb().then(function (db) { return new Promise(function (res) {
    var tx = db.transaction("files", "readwrite"); tx.objectStore("files").delete(key);
    tx.oncomplete = res; tx.onerror = res; }); }); }

  /* ---------- bytes/base64 helpers ---------- */
  function bytesToBase64(bytes) {
    var s = "", CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH)
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }
  function base64ToBytes(b64) {
    var s = atob(b64), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function dataUrlToBytes(d) { return base64ToBytes(d.split(",")[1] || ""); }
  function dataUrlMime(d) { var m = /^data:([^;]+)/.exec(d); return m ? m[1] : "image/jpeg"; }

  /* ---------- image helpers ---------- */
  function loadImage(src) { return new Promise(function (res, rej) {
    var img = new Image(); img.onload = function () { res(img); };
    img.onerror = rej; img.src = src; }); }
  function imageDataOf(img, maxDim) {
    var scale = Math.min(1, (maxDim || 2000) / Math.max(img.naturalWidth, img.naturalHeight));
    var w = Math.max(1, Math.round(img.naturalWidth * scale));
    var h = Math.max(1, Math.round(img.naturalHeight * scale));
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  }
  function imageDataToDataUrl(id, type, quality) {
    var c = document.createElement("canvas"); c.width = id.width; c.height = id.height;
    c.getContext("2d").putImageData(new ImageData(
      new Uint8ClampedArray(id.data), id.width, id.height), 0, 0);
    return c.toDataURL(type || "image/jpeg", quality == null ? 0.9 : quality);
  }
  function filteredDataUrl(srcDataUrl, filter, opts) {
    return loadImage(srcDataUrl).then(function (img) {
      var id = imageDataOf(img, 2000);
      var out = L.applyFilter({ data: id.data, width: id.width, height: id.height }, filter, opts);
      return imageDataToDataUrl(out, "image/jpeg", 0.9);
    });
  }

  /* ---------- toast / modal ---------- */
  function toast(msg) {
    $toast.innerHTML = '<div class="toast">' + esc(msg) + "</div>";
    setTimeout(function () { $toast.innerHTML = ""; }, 2600);
  }
  function modal(html) {
    $modal.innerHTML = '<div class="modal-bg"><div class="modal">' + html + "</div></div>";
    $modal.querySelector(".modal-bg").addEventListener("click", function (e) {
      if (e.target === e.currentTarget) closeModal(); });
    return $modal.querySelector(".modal");
  }
  function closeModal() { $modal.innerHTML = ""; }
  function confirmModal(msg) { return new Promise(function (res) {
    var m = modal("<h3>" + esc(msg) + '</h3><div class="btnrow">' +
      '<button class="btn danger" id="m-yes">' + t("yes") + "</button>" +
      '<button class="btn secondary" id="m-no">' + t("no") + "</button></div>");
    m.querySelector("#m-yes").onclick = function () { closeModal(); res(true); };
    m.querySelector("#m-no").onclick = function () { closeModal(); res(false); };
  }); }
  function promptModal(title, initial) { return new Promise(function (res) {
    var m = modal("<h3>" + esc(title) + '</h3><input id="m-in" value="' + esc(initial || "") + '">' +
      '<div class="btnrow"><button class="btn" id="m-ok">' + t("save") + "</button>" +
      '<button class="btn secondary" id="m-cancel">' + t("cancel") + "</button></div>");
    var inp = m.querySelector("#m-in"); inp.focus();
    m.querySelector("#m-ok").onclick = function () { var v = inp.value.trim(); closeModal(); res(v || null); };
    m.querySelector("#m-cancel").onclick = function () { closeModal(); res(null); };
  }); }
  function busy(on) { if (on) toast(t("processing")); }

  /* ---------- router ---------- */
  var stack = [];
  function go(screen, params) { stack.push({ screen: screen, params: params || {} }); render(); }
  function back() { if (stack.length > 1) { stack.pop(); render(); return true; } return false; }
  window.__seBack = back;
  function replace(screen, params) { stack[stack.length - 1] = { screen: screen, params: params || {} }; render(); }
  var ADS_FREE = { home: 1, library: 1, settings: 1 };
  function header(titleKey, showBack) {
    return '<div class="header"><div class="row">' +
      (showBack ? '<button class="iconbtn" id="h-back" aria-label="back">‹</button>' : "") +
      "<h1>" + esc(titleKey ? t(titleKey) : t("appName")) + "</h1>" +
      '<button class="iconbtn" id="h-settings" aria-label="settings">⚙</button></div>' +
      (showBack ? "" : '<div class="tag">' + esc(t("tagline")) + " · " + esc(t("freeNote")) + "</div>") +
      "</div>";
  }
  function wireHeader() {
    var b = document.getElementById("h-back"); if (b) b.onclick = back;
    var s = document.getElementById("h-settings");
    if (s) s.onclick = function () { go("settings"); };
  }
  function render() {
    var cur = stack[stack.length - 1];
    document.documentElement.lang = state.lang;
    document.documentElement.dir = state.lang === "ar" ? "rtl" : "ltr";
    var dark = state.theme === "dark" || (state.theme === "auto" &&
      window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    N.setAdsBlocked(!ADS_FREE[cur.screen]);
    (SCREENS[cur.screen] || SCREENS.home)(cur.params);
    wireHeader();
    window.scrollTo(0, 0);
  }

  /* ---------- file source helpers (native + browser fallback) ---------- */
  function browserPick(accept, multiple, capture) { return new Promise(function (res, rej) {
    var inp = document.createElement("input");
    inp.type = "file"; inp.accept = accept; inp.multiple = !!multiple;
    if (capture) inp.setAttribute("capture", capture);
    inp.onchange = function () { res(Array.prototype.slice.call(inp.files || [])); };
    inp.oncancel = function () { var e = new Error("cancelled"); e.code = "cancelled"; rej(e); };
    inp.click(); }); }
  function fileToDataUrl(f) { return new Promise(function (res, rej) {
    var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej;
    r.readAsDataURL(f); }); }
  function fileToBytes(f) { return f.arrayBuffer().then(function (b) { return new Uint8Array(b); }); }

  function capturePhoto() {
    if (N.isNative()) return N.call("capturePhoto", {}, 180000).then(function (d) { return d.dataUrl; });
    // Android Chrome: capture="environment" opens the rear camera directly.
    return browserPick("image/*", false, "environment").then(function (fs) {
      if (!fs.length) throw cancelled(); return fileToDataUrl(fs[0]); });
  }
  function pickImages(max) {
    if (N.isNative()) return N.call("pickImages", { max: max || 20 }, 180000)
      .then(function (d) { return d.images.map(function (i) { return i.dataUrl; }); });
    return browserPick("image/*", (max || 20) > 1).then(function (fs) {
      return Promise.all(fs.slice(0, max || 20).map(fileToDataUrl)); });
  }
  function pickPdf() {
    if (N.isNative()) return N.call("pickPdf", {}, 180000).then(function (d) {
      return { name: d.name, bytes: base64ToBytes(d.dataBase64) }; });
    return browserPick("application/pdf", false).then(function (fs) {
      if (!fs.length) throw cancelled();
      return fileToBytes(fs[0]).then(function (b) { return { name: fs[0].name, bytes: b }; }); });
  }
  function pickPdfs() {
    if (N.isNative()) return pickPdf().then(function (one) {
      return confirmModal(t("addPage") + " PDF?").then(function (more) {
        if (!more) return [one];
        return pickPdfs().then(function (rest) { return [one].concat(rest); });
      }); });
    return browserPick("application/pdf", true).then(function (fs) {
      return Promise.all(fs.map(function (f) {
        return fileToBytes(f).then(function (b) { return { name: f.name, bytes: b }; }); })); });
  }
  function cancelled() { var e = new Error("cancelled"); e.code = "cancelled"; return e; }
  function handleErr(e) {
    if (e && e.code === "cancelled") return;
    if (e && e.code === "unavailable") { toast(t("nativeOnly")); return; }
    toast(t("error") + (e && e.message ? ": " + e.message : ""));
  }

  /* ---------- export helpers ---------- */
  function saveBytes(name, mime, bytes) {
    if (N.isNative()) return N.call("saveFile",
      { name: name, mime: mime, dataBase64: bytesToBase64(bytes) }, 120000)
      .then(function () { toast(t("savedToDownloads")); });
    var blob = new Blob([bytes], { type: mime });
    var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast(t("saved")); return Promise.resolve();
  }
  function shareBytes(name, mime, bytes) {
    if (N.isNative()) return N.call("shareFile",
      { name: name, mime: mime, dataBase64: bytesToBase64(bytes) }, 120000);
    try {
      var file = new File([bytes], name, { type: mime });
      if (navigator.canShare && navigator.canShare({ files: [file] }))
        return navigator.share({ files: [file], title: name })
          .catch(function (e) {
            if (e && e.name === "AbortError") return; // user cancelled
            return saveBytes(name, mime, bytes);
          });
    } catch (e) { /* fall through to download */ }
    return saveBytes(name, mime, bytes);
  }
  function printBytes(name, mime, bytes) {
    if (N.isNative()) return N.call("printFile",
      { name: name, mime: mime, dataBase64: bytesToBase64(bytes) }, 120000);
    var blob = new Blob([bytes], { type: mime });
    var url = URL.createObjectURL(blob);
    var w = window.open(url, "_blank");
    if (w) { setTimeout(function () { try { w.print(); } catch (e) {} }, 800);
      return Promise.resolve(); }
    // Popup blocked (common in installed PWAs): download instead, honestly.
    toast(t("printFallback"));
    return saveBytes(name, mime, bytes);
  }
  function exportActionsHtml() {
    return '<div class="btnrow"><button class="btn" data-x="save">' + t("save") + "</button>" +
      '<button class="btn secondary" data-x="share">' + t("share") + "</button>" +
      '<button class="btn secondary" data-x="print">' + t("print") + "</button></div>" +
      '<button class="btn secondary" data-x="library">' + t("saveToLibrary") + "</button>";
  }
  function wireExport(root, getFile, category) {
    root.querySelectorAll("[data-x]").forEach(function (btn) {
      btn.onclick = function () {
        busy(true);
        Promise.resolve().then(getFile).then(function (f) {
          if (btn.dataset.x === "save") return saveBytes(f.name, f.mime, f.bytes);
          if (btn.dataset.x === "share") return shareBytes(f.name, f.mime, f.bytes);
          if (btn.dataset.x === "print") return printBytes(f.name, f.mime, f.bytes);
          if (btn.dataset.x === "library") return saveToLibrary(f, category || "documents");
        }).catch(handleErr);
      };
    });
  }
  function saveToLibrary(f, category) {
    return promptModal(t("docName"), f.name.replace(/\.[^.]+$/, "")).then(function (title) {
      if (!title) return;
      var ref = uid("file");
      return idbPut(ref, bytesToBase64(f.bytes)).then(function () {
        L.addDoc(state.library, { title: title, category: category, kind: f.kind || "pdf",
          pages: f.pages || 1, sizeBytes: f.bytes.length, dataRef: ref, mime: f.mime });
        persist(); toast(t("saved"));
      });
    });
  }

  /* ---------- PDF helpers (pdf-lib / pdf.js, bundled) ---------- */
  var PDFLib = window.PDFLib;
  function imagesToPdf(dataUrls, opts) {
    opts = opts || {};
    return PDFLib.PDFDocument.create().then(function (doc) {
      var chain = Promise.resolve();
      dataUrls.forEach(function (d) {
        chain = chain.then(function () {
          var bytes = dataUrlToBytes(d);
          var embed = dataUrlMime(d) === "image/png" ? doc.embedPng(bytes) : doc.embedJpg(bytes);
          return embed.then(function (img) {
            var pw = opts.landscape ? 841.89 : 595.28, ph = opts.landscape ? 595.28 : 841.89;
            if (!opts.a4) { pw = img.width * 72 / 150; ph = img.height * 72 / 150; }
            var page = doc.addPage([pw, ph]);
            var margin = opts.a4 ? 28 : 0;
            var scale = Math.min((pw - margin * 2) / img.width, (ph - margin * 2) / img.height);
            var w = img.width * scale, h = img.height * scale;
            page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
          });
        });
      });
      return chain.then(function () { return doc.save(); });
    });
  }
  function pdfPageCount(bytes) {
    return PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true })
      .then(function (d) { return d.getPageCount(); });
  }
  function renderPdfPages(bytes, scale, maxPages) {
    if (!window.pdfjsLib) return Promise.reject(new Error("pdf.js unavailable"));
    try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "js/vendor/pdf.worker.min.js"; } catch (e) {}
    return window.pdfjsLib.getDocument({ data: bytes.slice() }).promise.then(function (pdf) {
      var n = Math.min(pdf.numPages, maxPages || pdf.numPages), out = [], chain = Promise.resolve();
      var _loop = function (i) {
        chain = chain.then(function () { return pdf.getPage(i + 1); }).then(function (page) {
          var vp = page.getViewport({ scale: scale || 0.6 });
          var c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
          return page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise
            .then(function () { out.push(c.toDataURL("image/jpeg", 0.85)); });
        });
      };
      for (var i = 0; i < n; i++) _loop(i);
      return chain.then(function () { return { pages: out, total: pdf.numPages }; });
    });
  }

  /* ---------- session pages ---------- */
  var session = { mode: "scan", pages: [] }; // page {id,src,edited,filter,opts}
  function newPage(dataUrl, filter) {
    return { id: uid("pg"), src: dataUrl, edited: dataUrl, filter: filter || "original",
      opts: { brightness: 0, contrast: 0, saturation: 0, sharpness: 0, blackLevel: 50 } };
  }
  function addPagesFrom(source, filter) {
    var p = source === "camera"
      ? capturePhoto().then(function (d) { return [d]; })
      : pickImages(20);
    return p.then(function (urls) {
      var chain = Promise.resolve();
      urls.forEach(function (u) {
        chain = chain.then(function () {
          var pg = newPage(u, filter);
          session.pages.push(pg);
          if (filter && filter !== "original")
            return filteredDataUrl(u, filter, pg.opts).then(function (e) { pg.edited = e; });
        });
      });
      return chain;
    });
  }
  function sourceModal(filter, after) {
    var m = modal("<h3>" + t("chooseSource") + "</h3>" +
      '<button class="btn" id="s-cam">📷 ' + t("camera") + "</button>" +
      '<button class="btn secondary" id="s-gal">🖼 ' + t("gallery") + "</button>");
    m.querySelector("#s-cam").onclick = function () { closeModal();
      busy(true); addPagesFrom("camera", filter).then(after).catch(handleErr); };
    m.querySelector("#s-gal").onclick = function () { closeModal();
      busy(true); addPagesFrom("gallery", filter).then(after).catch(handleErr); };
  }

  var SCREENS = {};
  SCREENS.home = function () {
    var tiles = [
      ["scan", "📄", "scan", "scanDesc"], ["idcard", "🪪", "idCard", "idDesc"],
      ["photocopy", "🖨", "photocopy", "photocopyDesc"], ["imgpdf", "🖼", "imageToPdf", "imgPdfDesc"],
      ["pdftools", "🧰", "pdfTools", "pdfToolsDesc"], ["ocr", "🔤", "ocr", "ocrDesc"],
      ["signature", "✍", "signature", "sigDesc"], ["enhancer", "✨", "enhancer", "enhDesc"],
      ["merge", "📚", "mergePdf", "mergeDesc"], ["split", "✂", "splitPdf", "splitDesc"],
      ["translator", "🌐", "translator", "transDesc"], ["library", "🗂", "myDocuments", "docsDesc"]
    ];
    $app.innerHTML = header(null, false) + '<div class="main"><div class="grid">' +
      tiles.map(function (x) {
        return '<button class="tile" data-go="' + x[0] + '"><span class="ic">' + x[1] +
          '</span><span class="t">' + t(x[2]) + '</span><span class="d">' + t(x[3]) + "</span></button>";
      }).join("") + "</div>" + installBannerHtml() +
      '<div class="note">' + esc(t("privacyNote")) + "</div></div>";
    wireInstall();
    $app.querySelectorAll("[data-go]").forEach(function (b) {
      b.onclick = function () {
        var dest = b.dataset.go;
        if (dest === "scan" || dest === "photocopy" || dest === "imgpdf" || dest === "enhancer") {
          session = { mode: dest, pages: [] };
          go("session", { mode: dest });
        } else if (dest === "merge") go("pdftools", { tab: "merge" });
        else if (dest === "split") go("pdftools", { tab: "split" });
        else go(dest);
      };
    });
  };

  var MODE_TITLE = { scan: "scan", photocopy: "photocopy", imgpdf: "imageToPdf", enhancer: "enhancer" };
  var MODE_FILTER = { scan: "clean", photocopy: "bw", imgpdf: "original", enhancer: "sharp" };
  SCREENS.session = function (params) {
    var mode = params.mode || session.mode;
    var title = MODE_TITLE[mode] || "scan";
    var thumbs = session.pages.map(function (pg, i) {
      return '<div class="thumb"><img src="' + pg.edited + '" alt="">' +
        '<div class="small">' + t("page") + " " + (i + 1) + " · " + t(pg.filter) + "</div>" +
        '<div class="acts"><button data-act="edit" data-i="' + i + '">' + t("edit") + "</button>" +
        '<button data-act="up" data-i="' + i + '">↑</button>' +
        '<button data-act="down" data-i="' + i + '">↓</button>' +
        '<button data-act="del" data-i="' + i + '">🗑</button></div></div>';
    }).join("");
    $app.innerHTML = header(title, true) + '<div class="main">' +
      '<p class="small">' + t("multiPageHint") + "</p>" +
      (session.pages.length ? '<div class="thumbs">' + thumbs + "</div>"
        : '<div class="card center">' + t("noPages") + "</div>") +
      '<div class="btnrow"><button class="btn" id="add-cam">📷 ' + t("camera") + "</button>" +
      '<button class="btn secondary" id="add-gal">🖼 ' + t("gallery") + "</button></div>" +
      (session.pages.length ?
        '<div class="card"><label>' + t("docName") + '</label>' +
        '<input id="doc-name" value="' + esc(L.suggestDocName(
          mode === "photocopy" ? "Photocopy" : "Scan", new Date())) + '">' +
        exportActionsHtml() +
        '<button class="btn secondary" id="layout-btn">▦ ' + t("layoutTitle") + "</button>" +
        '<button class="btn secondary" id="annotate-btn">✎ ' + t("annotate") + "</button></div>" : "") +
      "</div>";
    document.getElementById("add-cam").onclick = function () {
      busy(true); addPagesFrom("camera", MODE_FILTER[mode]).then(render).catch(handleErr); };
    document.getElementById("add-gal").onclick = function () {
      busy(true); addPagesFrom("gallery", MODE_FILTER[mode]).then(render).catch(handleErr); };
    $app.querySelectorAll("[data-act]").forEach(function (b) {
      b.onclick = function () {
        var i = +b.dataset.i;
        if (b.dataset.act === "edit") go("editor", { index: i });
        else if (b.dataset.act === "del") { session.pages.splice(i, 1); render(); }
        else if (b.dataset.act === "up" && i > 0) {
          var tmp = session.pages[i - 1]; session.pages[i - 1] = session.pages[i];
          session.pages[i] = tmp; render();
        } else if (b.dataset.act === "down" && i < session.pages.length - 1) {
          var tmp2 = session.pages[i + 1]; session.pages[i + 1] = session.pages[i];
          session.pages[i] = tmp2; render();
        }
      };
    });
    if (session.pages.length) {
      wireExport($app, function () {
        var name = document.getElementById("doc-name").value.trim() || "Scan";
        return imagesToPdf(session.pages.map(function (p) { return p.edited; }), { a4: true })
          .then(function (bytes) { return { name: name + ".pdf", mime: "application/pdf",
            bytes: bytes, kind: "pdf", pages: session.pages.length }; });
      }, mode === "photocopy" ? "documents" : "documents");
      document.getElementById("layout-btn").onclick = function () {
        go("layout", { src: session.pages[0].edited }); };
      document.getElementById("annotate-btn").onclick = function () {
        go("annotate", { src: session.pages[0].edited }); };
    }
  };

  /* ---------- editor ---------- */
  var FILTERS = ["original", "bw", "grayscale", "clean", "highcontrast", "colorcopy", "sharp"];
  SCREENS.editor = function (params) {
    var pg = session.pages[params.index];
    if (!pg) { back(); return; }
    var showOriginal = false;
    $app.innerHTML = header("edit", true) + '<div class="main">' +
      '<img class="stage" id="ed-img" src="' + pg.edited + '">' +
      '<div class="btnrow"><button class="btn secondary" id="ed-before">' + t("beforeAfter") + "</button>" +
      '<button class="btn secondary" id="ed-corners">⌐ ' + t("corners") + "</button></div>" +
      '<label>' + t("filter") + '</label><div class="chips" id="ed-filters">' +
      FILTERS.map(function (f) {
        return '<button class="chip' + (pg.filter === f ? " on" : "") + '" data-f="' + f + '">' + t(f) + "</button>";
      }).join("") + "</div>" +
      ["brightness", "contrast", "saturation", "sharpness", "blackLevel"].map(function (key) {
        var min = key === "sharpness" || key === "blackLevel" ? 0 : -100;
        return '<div class="sliderrow"><label>' + t(key) + '</label>' +
          '<input type="range" min="' + min + '" max="100" value="' + pg.opts[key] + '" data-opt="' + key + '">' +
          '<span class="val">' + pg.opts[key] + "</span></div>";
      }).join("") +
      '<div class="btnrow"><button class="btn secondary" id="ed-rot">⟳ ' + t("rotate") + "</button>" +
      '<button class="btn secondary" id="ed-fliph">⇋ ' + t("flipH") + "</button>" +
      '<button class="btn secondary" id="ed-flipv">⇵ ' + t("flipV") + "</button></div>" +
      '<div class="btnrow"><button class="btn secondary" id="ed-crop">✂ ' + t("crop") + "</button>" +
      '<button class="btn secondary" id="ed-resize">⤢ ' + t("resize") + "</button>" +
      '<button class="btn secondary" id="ed-reset">' + t("reset") + "</button></div>" +
      '<button class="btn" id="ed-done">' + t("done") + "</button></div>";
    var imgEl = document.getElementById("ed-img");
    var debounce = null;
    function refresh() {
      clearTimeout(debounce);
      debounce = setTimeout(function () {
        filteredDataUrl(pg.src, pg.filter, pg.opts).then(function (d) {
          pg.edited = d; if (!showOriginal) imgEl.src = d;
        }).catch(handleErr);
      }, 180);
    }
    $app.querySelectorAll("#ed-filters .chip").forEach(function (c) {
      c.onclick = function () {
        pg.filter = c.dataset.f;
        $app.querySelectorAll("#ed-filters .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); });
        refresh();
      };
    });
    $app.querySelectorAll("[data-opt]").forEach(function (s) {
      s.oninput = function () {
        pg.opts[s.dataset.opt] = +s.value;
        s.nextElementSibling.textContent = s.value; refresh();
      };
    });
    var beforeBtn = document.getElementById("ed-before");
    beforeBtn.onpointerdown = function () { showOriginal = true; imgEl.src = pg.src; };
    beforeBtn.onpointerup = beforeBtn.onpointerleave = function () {
      showOriginal = false; imgEl.src = pg.edited; };
    document.getElementById("ed-corners").onclick = function () {
      go("corners", { index: params.index }); };
    function transform(fn) {
      loadImage(pg.src).then(function (img) {
        var id = imageDataOf(img, 2400);
        var out = fn({ data: id.data, width: id.width, height: id.height });
        pg.src = imageDataToDataUrl(out, "image/jpeg", 0.92);
        refresh();
      }).catch(handleErr);
    }
    document.getElementById("ed-rot").onclick = function () {
      transform(function (im) { return L.rotateImageData(im, 90); }); };
    document.getElementById("ed-fliph").onclick = function () {
      transform(function (im) { return L.flipImageData(im, "h"); }); };
    document.getElementById("ed-flipv").onclick = function () {
      transform(function (im) { return L.flipImageData(im, "v"); }); };
    document.getElementById("ed-crop").onclick = function () {
      go("crop", { index: params.index }); };
    document.getElementById("ed-resize").onclick = function () {
      promptModal(t("resize") + " — " + t("width") + " (px)", "1240").then(function (v) {
        var w = parseInt(v, 10); if (!w || w < 50) return;
        transform(function (im) {
          return L.resizeImageData(im, w, Math.round(im.height * w / im.width)); });
      });
    };
    document.getElementById("ed-reset").onclick = function () {
      pg.filter = "original";
      pg.opts = { brightness: 0, contrast: 0, saturation: 0, sharpness: 0, blackLevel: 50 };
      render();
    };
    document.getElementById("ed-done").onclick = function () {
      filteredDataUrl(pg.src, pg.filter, pg.opts).then(function (d) {
        pg.edited = d; back();
      }).catch(handleErr);
    };
  };

  /* ---------- corners / perspective ---------- */
  SCREENS.corners = function (params) {
    var pg = session.pages[params.index];
    if (!pg) { back(); return; }
    $app.innerHTML = header("corners", true) + '<div class="main">' +
      '<p class="small">' + t("cornersHint") + "</p>" +
      '<canvas class="stage" id="cn-canvas"></canvas>' +
      '<div class="btnrow"><button class="btn secondary" id="cn-auto">◎ ' + t("autoCorners") + "</button>" +
      '<button class="btn" id="cn-apply">' + t("applyCorners") + "</button></div></div>";
    var canvas = document.getElementById("cn-canvas");
    var quad = [{ x: .06, y: .06 }, { x: .94, y: .06 }, { x: .94, y: .94 }, { x: .06, y: .94 }];
    var img = null;
    function draw() {
      if (!img) return;
      var W = canvas.clientWidth || 360;
      canvas.width = W; canvas.height = Math.round(W * img.naturalHeight / img.naturalWidth);
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#d9a441"; ctx.lineWidth = 2.5; ctx.beginPath();
      quad.forEach(function (p, i) {
        var x = p.x * canvas.width, y = p.y * canvas.height;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath(); ctx.stroke();
      quad.forEach(function (p) {
        ctx.fillStyle = "#0e5a56"; ctx.beginPath();
        ctx.arc(p.x * canvas.width, p.y * canvas.height, 13, 0, 7); ctx.fill();
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.5; ctx.stroke();
      });
    }
    loadImage(pg.src).then(function (im) { img = im; draw(); }).catch(handleErr);
    var drag = -1;
    function pos(e) {
      var r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    }
    canvas.onpointerdown = function (e) {
      var p = pos(e), best = 1e9;
      quad.forEach(function (q, i) {
        var d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < best) { best = d; drag = i; }
      });
      canvas.setPointerCapture(e.pointerId);
    };
    canvas.onpointermove = function (e) {
      if (drag < 0) return;
      var p = pos(e);
      quad[drag] = { x: L.clamp(p.x, 0, 1), y: L.clamp(p.y, 0, 1) };
      draw();
    };
    canvas.onpointerup = function () { drag = -1; };
    document.getElementById("cn-auto").onclick = function () {
      if (!img) return;
      busy(true);
      setTimeout(function () {
        var id = imageDataOf(img, 640);
        var det = L.detectCorners({ data: id.data, width: id.width, height: id.height });
        quad = det.quad; draw();
        toast(t("autoCorners") + " · " + Math.round(det.confidence * 100) + "%");
      }, 30);
    };
    document.getElementById("cn-apply").onclick = function () {
      if (!img) return;
      busy(true);
      setTimeout(function () {
        var id = imageDataOf(img, 2000);
        var srcQuad = quad.map(function (p) {
          return { x: p.x * id.width, y: p.y * id.height }; });
        var size = L.quadOutputSize(srcQuad);
        var out = L.warpPerspective(
          { data: id.data, width: id.width, height: id.height }, srcQuad, size.width, size.height);
        pg.src = imageDataToDataUrl(out, "image/jpeg", 0.92);
        filteredDataUrl(pg.src, pg.filter, pg.opts).then(function (d) {
          pg.edited = d; back();
        }).catch(handleErr);
      }, 30);
    };
  };

  /* ---------- crop (drag rectangle) ---------- */
  SCREENS.crop = function (params) {
    var pg = session.pages[params.index];
    if (!pg) { back(); return; }
    $app.innerHTML = header("crop", true) + '<div class="main">' +
      '<canvas class="stage" id="cr-canvas"></canvas>' +
      '<button class="btn" id="cr-apply">' + t("apply") + "</button></div>";
    var canvas = document.getElementById("cr-canvas"), img = null;
    var rect = { x: .08, y: .08, w: .84, h: .84 };
    function draw() {
      if (!img) return;
      var W = canvas.clientWidth || 360;
      canvas.width = W; canvas.height = Math.round(W * img.naturalHeight / img.naturalWidth);
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = "#d9a441"; ctx.lineWidth = 2.5;
      ctx.strokeRect(rect.x * canvas.width, rect.y * canvas.height,
        rect.w * canvas.width, rect.h * canvas.height);
      ctx.fillStyle = "rgba(8,25,22,.45)";
      ctx.fillRect(0, 0, canvas.width, rect.y * canvas.height);
      ctx.fillRect(0, (rect.y + rect.h) * canvas.height, canvas.width, canvas.height);
      ctx.fillRect(0, rect.y * canvas.height, rect.x * canvas.width, rect.h * canvas.height);
      ctx.fillRect((rect.x + rect.w) * canvas.width, rect.y * canvas.height,
        canvas.width, rect.h * canvas.height);
    }
    loadImage(pg.src).then(function (im) { img = im; draw(); }).catch(handleErr);
    var start = null;
    function pos(e) { var r = canvas.getBoundingClientRect();
      return { x: L.clamp((e.clientX - r.left) / r.width, 0, 1),
               y: L.clamp((e.clientY - r.top) / r.height, 0, 1) }; }
    canvas.onpointerdown = function (e) { start = pos(e); canvas.setPointerCapture(e.pointerId); };
    canvas.onpointermove = function (e) {
      if (!start) return; var p = pos(e);
      rect = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y),
        w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      draw();
    };
    canvas.onpointerup = function () { start = null; };
    document.getElementById("cr-apply").onclick = function () {
      if (!img || rect.w < .03 || rect.h < .03) return;
      var id = imageDataOf(img, 2400);
      var out = L.cropImageData({ data: id.data, width: id.width, height: id.height },
        Math.round(rect.x * id.width), Math.round(rect.y * id.height),
        Math.round(rect.w * id.width), Math.round(rect.h * id.height));
      pg.src = imageDataToDataUrl(out, "image/jpeg", 0.92);
      filteredDataUrl(pg.src, pg.filter, pg.opts).then(function (d) {
        pg.edited = d; back(); }).catch(handleErr);
    };
  };

  /* ---------- A4 layout composer (ID cards + photocopy copies) ---------- */
  function composeA4(images, opts) {
    // images: dataUrls; opts {count, orientation, marginMm, spacingMm, repeat}
    var dpi = 200, mm = dpi / 25.4;
    var layout = L.a4Layout({ count: opts.count, orientation: opts.orientation,
      marginMm: opts.marginMm, spacingMm: opts.spacingMm, imgAspect: opts.imgAspect || 1.586 });
    var c = document.createElement("canvas");
    c.width = Math.round(layout.pageWmm * mm); c.height = Math.round(layout.pageHmm * mm);
    var ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
    var chain = Promise.resolve();
    layout.placements.forEach(function (pl, i) {
      chain = chain.then(function () {
        var src = opts.repeat ? images[0] : images[i % images.length];
        if (!src) return;
        return loadImage(src).then(function (img) {
          // fit inside placement preserving aspect (placement already aspect-fitted
          // for imgAspect; recompute for the real image to avoid distortion)
          var boxW = pl.w * mm, boxH = pl.h * mm;
          var s = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
          var w = img.naturalWidth * s, h = img.naturalHeight * s;
          ctx.drawImage(img, pl.x * mm + (boxW - w) / 2, pl.y * mm + (boxH - h) / 2, w, h);
        });
      });
    });
    return chain.then(function () { return c.toDataURL("image/jpeg", 0.92); });
  }
  function layoutControlsHtml(defaultCount) {
    return '<label>' + t("copiesPerPage") + '</label><div class="chips" id="lc-count">' +
      [1, 2, 4, 6, 8].map(function (n) {
        return '<button class="chip' + (n === defaultCount ? " on" : "") + '" data-n="' + n + '">' + n + "</button>";
      }).join("") + "</div>" +
      '<label>' + t("orientation") + '</label><div class="chips" id="lc-orient">' +
      '<button class="chip on" data-o="portrait">' + t("portrait") + "</button>" +
      '<button class="chip" data-o="landscape">' + t("landscape") + "</button></div>" +
      '<div class="sliderrow"><label>' + t("margin") + '</label>' +
      '<input type="range" id="lc-margin" min="5" max="40" value="15"><span class="val">15</span></div>' +
      '<div class="sliderrow"><label>' + t("spacing") + '</label>' +
      '<input type="range" id="lc-spacing" min="0" max="30" value="8"><span class="val">8</span></div>';
  }
  function wireLayoutControls(root, stateObj, onChange) {
    root.querySelectorAll("#lc-count .chip").forEach(function (c) {
      c.onclick = function () { stateObj.count = +c.dataset.n;
        root.querySelectorAll("#lc-count .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); }); onChange(); };
    });
    root.querySelectorAll("#lc-orient .chip").forEach(function (c) {
      c.onclick = function () { stateObj.orientation = c.dataset.o;
        root.querySelectorAll("#lc-orient .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); }); onChange(); };
    });
    ["margin", "spacing"].forEach(function (key) {
      var s = root.querySelector("#lc-" + key);
      s.oninput = function () { stateObj[key + "Mm"] = +s.value;
        s.nextElementSibling.textContent = s.value; onChange(); };
    });
  }

  SCREENS.idcard = function () {
    var sides = { front: null, back: null };
    var lay = { count: 2, orientation: "portrait", marginMm: 15, spacingMm: 8 };
    var template = "cin";
    $app.innerHTML = header("idCard", true) + '<div class="main">' +
      '<div class="note">' + t("idNote") + "</div>" +
      '<label>' + t("template") + '</label><div class="chips" id="id-tpl">' +
      [["cin", "tplCin"], ["passport", "tplPassport"], ["license", "tplLicense"], ["multi", "tplMulti"]]
        .map(function (x) { return '<button class="chip' + (x[0] === "cin" ? " on" : "") +
          '" data-tpl="' + x[0] + '">' + t(x[1]) + "</button>"; }).join("") + "</div>" +
      '<div class="twocol"><div class="card center"><b>' + t("front") + "</b>" +
      '<div id="id-front-slot" class="small">' + t("noPages") + "</div>" +
      '<button class="btn" id="id-front-btn">📷 ' + t("front") + "</button></div>" +
      '<div class="card center"><b>' + t("backSide") + "</b>" +
      '<div id="id-back-slot" class="small">' + t("noPages") + "</div>" +
      '<button class="btn" id="id-back-btn">📷 ' + t("backSide") + "</button></div></div>" +
      '<div class="card">' + layoutControlsHtml(2) +
      '<label>' + t("preview") + ' (A4)</label><img class="stage" id="id-preview" alt="">' +
      '<p class="small">' + t("a4Note") + "</p>" + exportActionsHtml() + "</div></div>";
    function slotHtml(url) { return url ? '<img class="stage" src="' + url + '">' : t("noPages"); }
    function refreshPreview() {
      var imgs = [sides.front, sides.back].filter(Boolean);
      if (!imgs.length) return;
      var repeat = template === "multi";
      var count = template === "passport" ? 1 : lay.count;
      composeA4(imgs, { count: count, orientation: lay.orientation,
        marginMm: lay.marginMm, spacingMm: lay.spacingMm, repeat: repeat,
        imgAspect: template === "passport" ? 1.42 : 1.586 })
        .then(function (d) { document.getElementById("id-preview").src = d; })
        .catch(handleErr);
    }
    function captureSide(which) {
      var m = modal("<h3>" + t("chooseSource") + "</h3>" +
        '<button class="btn" id="id-cam">📷 ' + t("camera") + "</button>" +
        '<button class="btn secondary" id="id-gal">🖼 ' + t("gallery") + "</button>");
      function take(p) { closeModal(); busy(true);
        p.then(function (d) {
          // gentle enhancement only: clean-paper colour copy keeps content intact
          return filteredDataUrl(d, "colorcopy",
            { brightness: 0, contrast: 0, saturation: 0, sharpness: 20, blackLevel: 50 });
        }).then(function (d) {
          sides[which] = d;
          document.getElementById("id-" + which + "-slot").innerHTML = slotHtml(d);
          refreshPreview();
        }).catch(handleErr); }
      m.querySelector("#id-cam").onclick = function () { take(capturePhoto()); };
      m.querySelector("#id-gal").onclick = function () {
        take(pickImages(1).then(function (a) { if (!a.length) throw cancelled(); return a[0]; })); };
    }
    document.getElementById("id-front-btn").onclick = function () { captureSide("front"); };
    document.getElementById("id-back-btn").onclick = function () { captureSide("back"); };
    $app.querySelectorAll("#id-tpl .chip").forEach(function (c) {
      c.onclick = function () { template = c.dataset.tpl;
        $app.querySelectorAll("#id-tpl .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); });
        if (template === "multi") lay.count = 4;
        if (template === "cin" || template === "license") lay.count = 2;
        refreshPreview(); };
    });
    wireLayoutControls($app, lay, refreshPreview);
    wireExport($app, function () {
      var imgs = [sides.front, sides.back].filter(Boolean);
      if (!imgs.length) throw new Error(t("noPages"));
      var preview = document.getElementById("id-preview").src;
      var name = L.suggestDocName("ID", new Date());
      return imagesToPdf([preview], { a4: true, landscape: lay.orientation === "landscape" })
        .then(function (bytes) { return { name: name + ".pdf", mime: "application/pdf",
          bytes: bytes, kind: "pdf", pages: 1 }; });
    }, "identity");
    // extra JPG/PNG export buttons
    var card = $app.querySelector(".card:last-child");
    var extra = document.createElement("div");
    extra.className = "btnrow";
    extra.innerHTML = '<button class="btn secondary" id="id-jpg">' + t("exportJpg") + "</button>" +
      '<button class="btn secondary" id="id-png">' + t("exportPng") + "</button>";
    card.appendChild(extra);
    function exportImg(type, ext) {
      var preview = document.getElementById("id-preview").src;
      if (!preview) { toast(t("noPages")); return; }
      loadImage(preview).then(function (img) {
        var c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        return saveBytes(L.suggestDocName("ID", new Date()) + ext, type,
          dataUrlToBytes(c.toDataURL(type, 0.92)));
      }).catch(handleErr);
    }
    document.getElementById("id-jpg").onclick = function () { exportImg("image/jpeg", ".jpg"); };
    document.getElementById("id-png").onclick = function () { exportImg("image/png", ".png"); };
  };

  SCREENS.layout = function (params) {
    var lay = { count: 4, orientation: "portrait", marginMm: 12, spacingMm: 6 };
    var src = params.src;
    $app.innerHTML = header("photocopy", true) + '<div class="main">' +
      '<h3>' + t("layoutTitle") + '</h3><p class="small">' + t("layoutHint") + "</p>" +
      '<div class="card">' + layoutControlsHtml(4) +
      '<label>' + t("preview") + ' (A4)</label><img class="stage" id="lay-preview" alt="">' +
      exportActionsHtml() + "</div></div>";
    function refresh() {
      if (!src) return;
      loadImage(src).then(function (img) {
        return composeA4([src], { count: lay.count, orientation: lay.orientation,
          marginMm: lay.marginMm, spacingMm: lay.spacingMm, repeat: true,
          imgAspect: img.naturalWidth / img.naturalHeight });
      }).then(function (d) { document.getElementById("lay-preview").src = d; })
        .catch(handleErr);
    }
    wireLayoutControls($app, lay, refresh);
    wireExport($app, function () {
      var preview = document.getElementById("lay-preview").src;
      return imagesToPdf([preview], { a4: true, landscape: lay.orientation === "landscape" })
        .then(function (bytes) { return { name: L.suggestDocName("Copies", new Date()) + ".pdf",
          mime: "application/pdf", bytes: bytes, kind: "pdf", pages: 1 }; });
    }, "documents");
    refresh();
  };

  /* ---------- OCR ---------- */
  var lastOcrText = "";
  function ocrDataUrl(dataUrl) {
    if (!N.isNative()) { var e = new Error(t("nativeOnly")); e.code = "unavailable"; return Promise.reject(e); }
    return N.call("ocrImage", { dataBase64: dataUrl.split(",")[1] }, 180000)
      .then(function (d) { return L.ocrCleanText(d.text || ""); });
  }
  /* Arabic OCR via Tesseract.js: language pack downloaded once from the
     internet on first use, cached by Tesseract in IndexedDB, then offline.
     Clearly labelled in UI; document image itself is processed on-device
     (only the language-pack files are downloaded, nothing is uploaded). */
  var tesseractPromise = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tesseractPromise) tesseractPromise = new Promise(function (resolve, reject) {
      var sc = document.createElement("script");
      sc.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
      sc.onload = function () { resolve(window.Tesseract); };
      sc.onerror = function () { tesseractPromise = null; reject(new Error("offline")); };
      document.head.appendChild(sc);
    });
    return tesseractPromise;
  }
  function ocrTesseractDataUrl(dataUrl, langs) {
    if (!navigator.onLine && !window.Tesseract) {
      // May still work if pack already cached; Tesseract will tell us.
    }
    toast(t("downloadingPack"));
    return loadTesseract().then(function (Tesseract) {
      return Tesseract.createWorker(langs, 1, {
        workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
        corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0",
        langPath: "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@main",
        gzip: false,
        cacheMethod: "write",
        logger: function (m) {
          if (m.status === "recognizing text")
            toast(t("processing") + " " + Math.round(m.progress * 100) + "%");
        }
      });
    }).then(function (worker) {
      return worker.recognize(dataUrl).then(function (r) {
        return worker.terminate().then(function () {
          return L.ocrCleanText(r.data.text || "");
        });
      });
    }).catch(function (e) {
      if (!navigator.onLine) throw new Error(t("offlineError"));
      throw e;
    });
  }
  SCREENS.ocr = function () {
    $app.innerHTML = header("ocr", true) + '<div class="main">' +
      '<p class="small">' + t("ocrHint") + "</p>" +
      '<div class="note">' + t(N.isNative() ? "arabicOcrNote" : "browserOcrNote") + "</div>" +
      '<label>' + t("ocrEngine") + '</label><div class="chips" id="ocr-engine">' +
      '<button class="chip on" data-engine="latin">' +
      t(N.isNative() ? "latinOffline" : "latinPack") +
      (N.isNative() ? "" : ' <span class="example-badge">' + t("needsInternet") + "</span>") +
      "</button>" +
      '<button class="chip" data-engine="arabic">' + t("arabicPack") +
      ' <span class="example-badge">' + t("needsInternet") + "</span></button></div>" +
      '<div class="btnrow"><button class="btn" id="ocr-cam">📷 ' + t("camera") + "</button>" +
      '<button class="btn secondary" id="ocr-gal">🖼 ' + t("gallery") + "</button></div>" +
      '<button class="btn secondary" id="ocr-pdf">📕 ' + t("ocrFromPdf") + "</button>" +
      '<p class="small">' + t("firstPagesNote") + "</p>" +
      '<img class="stage" id="ocr-img" alt="" style="display:none">' +
      '<label>' + t("ocrResult") + '</label><textarea id="ocr-text" dir="auto">' +
      esc(lastOcrText) + "</textarea>" +
      '<div class="searchbar"><input id="ocr-search" placeholder="' + t("searchInText") + '">' +
      '<button class="chip" id="ocr-search-btn">🔍</button></div>' +
      '<div class="btnrow"><button class="btn secondary" id="ocr-copy">' + t("copyText") + "</button>" +
      '<button class="btn secondary" id="ocr-txt">' + t("exportTxt") + "</button>" +
      '<button class="btn secondary" id="ocr-docx">' + t("exportWord") + "</button></div>" +
      '<button class="btn" id="ocr-translate">🌐 ' + t("translator") + "</button></div>";
    var ta = document.getElementById("ocr-text");
    var engine = "latin";
    $app.querySelectorAll("#ocr-engine .chip").forEach(function (c) {
      c.onclick = function () { engine = c.dataset.engine;
        $app.querySelectorAll("#ocr-engine .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); }); };
    });
    function doOcr(dataUrl) {
      if (engine === "arabic")
        return ocrTesseractDataUrl(dataUrl, ["ara", "fra", "eng"]);
      // Latin: ML Kit on-device in the Android shell; in the browser/PWA
      // there is no ML Kit, so use Tesseract eng+fra packs (downloaded
      // once, cached in IndexedDB, then offline) — never a dead button.
      if (N.isNative()) return ocrDataUrl(dataUrl);
      return ocrTesseractDataUrl(dataUrl, ["eng", "fra"]);
    }
    function runOcr(dataUrl) {
      var img = document.getElementById("ocr-img");
      img.src = dataUrl; img.style.display = "block";
      busy(true);
      doOcr(dataUrl).then(function (text) {
        lastOcrText = text; ta.value = text;
        if (!text) toast(t("error") + ": OCR");
      }).catch(handleErr);
    }
    document.getElementById("ocr-cam").onclick = function () {
      capturePhoto().then(runOcr).catch(handleErr); };
    document.getElementById("ocr-gal").onclick = function () {
      pickImages(1).then(function (a) { if (a.length) runOcr(a[0]); }).catch(handleErr); };
    document.getElementById("ocr-pdf").onclick = function () {
      pickPdf().then(function (f) {
        busy(true);
        return renderPdfPages(f.bytes, 2.0).then(function (r) {
          var texts = [], chain = Promise.resolve();
          r.pages.forEach(function (p, i) {
            chain = chain.then(function () { return doOcr(p); })
              .then(function (tx) { texts.push(tx); toast(t("page") + " " + (i + 1) + "/" + r.pages.length); });
          });
          return chain.then(function () {
            lastOcrText = texts.join("\n\n"); ta.value = lastOcrText;
          });
        });
      }).catch(handleErr);
    };
    document.getElementById("ocr-copy").onclick = function () {
      var text = ta.value;
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast(t("copied")); });
      else { ta.select(); document.execCommand("copy"); toast(t("copied")); }
    };
    document.getElementById("ocr-search-btn").onclick = function () {
      var q = document.getElementById("ocr-search").value;
      var r = L.searchInText(ta.value, q);
      toast("🔍 " + r.count);
      if (r.count) { ta.focus(); ta.setSelectionRange(r.positions[0], r.positions[0] + q.length); }
    };
    document.getElementById("ocr-txt").onclick = function () {
      saveBytes("OCR.txt", "text/plain", new TextEncoder().encode(ta.value)).catch(handleErr); };
    document.getElementById("ocr-docx").onclick = function () {
      saveBytes("OCR.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        L.buildDocx(ta.value, t("ocrResult"))).catch(handleErr); };
    document.getElementById("ocr-translate").onclick = function () {
      lastOcrText = ta.value; go("translator", { text: ta.value }); };
  };

  /* ---------- translator (ML Kit on-device, model download) ---------- */
  SCREENS.translator = function (params) {
    var langs = [["ar", "العربية"], ["fr", "Français"], ["en", "English"],
      ["es", "Español"], ["de", "Deutsch"]];
    function options(sel) { return langs.map(function (l) {
      return '<option value="' + l[0] + '"' + (l[0] === sel ? " selected" : "") + ">" + l[1] + "</option>";
    }).join(""); }
    $app.innerHTML = header("translator", true) + '<div class="main">' +
      '<div class="note">' + t("translateNote") +
      ' <span class="example-badge">' + t("needsInternet") + "</span></div>" +
      '<div class="twocol"><div><label>' + t("sourceLang") + '</label>' +
      '<select id="tr-src">' + options("fr") + "</select></div>" +
      '<div><label>' + t("targetLang") + '</label>' +
      '<select id="tr-dst">' + options("ar") + "</select></div></div>" +
      '<div class="twocol"><div><label>' + t("originalText") + '</label>' +
      '<textarea id="tr-in" dir="auto">' + esc(params.text || lastOcrText || "") + "</textarea></div>" +
      '<div><label>' + t("translatedText") + '</label>' +
      '<textarea id="tr-out" dir="auto" readonly></textarea></div></div>' +
      '<button class="btn" id="tr-go">🌐 ' + t("translate") + "</button>" +
      '<button class="btn secondary" id="tr-copy">' + t("copyText") + "</button></div>";
    function onlineTranslate(text, src, dst) {
      // Real online fallback (MyMemory, no API key). Only ever called after
      // the explicit consent modal below — text leaves the device here.
      if (!navigator.onLine) { toast(t("offlineError")); return Promise.resolve(); }
      var url = "https://api.mymemory.translated.net/get?q=" +
        encodeURIComponent(text.slice(0, 450)) + "&langpair=" + src + "|" + dst;
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        var out = j && j.responseData && j.responseData.translatedText;
        if (!out || /MYMEMORY WARNING|QUERY LENGTH|INVALID/i.test(out) ||
            String(j.responseStatus) === "429") {
          toast(t("translationFailed")); return;
        }
        document.getElementById("tr-out").value = out;
      }).catch(function () { toast(t("translationFailed")); });
    }
    document.getElementById("tr-go").onclick = function () {
      var text = document.getElementById("tr-in").value.trim();
      if (!text) return;
      var src = document.getElementById("tr-src").value;
      var dst = document.getElementById("tr-dst").value;
      function askOnline() {
        var m = modal("<h3>🌐 " + t("needsInternet") + "</h3><p>" + t("onlineWarn") + "</p>" +
          '<div class="btnrow"><button class="btn" id="tr-yes">' + t("sendOnline") + "</button>" +
          '<button class="btn secondary" id="tr-no">' + t("cancel") + "</button></div>");
        m.querySelector("#tr-yes").onclick = function () {
          closeModal(); busy(true); onlineTranslate(text, src, dst); };
        m.querySelector("#tr-no").onclick = closeModal;
      }
      if (N.isNative()) {
        // Preferred: ML Kit on-device (model downloads once, then private).
        toast(t("downloadingModel"));
        N.call("translate", { text: text, source: src, target: dst }, 300000)
          .then(function (d) { document.getElementById("tr-out").value = d.text || ""; })
          .catch(function () { askOnline(); });
      } else askOnline();
    };
    document.getElementById("tr-copy").onclick = function () {
      var v = document.getElementById("tr-out").value;
      if (navigator.clipboard) navigator.clipboard.writeText(v).then(function () { toast(t("copied")); });
    };
  };

  /* ---------- PDF tools ---------- */
  SCREENS.pdftools = function (params) {
    var tab = params.tab || "tools";
    var current = params.pdf || null; // {name, bytes, pages}
    var selected = {};
    $app.innerHTML = header("pdfTools", true) + '<div class="main">' +
      '<div class="chips" id="pdf-tabs">' +
      [["merge", "mergePdf"], ["split", "splitPdf"], ["tools", "pdfTools"]]
        .map(function (x) { return '<button class="chip' + (tab === x[0] ? " on" : "") +
          '" data-tab="' + x[0] + '">' + t(x[1]) + "</button>"; }).join("") + "</div>" +
      '<div id="pdf-body"></div></div>';
    var body = document.getElementById("pdf-body");
    $app.querySelectorAll("#pdf-tabs .chip").forEach(function (c) {
      c.onclick = function () { replace("pdftools", { tab: c.dataset.tab, pdf: current }); };
    });

    if (tab === "merge") {
      var files = [];
      body.innerHTML = '<div class="note">' + t("mergeNote") + "</div>" +
        '<button class="btn" id="mg-add">📕 ' + t("pickPdf") + "</button>" +
        '<div id="mg-list"></div>' +
        '<button class="btn" id="mg-go" disabled>' + t("merge") + "</button>" +
        '<div id="mg-export"></div>';
      function listHtml() {
        document.getElementById("mg-list").innerHTML = files.map(function (f, i) {
          return '<div class="docrow"><span>📕</span><div class="grow"><div class="title">' +
            esc(f.name) + '</div><div class="meta">' + f.pages + " " + t("pages") + " · " +
            L.formatBytes(f.bytes.length) + '</div></div>' +
            '<button data-mg-up="' + i + '">↑</button><button data-mg-del="' + i + '">🗑</button></div>';
        }).join("");
        document.getElementById("mg-go").disabled = files.length < 2;
        body.querySelectorAll("[data-mg-del]").forEach(function (b) {
          b.onclick = function () { files.splice(+b.dataset.mgDel, 1); listHtml(); }; });
        body.querySelectorAll("[data-mg-up]").forEach(function (b) {
          b.onclick = function () { var i = +b.dataset.mgUp;
            if (i > 0) { var tmp = files[i - 1]; files[i - 1] = files[i]; files[i] = tmp; listHtml(); } }; });
      }
      document.getElementById("mg-add").onclick = function () {
        pickPdfs().then(function (picked) {
          var chain = Promise.resolve();
          picked.forEach(function (f) {
            chain = chain.then(function () { return pdfPageCount(f.bytes); })
              .then(function (n) { f.pages = n; files.push(f); });
          });
          return chain.then(listHtml);
        }).catch(handleErr);
      };
      document.getElementById("mg-go").onclick = function () {
        busy(true);
        PDFLib.PDFDocument.create().then(function (out) {
          var chain = Promise.resolve();
          files.forEach(function (f) {
            chain = chain.then(function () {
              return PDFLib.PDFDocument.load(f.bytes, { ignoreEncryption: true });
            }).then(function (src) {
              return out.copyPages(src, src.getPageIndices());
            }).then(function (pages) { pages.forEach(function (p) { out.addPage(p); }); });
          });
          return chain.then(function () { return out.save(); });
        }).then(function (bytes) {
          var holder = document.getElementById("mg-export");
          holder.innerHTML = '<div class="card">' + exportActionsHtml() + "</div>";
          wireExport(holder, function () {
            return { name: L.suggestDocName("Merged", new Date()) + ".pdf",
              mime: "application/pdf", bytes: bytes, kind: "pdf",
              pages: files.reduce(function (a, f) { return a + f.pages; }, 0) };
          }, "documents");
          toast(t("done"));
        }).catch(handleErr);
      };
      return;
    }

    // split + tools share a loaded PDF with page thumbnails
    body.innerHTML =
      '<button class="btn" id="pdf-pick">📕 ' + t("pickPdf") + "</button>" +
      '<div id="pdf-info" class="small"></div><div class="thumbs" id="pdf-thumbs"></div>' +
      (tab === "split"
        ? '<label>' + t("pageRanges") + '</label><input id="sp-ranges" placeholder="1-3,5">' +
          '<button class="btn" id="sp-go">' + t("extractPages") + "</button>"
        : '<p class="small">' + t("reorderHint") + "</p>" +
          '<div class="btnrow"><button class="btn secondary" id="tl-del">' + t("deletePages") + "</button>" +
          '<button class="btn secondary" id="tl-rot">⟳ ' + t("rotatePages") + "</button></div>" +
          '<div class="btnrow"><button class="btn secondary" id="tl-nums">' + t("pageNumbers") + "</button>" +
          '<button class="btn secondary" id="tl-extract">' + t("extractPages") + "</button></div>" +
          '<label>' + t("watermarkText") + '</label><input id="tl-wm-text" placeholder="CONFIDENTIEL">' +
          '<button class="btn secondary" id="tl-wm">' + t("addWatermark") + "</button>" +
          '<label>' + t("compress") + " — " + t("quality") + '</label>' +
          '<div class="sliderrow"><label>' + t("quality") + '</label>' +
          '<input type="range" id="tl-q" min="30" max="90" value="65"><span class="val">65</span></div>' +
          '<div class="note">' + t("compressNote") + "</div>" +
          '<button class="btn secondary" id="tl-compress">' + t("compress") + "</button>" +
          '<div class="note">' + t("passwordNote") + "</div>") +
      '<div id="pdf-export"></div>';

    function showExport(bytes, pages, suffix) {
      var holder = document.getElementById("pdf-export");
      holder.innerHTML = '<div class="card"><div class="small">' +
        t("sizeBefore") + ": " + L.formatBytes(current.bytes.length) + " · " +
        t("sizeAfter") + ": " + L.formatBytes(bytes.length) + "</div>" +
        exportActionsHtml() + "</div>";
      wireExport(holder, function () {
        return { name: (current.name.replace(/\.pdf$/i, "") || "Document") + suffix + ".pdf",
          mime: "application/pdf", bytes: bytes, kind: "pdf", pages: pages };
      }, "documents");
      holder.scrollIntoView({ behavior: "smooth" });
    }
    function loadCurrent(f) {
      busy(true);
      pdfPageCount(f.bytes).then(function (n) {
        current = { name: f.name, bytes: f.bytes, pages: n };
        selected = {};
        document.getElementById("pdf-info").textContent =
          f.name + " · " + n + " " + t("pages") + " · " + L.formatBytes(f.bytes.length);
        return renderPdfPages(f.bytes, 0.45, 60);
      }).then(function (r) {
        document.getElementById("pdf-thumbs").innerHTML = r.pages.map(function (p, i) {
          return '<div class="thumb"><img src="' + p + '" alt="">' +
            '<div class="small">' + t("page") + " " + (i + 1) + "</div>" +
            '<div class="acts"><button data-sel="' + i + '">☐</button>' +
            '<button data-up="' + i + '">↑</button><button data-down="' + i + '">↓</button></div></div>';
        }).join("") + (r.total > r.pages.length
          ? '<p class="small">' + r.pages.length + "/" + r.total + " " + t("pages") + "</p>" : "");
        body.querySelectorAll("[data-sel]").forEach(function (b) {
          b.onclick = function () { var i = +b.dataset.sel;
            selected[i] = !selected[i]; b.textContent = selected[i] ? "☑" : "☐"; }; });
        body.querySelectorAll("[data-up]").forEach(function (b) {
          b.onclick = function () { reorder(+b.dataset.up, -1); }; });
        body.querySelectorAll("[data-down]").forEach(function (b) {
          b.onclick = function () { reorder(+b.dataset.down, 1); }; });
      }).catch(handleErr);
    }
    function reorder(i, dir) {
      if (!current) return;
      var j = i + dir;
      if (j < 0 || j >= current.pages) return;
      busy(true);
      PDFLib.PDFDocument.load(current.bytes, { ignoreEncryption: true }).then(function (src) {
        return PDFLib.PDFDocument.create().then(function (out) {
          var order = src.getPageIndices();
          var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
          return out.copyPages(src, order).then(function (pages) {
            pages.forEach(function (p) { out.addPage(p); });
            return out.save();
          });
        });
      }).then(function (bytes) {
        loadCurrent({ name: current.name, bytes: bytes });
        showExport(bytes, current.pages, "-reordered");
      }).catch(handleErr);
    }
    document.getElementById("pdf-pick").onclick = function () {
      pickPdf().then(loadCurrent).catch(handleErr); };
    if (current) loadCurrent(current);

    function selectedIndices() {
      return Object.keys(selected).filter(function (k) { return selected[k]; })
        .map(Number).sort(function (a, b) { return a - b; });
    }
    function extract(indices, suffix) {
      if (!current || !indices.length) { toast(t("selectedPages") + ": 0"); return; }
      busy(true);
      PDFLib.PDFDocument.load(current.bytes, { ignoreEncryption: true }).then(function (src) {
        return PDFLib.PDFDocument.create().then(function (out) {
          return out.copyPages(src, indices).then(function (pages) {
            pages.forEach(function (p) { out.addPage(p); });
            return out.save();
          });
        });
      }).then(function (bytes) { showExport(bytes, indices.length, suffix); })
        .catch(handleErr);
    }
    if (tab === "split") {
      document.getElementById("sp-go").onclick = function () {
        if (!current) { toast(t("pickPdf")); return; }
        var sel = selectedIndices();
        if (sel.length) { extract(sel, "-extract"); return; }
        try {
          var idx = L.parsePageRanges(document.getElementById("sp-ranges").value, current.pages);
          extract(idx, "-extract");
        } catch (e) { toast(t("invalidRange")); }
      };
    } else {
      document.getElementById("tl-extract").onclick = function () {
        extract(selectedIndices(), "-extract"); };
      document.getElementById("tl-del").onclick = function () {
        var sel = selectedIndices();
        if (!current || !sel.length) { toast(t("selectedPages") + ": 0"); return; }
        var keep = [];
        for (var i = 0; i < current.pages; i++) if (sel.indexOf(i) < 0) keep.push(i);
        if (!keep.length) { toast(t("error")); return; }
        extract(keep, "-edited");
      };
      document.getElementById("tl-rot").onclick = function () {
        var sel = selectedIndices();
        if (!current) return;
        busy(true);
        PDFLib.PDFDocument.load(current.bytes, { ignoreEncryption: true }).then(function (doc) {
          var targets = sel.length ? sel : doc.getPageIndices();
          targets.forEach(function (i) {
            var page = doc.getPage(i);
            page.setRotation(PDFLib.degrees((page.getRotation().angle + 90) % 360));
          });
          return doc.save();
        }).then(function (bytes) { showExport(bytes, current.pages, "-rotated"); })
          .catch(handleErr);
      };
      document.getElementById("tl-nums").onclick = function () {
        if (!current) return;
        busy(true);
        PDFLib.PDFDocument.load(current.bytes, { ignoreEncryption: true }).then(function (doc) {
          return doc.embedFont(PDFLib.StandardFonts.Helvetica).then(function (font) {
            doc.getPages().forEach(function (page, i) {
              var label = (i + 1) + " / " + doc.getPageCount();
              var w = font.widthOfTextAtSize(label, 10);
              page.drawText(label, { x: (page.getWidth() - w) / 2, y: 18,
                size: 10, font: font, color: PDFLib.rgb(0.35, 0.35, 0.35) });
            });
            return doc.save();
          });
        }).then(function (bytes) { showExport(bytes, current.pages, "-numbered"); })
          .catch(handleErr);
      };
      document.getElementById("tl-wm").onclick = function () {
        var text = document.getElementById("tl-wm-text").value.trim();
        if (!current || !text) return;
        busy(true);
        PDFLib.PDFDocument.load(current.bytes, { ignoreEncryption: true }).then(function (doc) {
          return doc.embedFont(PDFLib.StandardFonts.HelveticaBold).then(function (font) {
            doc.getPages().forEach(function (page) {
              var size = Math.min(page.getWidth(), page.getHeight()) / 7;
              var w = font.widthOfTextAtSize(text, size);
              page.drawText(text, { x: (page.getWidth() - w) / 2,
                y: page.getHeight() / 2, size: size, font: font,
                color: PDFLib.rgb(0.6, 0.6, 0.6), opacity: 0.28,
                rotate: PDFLib.degrees(35) });
            });
            return doc.save();
          });
        }).then(function (bytes) { showExport(bytes, current.pages, "-watermark"); })
          .catch(function () { toast(t("error") + " (Latin text only / نص لاتيني فقط)"); });
      };
      var q = document.getElementById("tl-q");
      q.oninput = function () { q.nextElementSibling.textContent = q.value; };
      document.getElementById("tl-compress").onclick = function () {
        if (!current) return;
        busy(true);
        renderPdfPages(current.bytes, 1.6).then(function (r) {
          var chain = Promise.resolve(), urls = [];
          r.pages.forEach(function (p) {
            chain = chain.then(function () { return loadImage(p); }).then(function (img) {
              var c = document.createElement("canvas");
              c.width = img.naturalWidth; c.height = img.naturalHeight;
              c.getContext("2d").drawImage(img, 0, 0);
              urls.push(c.toDataURL("image/jpeg", (+q.value) / 100));
            });
          });
          return chain.then(function () { return imagesToPdf(urls, { a4: true }); });
        }).then(function (bytes) { showExport(bytes, current.pages, "-compressed"); })
          .catch(handleErr);
      };
    }
  };

  /* ---------- signature ---------- */
  SCREENS.signature = function () {
    $app.innerHTML = header("signature", true) + '<div class="main">' +
      '<div class="note">' + t("sigLegal") + "</div>" +
      '<label>' + t("drawSignature") + '</label><canvas class="sigcanvas" id="sig-pad"></canvas>' +
      '<div class="btnrow"><button class="btn secondary" id="sig-clear">' + t("clear") + "</button>" +
      '<button class="btn" id="sig-save">' + t("saveSignature") + "</button></div>" +
      '<label>' + t("typeName") + '</label><input id="sig-name" placeholder="Farok">' +
      '<button class="btn secondary" id="sig-typed">' + t("saveSignature") + " (Aa)</button>" +
      '<button class="btn secondary" id="sig-import">🖼 ' + t("importSignature") + "</button>" +
      '<label><input type="checkbox" id="sig-removebg" checked style="width:auto"> ' +
      t("removeBg") + "</label>" +
      '<h3>' + t("savedSignatures") + '</h3><div id="sig-list"></div></div>';
    var pad = document.getElementById("sig-pad");
    pad.width = 700; pad.height = 380;
    var ctx = pad.getContext("2d");
    ctx.lineWidth = 4; ctx.lineCap = "round"; ctx.strokeStyle = "#16302d";
    var drawing = false, last = null, hasInk = false;
    function padPos(e) { var r = pad.getBoundingClientRect();
      return { x: (e.clientX - r.left) * pad.width / r.width,
               y: (e.clientY - r.top) * pad.height / r.height }; }
    pad.onpointerdown = function (e) { drawing = true; last = padPos(e);
      pad.setPointerCapture(e.pointerId); };
    pad.onpointermove = function (e) {
      if (!drawing) return; var p = padPos(e);
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p; hasInk = true;
    };
    pad.onpointerup = function () { drawing = false; };
    function trimAndSave(canvas, name) {
      var id = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      var out = { data: id.data, width: id.width, height: id.height };
      if (document.getElementById("sig-removebg").checked)
        out = L.removeWhiteBackground(out, 242, 40);
      var url = imageDataToDataUrl(out, "image/png");
      state.signatures.push({ id: uid("sig"), name: name || "Signature", dataUrl: url });
      persist(); toast(t("saved")); listSigs();
    }
    function listSigs() {
      document.getElementById("sig-list").innerHTML = state.signatures.map(function (s, i) {
        return '<div class="docrow"><img src="' + s.dataUrl +
          '" style="height:44px;max-width:130px;object-fit:contain;background:#fff;border-radius:6px">' +
          '<div class="grow"><div class="title">' + esc(s.name) + "</div></div>" +
          '<button data-place="' + i + '">' + t("placeOnDoc") + "</button>" +
          '<button data-delsig="' + i + '">🗑</button></div>';
      }).join("") || '<p class="small">' + t("noPages") + "</p>";
      $app.querySelectorAll("[data-delsig]").forEach(function (b) {
        b.onclick = function () { state.signatures.splice(+b.dataset.delsig, 1);
          persist(); listSigs(); }; });
      $app.querySelectorAll("[data-place]").forEach(function (b) {
        b.onclick = function () {
          var sig = state.signatures[+b.dataset.place];
          var m = modal("<h3>" + t("chooseSource") + "</h3>" +
            '<button class="btn" id="pl-cam">📷 ' + t("camera") + "</button>" +
            '<button class="btn secondary" id="pl-gal">🖼 ' + t("gallery") + "</button>");
          function take(p) { closeModal();
            p.then(function (d) { go("annotate", { src: d, signature: sig.dataUrl }); })
              .catch(handleErr); }
          m.querySelector("#pl-cam").onclick = function () { take(capturePhoto()); };
          m.querySelector("#pl-gal").onclick = function () {
            take(pickImages(1).then(function (a) {
              if (!a.length) throw cancelled(); return a[0]; })); };
        }; });
    }
    document.getElementById("sig-clear").onclick = function () {
      ctx.clearRect(0, 0, pad.width, pad.height); hasInk = false; };
    document.getElementById("sig-save").onclick = function () {
      if (!hasInk) { toast(t("drawSignature")); return; }
      trimAndSave(pad, document.getElementById("sig-name").value.trim() || "Signature");
    };
    document.getElementById("sig-typed").onclick = function () {
      var name = document.getElementById("sig-name").value.trim();
      if (!name) { toast(t("typeName")); return; }
      var c = document.createElement("canvas"); c.width = 700; c.height = 220;
      var x = c.getContext("2d");
      x.fillStyle = "#16302d"; x.textAlign = "center"; x.textBaseline = "middle";
      x.font = "italic 72px 'Segoe Script','Brush Script MT',cursive";
      x.fillText(name, 350, 110);
      trimAndSave(c, name);
    };
    document.getElementById("sig-import").onclick = function () {
      pickImages(1).then(function (a) {
        if (!a.length) return;
        return loadImage(a[0]).then(function (img) {
          var c = document.createElement("canvas");
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          c.getContext("2d").drawImage(img, 0, 0);
          trimAndSave(c, "Signature");
        });
      }).catch(handleErr);
    };
    listSigs();
  };

  /* ---------- annotate ---------- */
  SCREENS.annotate = function (params) {
    var objects = []; // {type:'text'|'box'|'arrow'|'highlight'|'image', x,y,w,h,text,color,size,src,img}
    var tool = "text", color = "#b3261e", size = 34;
    $app.innerHTML = header("annotate", true) + '<div class="main">' +
      '<p class="small">' + t("annotateNote") + " · " + t("dragHint") + "</p>" +
      '<canvas class="stage" id="an-canvas"></canvas>' +
      '<div class="chips" id="an-tools">' +
      [["text", "addText"], ["note", "addNote"], ["arrow", "arrow"], ["box", "box"],
       ["highlight", "highlight"], ["stamp", "stamp"], ["date", "addDate"], ["sign", "signature"]]
        .map(function (x) { return '<button class="chip' + (x[0] === "text" ? " on" : "") +
          '" data-tool="' + x[0] + '">' + t(x[1]) + "</button>"; }).join("") + "</div>" +
      '<div class="sliderrow"><label>' + t("textSize") + '</label>' +
      '<input type="range" id="an-size" min="14" max="90" value="34"><span class="val">34</span></div>' +
      '<label>' + t("color") + '</label><input type="color" id="an-color" value="#b3261e" style="height:44px">' +
      '<div class="btnrow"><button class="btn secondary" id="an-undo">↩ ' + t("undo") + "</button></div>" +
      '<div class="card">' + exportActionsHtml() + "</div></div>";
    var canvas = document.getElementById("an-canvas");
    var baseImg = null;
    function draw() {
      if (!baseImg) return;
      canvas.width = baseImg.naturalWidth; canvas.height = baseImg.naturalHeight;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(baseImg, 0, 0);
      objects.forEach(function (o) {
        ctx.strokeStyle = o.color; ctx.fillStyle = o.color; ctx.lineWidth = 4;
        if (o.type === "text" || o.type === "note") {
          ctx.font = "bold " + o.size + "px sans-serif";
          if (o.type === "note") {
            ctx.fillStyle = "rgba(255,235,150,.92)";
            var w = ctx.measureText(o.text).width + 24;
            ctx.fillRect(o.x, o.y - o.size, w, o.size * 1.5);
            ctx.fillStyle = "#333";
          }
          ctx.fillText(o.text, o.x + (o.type === "note" ? 12 : 0), o.y);
        } else if (o.type === "box") {
          ctx.strokeRect(o.x, o.y, o.w, o.h);
        } else if (o.type === "highlight") {
          ctx.fillStyle = "rgba(255,220,60,.45)"; ctx.fillRect(o.x, o.y, o.w, o.h);
        } else if (o.type === "arrow") {
          ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.w, o.y + o.h); ctx.stroke();
          var ang = Math.atan2(o.h, o.w);
          ctx.beginPath();
          ctx.moveTo(o.x + o.w, o.y + o.h);
          ctx.lineTo(o.x + o.w - 26 * Math.cos(ang - .45), o.y + o.h - 26 * Math.sin(ang - .45));
          ctx.moveTo(o.x + o.w, o.y + o.h);
          ctx.lineTo(o.x + o.w - 26 * Math.cos(ang + .45), o.y + o.h - 26 * Math.sin(ang + .45));
          ctx.stroke();
        } else if (o.type === "image" && o.img) {
          ctx.drawImage(o.img, o.x, o.y, o.w, o.h);
        }
      });
    }
    loadImage(params.src).then(function (img) {
      baseImg = img; draw();
      if (params.signature) {
        loadImage(params.signature).then(function (sig) {
          objects.push({ type: "image", img: sig, src: params.signature,
            x: canvas.width * .55, y: canvas.height * .78,
            w: canvas.width * .36, h: canvas.width * .36 * sig.naturalHeight / sig.naturalWidth,
            color: color, size: size });
          draw();
        });
      }
    }).catch(handleErr);
    $app.querySelectorAll("#an-tools .chip").forEach(function (c) {
      c.onclick = function () { tool = c.dataset.tool;
        $app.querySelectorAll("#an-tools .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); }); };
    });
    var sizeEl = document.getElementById("an-size");
    sizeEl.oninput = function () { size = +sizeEl.value;
      sizeEl.nextElementSibling.textContent = sizeEl.value; };
    document.getElementById("an-color").oninput = function (e) { color = e.target.value; };
    document.getElementById("an-undo").onclick = function () { objects.pop(); draw(); };
    var dragObj = null, dragOff = null, drawStart = null;
    function pos(e) { var r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) * canvas.width / r.width,
               y: (e.clientY - r.top) * canvas.height / r.height }; }
    function hit(p) {
      for (var i = objects.length - 1; i >= 0; i--) {
        var o = objects[i];
        var w = o.w || 220, h = o.h || o.size * 1.6;
        if (p.x >= o.x - 10 && p.x <= o.x + w + 10 && p.y >= o.y - h && p.y <= o.y + h) return o;
      }
      return null;
    }
    canvas.onpointerdown = function (e) {
      var p = pos(e); canvas.setPointerCapture(e.pointerId);
      var existing = hit(p);
      if (existing && tool !== "box" && tool !== "highlight" && tool !== "arrow") {
        dragObj = existing; dragOff = { x: p.x - existing.x, y: p.y - existing.y }; return;
      }
      if (tool === "text" || tool === "note") {
        promptModal(t("enterText"), "").then(function (v) {
          if (v) { objects.push({ type: tool, text: v, x: p.x, y: p.y, color: color, size: size }); draw(); }
        });
      } else if (tool === "date") {
        objects.push({ type: "text", text: new Date().toLocaleDateString("fr-FR"),
          x: p.x, y: p.y, color: color, size: size }); draw();
      } else if (tool === "stamp" || tool === "sign") {
        var srcP = tool === "sign" && state.signatures.length
          ? Promise.resolve(state.signatures[state.signatures.length - 1].dataUrl)
          : pickImages(1).then(function (a) { if (!a.length) throw cancelled(); return a[0]; });
        srcP.then(function (src) { return loadImage(src).then(function (img) {
          var w = canvas.width * .34;
          objects.push({ type: "image", img: img, src: src, x: p.x - w / 2, y: p.y - 40,
            w: w, h: w * img.naturalHeight / img.naturalWidth, color: color, size: size });
          draw(); }); }).catch(handleErr);
      } else { drawStart = p; }
    };
    canvas.onpointermove = function (e) {
      var p = pos(e);
      if (dragObj) { dragObj.x = p.x - dragOff.x; dragObj.y = p.y - dragOff.y; draw(); }
    };
    canvas.onpointerup = function (e) {
      if (drawStart) {
        var p = pos(e);
        objects.push({ type: tool, x: Math.min(drawStart.x, p.x), y: Math.min(drawStart.y, p.y),
          w: Math.abs(p.x - drawStart.x) || 160, h: Math.abs(p.y - drawStart.y) || 60,
          color: color, size: size });
        if (tool === "arrow") { var o = objects[objects.length - 1];
          o.x = drawStart.x; o.y = drawStart.y; o.w = p.x - drawStart.x; o.h = p.y - drawStart.y; }
        drawStart = null; draw();
      }
      dragObj = null;
    };
    wireExport($app, function () {
      draw();
      var url = canvas.toDataURL("image/jpeg", 0.92);
      return imagesToPdf([url], { a4: true }).then(function (bytes) {
        return { name: L.suggestDocName("Document", new Date()) + ".pdf",
          mime: "application/pdf", bytes: bytes, kind: "pdf", pages: 1 };
      });
    }, "documents");
  };

  /* ---------- library ---------- */
  SCREENS.library = function () {
    var view = { query: "", category: null, folderId: undefined, favoriteOnly: false,
      trashed: false, sort: "dateDesc" };
    $app.innerHTML = header("myDocuments", true) + '<div class="main">' +
      '<div class="searchbar"><input id="lib-q" placeholder="🔍 ' + t("search") + '">' +
      '<select id="lib-sort" style="width:auto"><option value="dateDesc">' + t("sortDate") + " ↓</option>" +
      '<option value="dateAsc">' + t("sortDate") + ' ↑</option>' +
      '<option value="nameAsc">' + t("sortName") + " A→Z</option>" +
      '<option value="nameDesc">' + t("sortName") + " Z→A</option></select></div>" +
      '<div class="chips" id="lib-views">' +
      '<button class="chip on" data-view="all">' + t("all") + "</button>" +
      '<button class="chip" data-view="fav">★ ' + t("favorites") + "</button>" +
      '<button class="chip" data-view="trash">🗑 ' + t("trash") + "</button></div>" +
      '<div class="chips" id="lib-cats"><button class="chip on" data-cat="">' + t("all") + "</button>" +
      L.CATEGORIES.map(function (c) {
        return '<button class="chip" data-cat="' + c + '">' + t("cat_" + c) + "</button>";
      }).join("") + "</div>" +
      '<div class="chips" id="lib-folders"></div>' +
      '<div id="lib-list"></div>' +
      '<div class="card"><h3>' + t("backup") + "</h3>" +
      '<button class="btn secondary" id="lib-export">⬇ ' + t("exportBackup") + "</button>" +
      '<button class="btn secondary" id="lib-import">⬆ ' + t("importBackup") + "</button></div></div>";

    function folderChips() {
      var el = document.getElementById("lib-folders");
      el.innerHTML = '<button class="chip' + (view.folderId === undefined ? " on" : "") +
        '" data-folder="">' + t("folders") + ": " + t("all") + "</button>" +
        state.library.folders.map(function (f) {
          return '<button class="chip' + (view.folderId === f.id ? " on" : "") +
            '" data-folder="' + f.id + '">📁 ' + esc(f.name) + "</button>";
        }).join("") +
        '<button class="chip" id="lib-newfolder">＋ ' + t("newFolder") + "</button>";
      el.querySelectorAll("[data-folder]").forEach(function (c) {
        c.onclick = function () {
          view.folderId = c.dataset.folder || undefined; folderChips(); list(); }; });
      document.getElementById("lib-newfolder").onclick = function () {
        promptModal(t("folderName"), "").then(function (name) {
          if (name) { L.addFolder(state.library, name); persist(); folderChips(); } }); };
    }
    function list() {
      var docs = L.searchDocs(state.library, view);
      var el = document.getElementById("lib-list");
      el.innerHTML = docs.length ? docs.map(function (d) {
        var icon = d.kind === "pdf" ? "📕" : d.kind === "image" ? "🖼" : "📄";
        return '<div class="docrow"><span style="font-size:1.4rem">' + icon + "</span>" +
          '<div class="grow"><div class="title">' + esc(d.title) + "</div>" +
          '<div class="meta">' + t("cat_" + d.category) + " · " + (d.pages || 1) + " " +
          t("pages") + " · " + L.formatBytes(d.sizeBytes || 0) + " · " +
          new Date(d.updatedAt).toLocaleDateString() + "</div></div>" +
          (view.trashed
            ? '<button data-restore="' + d.id + '">' + t("restore") + "</button>" +
              '<button data-purge="' + d.id + '">🗑</button>'
            : '<button data-fav="' + d.id + '">' + (d.favorite ? "★" : "☆") + "</button>" +
              '<button data-open="' + d.id + '">' + t("open") + "</button>" +
              '<button data-menu="' + d.id + '">⋮</button>') + "</div>";
      }).join("") : '<div class="card center">' + t("emptyLibrary") + "</div>";
      el.querySelectorAll("[data-fav]").forEach(function (b) {
        b.onclick = function () { L.toggleFavorite(state.library, b.dataset.fav);
          persist(); list(); }; });
      el.querySelectorAll("[data-restore]").forEach(function (b) {
        b.onclick = function () { L.restoreDoc(state.library, b.dataset.restore);
          persist(); list(); }; });
      el.querySelectorAll("[data-purge]").forEach(function (b) {
        b.onclick = function () {
          confirmModal(t("confirmDelete")).then(function (yes) {
            if (!yes) return;
            var removed = L.permanentDelete(state.library, b.dataset.purge);
            if (removed && removed.dataRef) idbDel(removed.dataRef);
            persist(); list();
          }); }; });
      el.querySelectorAll("[data-open]").forEach(function (b) {
        b.onclick = function () { openDoc(b.dataset.open); }; });
      el.querySelectorAll("[data-menu]").forEach(function (b) {
        b.onclick = function () { docMenu(b.dataset.menu); }; });
    }
    function docBytes(d) {
      return idbGet(d.dataRef).then(function (b64) {
        if (!b64) throw new Error(t("error"));
        return base64ToBytes(b64);
      });
    }
    function findDoc(id) {
      return state.library.docs.filter(function (d) { return d.id === id; })[0];
    }
    function openDoc(id) {
      var d = findDoc(id); if (!d) return;
      docBytes(d).then(function (bytes) {
        if (d.kind === "pdf" || d.mime === "application/pdf")
          go("pdftools", { tab: "tools", pdf: { name: d.title + ".pdf", bytes: bytes } });
        else {
          session = { mode: "scan", pages: [newPage(
            "data:" + (d.mime || "image/jpeg") + ";base64," + bytesToBase64(bytes))] };
          go("session", { mode: "scan" });
        }
      }).catch(handleErr);
    }
    function docMenu(id) {
      var d = findDoc(id); if (!d) return;
      var m = modal("<h3>" + esc(d.title) + "</h3>" +
        '<button class="btn secondary" id="dm-share">' + t("share") + "</button>" +
        '<button class="btn secondary" id="dm-print">' + t("print") + "</button>" +
        '<button class="btn secondary" id="dm-rename">' + t("rename") + "</button>" +
        '<label>' + t("category") + '</label><select id="dm-cat">' +
        L.CATEGORIES.map(function (c) {
          return '<option value="' + c + '"' + (d.category === c ? " selected" : "") + ">" +
            t("cat_" + c) + "</option>"; }).join("") + "</select>" +
        '<label>' + t("folders") + '</label><select id="dm-folder">' +
        '<option value="">—</option>' + state.library.folders.map(function (f) {
          return '<option value="' + f.id + '"' + (d.folderId === f.id ? " selected" : "") +
            ">" + esc(f.name) + "</option>"; }).join("") + "</select>" +
        '<button class="btn danger" id="dm-trash">🗑 ' + t("trash") + "</button>");
      function ext() { return d.mime === "application/pdf" ? ".pdf" : ".jpg"; }
      m.querySelector("#dm-share").onclick = function () { closeModal();
        docBytes(d).then(function (b) {
          return shareBytes(d.title + ext(), d.mime || "application/pdf", b); }).catch(handleErr); };
      m.querySelector("#dm-print").onclick = function () { closeModal();
        docBytes(d).then(function (b) {
          return printBytes(d.title + ext(), d.mime || "application/pdf", b); }).catch(handleErr); };
      m.querySelector("#dm-rename").onclick = function () { closeModal();
        promptModal(t("rename"), d.title).then(function (v) {
          if (v) { L.renameDoc(state.library, id, v); persist(); list(); } }); };
      m.querySelector("#dm-cat").onchange = function (e) {
        L.setCategory(state.library, id, e.target.value); persist(); list(); };
      m.querySelector("#dm-folder").onchange = function (e) {
        d.folderId = e.target.value || null; d.updatedAt = Date.now(); persist(); list(); };
      m.querySelector("#dm-trash").onclick = function () { closeModal();
        L.trashDoc(state.library, id); persist(); list(); toast(t("trash")); };
    }
    document.getElementById("lib-q").oninput = function (e) { view.query = e.target.value; list(); };
    document.getElementById("lib-sort").onchange = function (e) { view.sort = e.target.value; list(); };
    $app.querySelectorAll("#lib-views .chip").forEach(function (c) {
      c.onclick = function () {
        $app.querySelectorAll("#lib-views .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); });
        view.favoriteOnly = c.dataset.view === "fav";
        view.trashed = c.dataset.view === "trash";
        list();
      };
    });
    $app.querySelectorAll("#lib-cats .chip").forEach(function (c) {
      c.onclick = function () {
        $app.querySelectorAll("#lib-cats .chip").forEach(function (x) {
          x.classList.toggle("on", x === c); });
        view.category = c.dataset.cat || null; list();
      };
    });
    document.getElementById("lib-export").onclick = function () {
      busy(true);
      var files = {}, chain = Promise.resolve();
      state.library.docs.forEach(function (d) {
        if (!d.dataRef) return;
        chain = chain.then(function () { return idbGet(d.dataRef); })
          .then(function (b64) { if (b64) files[d.dataRef] = b64; });
      });
      chain.then(function () {
        var json = L.exportBackup(state.library, files);
        return saveBytes("ScanEverythingPro-backup.json", "application/json",
          new TextEncoder().encode(json));
      }).catch(handleErr);
    };
    document.getElementById("lib-import").onclick = function () {
      var p = N.isNative()
        ? N.call("pickFile", { mime: "application/json" }, 180000).then(function (d) {
            return new TextDecoder().decode(base64ToBytes(d.dataBase64)); })
        : browserPick("application/json", false).then(function (fs) {
            if (!fs.length) throw cancelled(); return fs[0].text(); });
      p.then(function (text) {
        var imported;
        try { imported = L.importBackup(text); }
        catch (e) { toast(t("invalidBackup")); return; }
        var chain = Promise.resolve();
        Object.keys(imported.files || {}).forEach(function (ref) {
          chain = chain.then(function () { return idbPut(ref, imported.files[ref]); });
        });
        return chain.then(function () {
          state.library = imported.library; persist(); folderChips(); list();
          toast(t("saved"));
        });
      }).catch(handleErr);
    };
    folderChips(); list();
  };

  /* ---------- settings ---------- */
  SCREENS.settings = function () {
    $app.innerHTML = header("settings", true) + '<div class="main">' +
      '<div class="card"><label>' + t("language") + '</label><div class="chips" id="st-lang">' +
      [["ar", "العربية"], ["fr", "Français"], ["en", "English"]].map(function (x) {
        return '<button class="chip' + (state.lang === x[0] ? " on" : "") +
          '" data-lang="' + x[0] + '">' + x[1] + "</button>"; }).join("") + "</div>" +
      '<label>' + t("theme") + '</label><div class="chips" id="st-theme">' +
      [["auto", "auto"], ["light", "light"], ["dark", "dark"]].map(function (x) {
        return '<button class="chip' + (state.theme === x[0] ? " on" : "") +
          '" data-theme="' + x[0] + '">' + t(x[1]) + "</button>"; }).join("") + "</div></div>" +
      '<div class="card"><h3>' + t("privacy") + "</h3>" +
      '<button class="btn secondary" id="st-pin">🔒 ' + t("pinLock") +
      (state.pinHash ? " ✓" : "") + "</button>" +
      (state.pinHash ? '<button class="btn secondary" id="st-pin-off">' + t("delete") + " PIN</button>" : "") +
      '<label><input type="checkbox" id="st-secure" style="width:auto"' +
      (state.secure ? " checked" : "") + "> " + t("securePreview") + "</label>" +
      '<p class="small">' + t("privacyNote") + "</p>" +
      '<p class="small">' + t("adsNote") + "</p></div>" +
      installBannerHtml() +
      '<div class="card"><h3>' + t("about") + "</h3>" +
      '<p class="small">' + t("appName") + " · " + t("version") + " 1.0.0<br>" +
      t("madeBy") + "</p></div></div>";
    wireInstall();
    $app.querySelectorAll("[data-lang]").forEach(function (c) {
      c.onclick = function () { state.lang = c.dataset.lang; persist(); render(); }; });
    $app.querySelectorAll("[data-theme]").forEach(function (c) {
      c.onclick = function () { state.theme = c.dataset.theme; persist(); render(); }; });
    document.getElementById("st-secure").onchange = function (e) {
      state.secure = e.target.checked; persist(); N.setSecure(state.secure); };
    document.getElementById("st-pin").onclick = function () {
      promptModal(t("setPin") + " (4-8)", "").then(function (v) {
        if (!v) return;
        if (!/^\d{4,8}$/.test(v)) { toast(t("error")); return; }
        state.pinHash = L.sha256Hex("se-pin:" + v); persist(); toast(t("saved")); render();
      }); };
    var off = document.getElementById("st-pin-off");
    if (off) off.onclick = function () { state.pinHash = ""; persist(); render(); };
  };

  /* ---------- PWA: install prompt + service worker (browser only) ---------- */
  var deferredInstall = null;
  function isStandalone() {
    return (window.matchMedia &&
      matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
  }
  function installBannerHtml() {
    if (N.isNative() || isStandalone()) return "";
    return '<div class="card install-card"><h3>📲 ' + t("installApp") + "</h3>" +
      '<p class="small">' + t("installHint") + "</p>" +
      (deferredInstall
        ? '<button class="btn" id="install-btn">📲 ' + t("installApp") + "</button>"
        : '<p class="small">' + t("installSteps") + "</p>") + "</div>";
  }
  function wireInstall() {
    var b = document.getElementById("install-btn");
    if (!b) return;
    b.onclick = function () {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      deferredInstall.userChoice.then(function () {
        deferredInstall = null; render();
      }).catch(function () { deferredInstall = null; });
    };
  }
  if (!N.isNative()) {
    window.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault(); deferredInstall = e;
      if (stack.length && stack[stack.length - 1].screen === "home") render();
    });
    window.addEventListener("appinstalled", function () {
      deferredInstall = null; toast(t("installDone"));
      if (stack.length && stack[stack.length - 1].screen === "home") render();
    });
    if ("serviceWorker" in navigator && window.isSecureContext) {
      window.addEventListener("load", function () {
        navigator.serviceWorker.register("sw.js").catch(function () {});
      });
    }
  }

  /* ---------- PIN lock + init ---------- */
  function pinScreen() {
    var entered = "";
    $app.innerHTML = '<div class="main center" style="padding-top:60px">' +
      "<h2>🔒 " + t("appName") + '</h2><p>' + t("enterPin") + "</p>" +
      '<div class="pindots" id="pin-dots"></div><div class="pinpad">' +
      [1, 2, 3, 4, 5, 6, 7, 8, 9, "", 0, "⌫"].map(function (n) {
        return "<button data-pin=\"" + n + "\">" + n + "</button>"; }).join("") + "</div></div>";
    $app.querySelectorAll("[data-pin]").forEach(function (b) {
      b.onclick = function () {
        var v = b.dataset.pin;
        if (v === "⌫") entered = entered.slice(0, -1);
        else if (v !== "" && entered.length < 8) entered += v;
        document.getElementById("pin-dots").textContent = "●".repeat(entered.length);
        if (entered.length >= 4 && L.sha256Hex("se-pin:" + entered) === state.pinHash) {
          stack = [{ screen: "home", params: {} }]; render();
        } else if (entered.length >= 8) { toast(t("wrongPin")); entered = "";
          document.getElementById("pin-dots").textContent = ""; }
      };
    });
  }
  if (state.secure) N.setSecure(true);
  if (state.pinHash) pinScreen();
  else { stack = [{ screen: "home", params: {} }]; render(); }
})();
