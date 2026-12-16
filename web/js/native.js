/* Scan Everything Pro — native bridge (Android WebView) with honest
   browser fallbacks. Browser mode never fakes native results: camera /
   OCR / translate reject as unavailable, file save uses a download. */
(function (g) {
  "use strict";
  var seq = 0, pending = {};
  g.__seCallback = function (id, json) {
    var p = pending[id]; if (!p) return; delete pending[id];
    clearTimeout(p.timer);
    try {
      var env = typeof json === "string" ? JSON.parse(json) : json;
      if (env.ok) p.resolve(env.data || {});
      else { var e = new Error(env.message || env.error || "error"); e.code = env.error; p.reject(e); }
    } catch (err) { p.reject(err); }
  };
  function hasNative() { return typeof g.ScanNative !== "undefined" && !!g.ScanNative; }
  function call(action, params, timeoutMs) {
    if (!hasNative()) {
      var e = new Error("native_unavailable"); e.code = "unavailable";
      return Promise.reject(e);
    }
    return new Promise(function (resolve, reject) {
      var id = "cb" + (++seq);
      var timer = setTimeout(function () {
        delete pending[id];
        var e = new Error("timeout"); e.code = "timeout"; reject(e);
      }, timeoutMs || 120000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      try { g.ScanNative.call(action, JSON.stringify(params || {}), id); }
      catch (err) { delete pending[id]; clearTimeout(timer); reject(err); }
    });
  }
  g.SENative = {
    isNative: hasNative,
    call: call,
    getState: function () {
      try { if (hasNative() && g.ScanNative.getState) return g.ScanNative.getState() || ""; } catch (e) {}
      try { return localStorage.getItem("scanEverythingProState") || ""; } catch (e) { return ""; }
    },
    setState: function (json) {
      try { if (hasNative() && g.ScanNative.setState) return !!g.ScanNative.setState(json); } catch (e) {}
      try { localStorage.setItem("scanEverythingProState", json); return true; } catch (e) { return false; }
    },
    setAdsBlocked: function (b) { if (hasNative()) call("setAdsBlocked", { blocked: !!b }, 5000).catch(function () {}); },
    setSecure: function (b) { if (hasNative()) call("setSecure", { enabled: !!b }, 5000).catch(function () {}); }
  };
})(window);
