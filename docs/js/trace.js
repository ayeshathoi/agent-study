// Interaction tracing and AI-use safeguards.
//
// What is recorded (must match the consent text C2): page timing, option selections and changes, focus changes,
// time away from the page, copy/paste/drag attempts (blocked), counts of key presses and deletions per text box,
// hover time on policy options, large text insertions not made by typing, and page elements injected by
// browser extensions. Key identities and the text of other windows are never recorded.
(function () {
  const CFG = window.STUDY_CONFIG;
  // Demo mode: no real backend configured yet (or ?demo=1). The backend code then runs inside this browser
  // (demo/gas-mock.js) and nothing is sent anywhere.
  let demo = /REPLACE_WITH/.test(CFG.backendUrl) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  try {
    if (/[?&]demo=1/.test(location.search)) sessionStorage.setItem("study_demo", "1");
    if (sessionStorage.getItem("study_demo") === "1") demo = true;
  } catch (e) { /* storage unavailable */ }
  const api = {
    demo,
    url() {
      if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return "/exec";   // local test server
      return CFG.backendUrl;
    },
    async call(action, payload) {
      if (api.demo) return window.DEMO_BACKEND.call(action, payload);
      const res = await fetch(api.url(), {
        method: "POST", redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },   // simple request: no CORS preflight
        body: JSON.stringify(Object.assign({ action }, payload)),
      });
      return res.json();
    },
    beacon(action, payload) {
      if (api.demo) return window.DEMO_BACKEND.call(action, payload);
      const body = JSON.stringify(Object.assign({ action }, payload));
      if (navigator.sendBeacon) return navigator.sendBeacon(api.url(), new Blob([body], { type: "text/plain;charset=utf-8" }));
      fetch(api.url(), { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain;charset=utf-8" } });
    },
  };

  const T = {
    seq: 0, queue: [], page: "init", pageStart: 0, session: null, t0: performance.now(), epoch0: Date.now(),
    awayStart: null, summary: { copyBlocked: 0, pasteBlocked: 0, dropBlocked: 0, awayMs: 0, awayCount: 0, bulkInserts: 0,
      foreignNodes: 0, canaryHit: false }, fields: {}, hover: {}, onAway: null, enabled: true,

    now() { return Math.round(performance.now() - T.t0); },
    log(e, d) {
      if (!T.enabled) return;
      const ev = { s: ++T.seq, t: T.now(), p: T.page, e };
      if (d !== undefined) ev.d = d;
      T.queue.push(ev);
      if (T.queue.length > 400) T.flush();
    },
    setSession(session) { T.session = session; },
    setPage(name) {
      if (T.page !== "init") T.log("page_leave", { ms: T.now() - T.pageStart });
      T.flushFields();
      T.page = name; T.pageStart = T.now();
      T.log("page_enter", { w: innerWidth, h: innerHeight });
      T.flush();
    },
    pageSeconds() { return (T.now() - T.pageStart) / 1000; },
    flush(useBeacon) {
      if (!T.queue.length) return;
      const events = T.queue.splice(0);
      if (!T.session) { T.pre = (T.pre || []).concat(events); return; }   // prescreener: kept locally, sent as summary
      if (useBeacon) return api.beacon("trace", { session: T.session, events });
      api.call("trace", { session: T.session, events }).catch(() => { T.queue = events.concat(T.queue); });
    },
    // per-text-box counters
    field(id) { return (T.fields[id] = T.fields[id] || { keys: 0, del: 0, focusMs: 0, focusAt: null, bulk: 0 }); },
    flushFields() {
      for (const [id, f] of Object.entries(T.fields)) {
        if (f.focusAt !== null) { f.focusMs += T.now() - f.focusAt; f.focusAt = null; }
        const el = document.getElementById(id);
        T.log("field_summary", { id, keys: f.keys, del: f.del, focusMs: f.focusMs, len: el ? el.value.length : null,
          init: el && el.dataset.initLen ? Number(el.dataset.initLen) : 0, bulk: f.bulk });
      }
      T.fields = {};
    },
  };

  // ---------------------------------------------------------------- focus and visibility
  function leave(kind) {
    if (T.awayStart !== null) return;
    T.awayStart = T.now(); T.summary.awayCount++;
    T.log("away_start", { kind });
    T.flush(true);
  }
  function back(kind) {
    if (T.awayStart === null) return;
    const ms = T.now() - T.awayStart;
    T.awayStart = null; T.summary.awayMs += ms;
    T.log("away_end", { kind, ms });
    if (T.onAway) T.onAway(ms);
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? leave("hidden") : back("visible")));
  window.addEventListener("blur", () => leave("blur"));
  window.addEventListener("focus", () => back("focus"));
  window.addEventListener("pagehide", () => { T.flushFields(); T.log("pagehide"); T.flush(true); });
  window.addEventListener("resize", debounce(() => T.log("resize", { w: innerWidth, h: innerHeight }), 500));

  const TEXT = "textarea, input[type=text], input[type=email]";

  // ---------------------------------------------------------------- copy / paste / drag are blocked everywhere
  function block(kind, counter) {
    return (ev) => {
      if (!T.enabled) return;
      ev.preventDefault();
      T.summary[counter]++;
      const target = ev.target && ev.target.closest ? ev.target.closest("[data-item]") : null;
      const d = { item: target ? target.dataset.item : null };
      if (kind === "paste" && ev.clipboardData) d.len = (ev.clipboardData.getData("text") || "").length;   // length only
      T.log(kind + "_blocked", d);
      notice(kind === "paste" ? "Pasting is disabled. Please type your answer." : "Copying is disabled in this study.");
    };
  }
  document.addEventListener("copy", block("copy", "copyBlocked"), true);
  document.addEventListener("cut", block("cut", "copyBlocked"), true);
  document.addEventListener("paste", block("paste", "pasteBlocked"), true);
  document.addEventListener("drop", block("drop", "dropBlocked"), true);
  document.addEventListener("dragstart", (ev) => { ev.preventDefault(); T.log("drag_blocked"); }, true);
  document.addEventListener("contextmenu", (ev) => { if (!T.enabled) return; ev.preventDefault(); T.log("contextmenu_blocked"); }, true);
  // Counts printable key presses per text box (never which key).
  document.addEventListener("keydown", (ev) => {
    const el = ev.target;
    if (el && el.matches && el.matches(TEXT) && !ev.ctrlKey && !ev.metaKey && !ev.altKey
        && ev.key && (ev.key.length === 1 || ev.key === "Enter")) T.field(el.id).keys++;
    else if (el && el.matches && el.matches("textarea") && ev.key === "Tab" && !ev.shiftKey) T.field(el.id).keys += 2;   // editor indents by 2
  }, true);

  // ---------------------------------------------------------------- text insertion not produced by typing
  document.addEventListener("beforeinput", (ev) => {
    const el = ev.target;
    if (!el || !el.id || !el.matches || !el.matches(TEXT)) return;
    const f = T.field(el.id);
    if (ev.inputType && ev.inputType.startsWith("delete")) f.del++;
    const len = (ev.data || "").length;
    const bulky = (ev.inputType === "insertText" && len > 3 && !ev.isComposing) || ev.inputType === "insertFromDrop" ||
      ev.inputType === "insertFromPaste" || ev.inputType === "insertFromYank" || (ev.inputType === "insertReplacementText" && len > 20);
    if (bulky) {
      if (ev.inputType.startsWith("insertFrom")) ev.preventDefault();
      else f.bulkPending = true;   // the following input event belongs to this insertion
      f.bulk++; T.summary.bulkInserts++;
      T.log("bulk_insert", { id: el.id, type: ev.inputType, len });
    }
  }, true);
  // Second check, independent of browser support for beforeinput: a jump of more than 3 characters in one input event
  // without a matching insertion event above (e.g. a script setting the value and firing "input").
  // Characters inserted = new length - (old length - selected characters that were replaced).
  const lastLen = {}, selLen = {};
  const trackSel = (ev) => {
    const el = ev.target;
    if (el && el.id && el.matches && el.matches(TEXT)) selLen[el.id] = Math.max(0, (el.selectionEnd || 0) - (el.selectionStart || 0));
  };
  ["select", "keyup", "mouseup", "selectionchange"].forEach((t) => document.addEventListener(t, trackSel, true));
  document.addEventListener("input", (ev) => {
    const el = ev.target;
    if (!el || !el.id || !el.matches || !el.matches(TEXT)) return;
    const prev = el.id in lastLen ? lastLen[el.id] : Number(el.dataset.initLen || 0), len = el.value.length;
    const inserted = len - (prev - (selLen[el.id] || 0));
    lastLen[el.id] = len; selLen[el.id] = 0;
    const f = T.field(el.id);
    if (inserted > 3 && !f.bulkPending) {
      f.bulk++; T.summary.bulkInserts++;
      T.log("bulk_insert", { id: el.id, type: ev.inputType || "input_jump", len: inserted });
    }
    f.bulkPending = false;
  }, true);
  document.addEventListener("focusin", (ev) => {
    const el = ev.target;
    if (el && el.id && el.matches(TEXT)) {
      T.field(el.id).focusAt = T.now();
      lastLen[el.id] = el.value.length; selLen[el.id] = 0;   // the same id can reappear on a later page
    }
  });
  document.addEventListener("focusout", (ev) => {
    const el = ev.target;
    if (el && el.id && T.fields[el.id] && T.fields[el.id].focusAt !== null) {
      const f = T.fields[el.id]; f.focusMs += T.now() - f.focusAt; f.focusAt = null;
    }
  });

  // ---------------------------------------------------------------- idle periods
  let lastInput = performance.now(), idleLogged = false;
  ["mousemove", "keydown", "scroll", "click"].forEach((t) => document.addEventListener(t, () => {
    if (idleLogged) T.log("idle_end", { ms: Math.round(performance.now() - lastInput) });
    lastInput = performance.now(); idleLogged = false;
  }, { passive: true, capture: true }));
  setInterval(() => {
    if (!idleLogged && performance.now() - lastInput > 60000 && !document.hidden) { T.log("idle_start"); idleLogged = true; }
  }, 5000);

  // ---------------------------------------------------------------- elements injected by extensions
  const seenForeign = new Set();
  const observer = new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.closest && (n.closest("#app") || n.closest("#notice") || n.closest(".demo-banner"))) continue;
      if (/^(STYLE|LINK|META)$/.test(n.tagName)) continue;   // stylesheets: added by many benign extensions and test tools
      const sig = (n.tagName + "#" + (n.id || "") + "." + String(n.className || "")).slice(0, 80);
      if (seenForeign.has(sig)) continue;
      seenForeign.add(sig); T.summary.foreignNodes++;
      T.log("foreign_node", { sig });
    }
  });
  // Start after the page's own markup and scripts have loaded, so only later insertions count.
  const observe = () => observer.observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", observe); else observe();

  // ---------------------------------------------------------------- hover time on options
  T.watchHover = function (root) {
    root.querySelectorAll("[data-hover]").forEach((el) => {
      let at = null;
      el.addEventListener("mouseenter", () => (at = T.now()));
      el.addEventListener("mouseleave", () => {
        if (at === null) return;
        const ms = T.now() - at; at = null;
        if (ms >= 300) T.log("hover", { k: el.dataset.hover, ms });
      });
    });
  };

  // ---------------------------------------------------------------- small helpers
  let noticeTimer = null;
  function notice(msg, ms) {
    const n = document.getElementById("notice");
    if (!n) return;
    n.textContent = msg; n.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (n.hidden = true), ms || 3500);
  }
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  setInterval(() => T.flush(), CFG.traceFlushMs);
  if (api.demo) document.addEventListener("DOMContentLoaded", () => {
    const b = document.createElement("div");
    b.className = "demo-banner";
    b.innerHTML = 'Demo mode: answers and traces are kept in this browser only. <a href="demo/data.html">View recorded data</a>';
    document.body.prepend(b);
  });

  T.notice = notice;
  T.api = api;
  window.TRACE = T;
})();
