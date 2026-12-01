// Main survey: consent, background, definition, six scenarios, post-scenario blocks, debrief.
(function () {
  const CFG = window.STUDY_CONFIG, C = window.STUDY_CONTENT, T = window.TRACE, R = window.RENDER;
  const app = document.getElementById("app");
  let state = null;          // {session, pid, plan, done:Set}
  const all = {};            // answers by page
  const summary = { fastScenarios: 0, attentionFailed: false, selfReportHelp: false, canaryHit: false, definitionAttempts: 0 };

  const SCALE_FN = { type: "scale", min: 1, max: 5, lo: "Not at all confident", hi: "Very confident" };

  // ---------------------------------------------------------------- start / resume
  async function boot() {
    const params = new URLSearchParams(location.search);
    let token = params.get("t");
    if (token) {
      try { sessionStorage.setItem("study_t", token); } catch (e) { /* storage unavailable */ }
      history.replaceState(null, "", location.pathname);   // keep the token out of the address bar and history
    } else {
      try { token = sessionStorage.getItem("study_t"); } catch (e) { token = null; }
    }
    if (!token) return message("Link needed", "Please open the survey with the personal link from your e-mail.");
    if (CFG.requireDesktop && matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 700) {
      T.log("device_blocked");
      return message("Please use a computer", "This survey needs a larger screen and a keyboard. Please open your link on a laptop or desktop computer.");
    }
    let res;
    try { res = await T.api.call("start", { token }); }
    catch (e) { return message("Connection problem", "We could not reach the study server. Please reload this page in a minute."); }
    if (res.status === "done") return message("Already completed", "This survey has already been completed. Thank you for taking part.");
    if (res.status === "decide") {   // finished earlier but closed the page before choosing whether to submit
      T.enabled = false;
      return debrief(res.code, res.decision);
    }
    if (res.status === "expired") return message("Link expired", `This link has expired. Please contact ${CFG.contactEmail} for a new one.`);
    if (res.status !== "ok") return message("Link not valid", `This link is not valid. Please check your e-mail or contact ${CFG.contactEmail}.`);
    state = { session: res.session, pid: res.pid, plan: res.plan, done: new Set() };
    T.setSession(res.session);
    T.flush();
    (res.saved || []).forEach((s) => { state.done.add(s.page); all[s.page] = s.answers; });
    if (state.done.size) T.log("resumed", { pages: state.done.size });
    T.onAway = (ms) => {
      if (!/^(t\d|mm)/.test(T.page) || ms < CFG.awayWarnSeconds * 1000) return;
      awayModal(Math.round(ms / 1000));
    };
    buildPages();
    next();
  }

  function message(title, text) {
    app.innerHTML = `<div class="card"><h1>${R.esc(title)}</h1><p>${R.esc(text)}</p></div>`;
  }

  // ---------------------------------------------------------------- page list
  let pages = [], idx = -1;
  function buildPages() {
    pages = [{ name: "consent", render: consentPage }, { name: "background", render: () => itemsPage("background", "About you", C.BACKGROUND) },
      { name: "definition", render: definitionPage }];
    const tasks = state.plan.tasks;
    tasks.forEach((t, k) => pages.push({ name: `t${k + 1}_${t.sid}_${t.version}`, render: () => taskPage(t, k, tasks.length) }));
    const byId = Object.fromEntries(C.MM.map((m) => [m.id, m]));
    const mm = state.plan.mmOrder.map((id) => byId[id]).filter(Boolean);
    const total = Math.ceil(mm.length / CFG.mmPerPage);   // pages of nearly equal size (18 -> 5, 5, 4, 4)
    for (let n = 1, i = 0; n <= total; n++) {
      const size = Math.floor(mm.length / total) + (n <= mm.length % total ? 1 : 0);
      const chunk = mm.slice(i, i + size); i += size;
      pages.push({ name: `mm${n}`, render: () => itemsPage(`mm${n}`, `Your views (${n} of ${total})`, chunk,
        "<p class='muted'>There are no right or wrong answers. Please write at least one sentence for each question.</p>") });
    }
    C.POST.forEach((b, k) => pages.push({ name: `post${k + 1}`, render: () => itemsPage(`post${k + 1}`, b.block, b.items) }));
  }
  function next() {
    idx++;
    while (idx < pages.length && state.done.has(pages[idx].name)) idx++;
    if (idx >= pages.length) return finish();
    document.getElementById("bar").style.width = Math.round((idx / pages.length) * 100) + "%";
    T.setPage(pages[idx].name);
    document.body.classList.toggle("printable", pages[idx].name === "consent");
    pages[idx].render();
    app.dataset.page = pages[idx].name;
    window.scrollTo(0, 0);
  }

  async function save(page, answers, extra) {
    all[page] = answers;
    const meta = Object.assign({ seconds: Math.round(T.pageSeconds()) }, extra || {});
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await T.api.call("save", { session: state.session, page, answers, meta });
        if (res.status === "ok") { state.done.add(page); return true; }
        if (res.status === "invalid_session") { message("Session ended", "Your session has ended. Please open the link from your e-mail again; your answers so far are saved."); return false; }
      } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    T.notice("Could not save this page. Please check your connection and press the button again.", 6000);
    return false;
  }

  function pageShell(title, inner, buttonText) {
    app.innerHTML = `<div class="card">${title ? `<h1>${R.esc(title)}</h1>` : ""}${inner}
      <div class="actions"><button id="next">${buttonText || "Next"}</button></div></div>`;
    return document.getElementById("next");
  }
  function busy(btn, on) { btn.disabled = on; }

  function checkText(answers) {
    Object.values(answers).forEach((v) => {
      if (typeof v === "string" && v.toLowerCase().includes(C.CANARY_WORD)) { summary.canaryHit = true; T.log("canary_in_answer"); }
    });
  }

  // ---------------------------------------------------------------- consent, background, definition
  function consentPage() {
    const btn = pageShell("Consent document", C.CONSENT_DOC + C.CONSENT.map(R.itemHTML).join(""), "Continue");
    app.querySelector(".secondary").classList.add("no-print");
    R.wire(app, C.CONSENT);
    btn.onclick = async () => {
      if (!R.validate(app, C.CONSENT)) return;
      const a = R.collect(app, C.CONSENT);
      busy(btn, true);
      if (!(await save("consent", a))) return busy(btn, false);
      if (a.C1 !== "I agree") {
        T.log("declined");
        return message("Thank you", "You chose not to take part. You can close this page; no further data will be collected.");
      }
      next();
    };
  }

  function itemsPage(name, title, items, intro) {
    const btn = pageShell(title, (intro || "") + items.map(R.itemHTML).join(""));
    R.wire(app, items);
    R.applyShowIf(app, items);
    btn.onclick = async () => {
      if (!R.validate(app, items)) return;
      const a = R.collect(app, items);
      checkText(a);
      items.forEach((i) => { if (i.attention && a[i.id] !== i.attention) summary.attentionFailed = true; });
      if (a.E1 && ["Yes, an AI tool", "Yes, a search engine", "Yes, another person"].includes(a.E1)) summary.selfReportHelp = true;
      busy(btn, true);
      if (await save(name, a)) next(); else busy(btn, false);
    };
  }

  function definitionPage() {
    const btn = pageShell("Two kinds of systems", `<div class="card scenario"><p>${C.DEFINITION_TEXT}</p></div>` + C.DEFINITION.map(R.itemHTML).join(""));
    R.wire(app, C.DEFINITION);
    const item = C.DEFINITION[0];
    btn.onclick = async () => {
      if (!R.validate(app, C.DEFINITION)) return;
      const a = R.collect(app, C.DEFINITION);
      summary.definitionAttempts++;
      T.log("definition_attempt", { n: summary.definitionAttempts, correct: a.D1 === item.correct });
      if (a.D1 !== item.correct && summary.definitionAttempts <= item.retries) {
        const err = app.querySelector(`[data-item="D1"] .err`);
        err.textContent = "That is not correct. Please read the definition above again and choose another answer.";
        err.hidden = false;
        return;
      }
      busy(btn, true);
      if (await save("definition", Object.assign(a, { attempts: summary.definitionAttempts }))) next(); else busy(btn, false);
    };
  }

  // ---------------------------------------------------------------- tasks
  function rng(seed) {   // mulberry32
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Checks the editor text: several documents may be separated by "---"; "managed: Name" lines attach managed policies.
  function checkPolicy(text) {
    const docs = text.split(/^\s*---\s*$/m).map((d) => d.trim()).filter(Boolean);
    if (!docs.length) return { ok: false, msg: "The policy is empty." };
    for (let i = 0; i < docs.length; i++) {
      const lines = docs[i].split("\n");
      const json = lines.filter((l) => !/^\s*managed:\s*\S+\s*$/i.test(l)).join("\n").trim();
      if (!json) continue;
      try {
        const doc = JSON.parse(json);
        if (!doc || typeof doc !== "object" || !doc.Statement) return { ok: false, msg: `Policy ${i + 1} has no "Statement".` };
      } catch (e) {
        return { ok: false, msg: `Policy ${i + 1} is not valid JSON (${String(e.message).replace(/^JSON\.parse: /, "").slice(0, 120)}).` };
      }
    }
    return { ok: true, msg: docs.length > 1 ? `${docs.length} policies, valid JSON.` : "Valid JSON." };
  }

  function taskPage(t, k, total) {
    const sc = C.SCENARIOS[t.sid];
    const P = `${t.sid}`;
    const r = rng(t.lineSeed);
    const lineOrder = sc.lines.map((_, i) => i);
    for (let i = lineOrder.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [lineOrder[i], lineOrder[j]] = [lineOrder[j], lineOrder[i]]; }
    const template = sc.template || C.POLICY_TEMPLATE;
    const items = [
      { id: `${P}.T2`, type: "text", required: true, minChars: 15, q: "In one or two sentences, explain why you wrote the policy this way." },
      { id: `${P}.T3`, type: "radio", q: "A teammate wrote the policy above for the same job. Would you approve it?", options: ["Approve", "Approve with changes", "Reject"] },
      { id: `${P}.T4`, type: "checkbox", q: "Which lines of the teammate's policy would you remove or change? Select all that apply.",
        options: lineOrder.map((li, n) => ({ value: `L${li + 1}`, html: `Line ${n + 1}: ${sc.lines[li]}` }))
          .concat([{ value: "missing_condition", html: "A needed condition is missing" }, { value: "none", html: "None" }]),
        exclusive: ["none"] },
    ];
    const btn = pageShell("", `
      <div class="card scenario"><div class="label">Task ${k + 1} of ${total}</div>
        <p>${sc[t.version]}</p><p class="muted">${sc.details}</p><span class="canary" aria-hidden="true">${R.esc(C.CANARY)}</span></div>
      <fieldset class="item" data-item="${P}.T1"><legend>${sc.task || "Write the permission policy you would give this workload."}</legend>
        <p class="help">${sc.multiRole ? "If you would use more than one role, write one policy per role and put a line containing only <code>---</code> between them. " : "You may write several policies separated by a line containing only <code>---</code>. "}To attach an AWS managed policy, write a line <code>managed: PolicyName</code>. Typing is required; pasting is disabled.</p>
        <textarea id="${P}.T1" class="policy-editor" rows="16" spellcheck="false" autocapitalize="off" autocomplete="off" data-init-len="${template.length}">${R.esc(template)}</textarea>
        <p class="policy-status" id="${P}.status" aria-live="polite"></p><p class="err" hidden></p></fieldset>
      ${R.itemHTML(items[0])}
      <div class="card"><p><b>A teammate wrote the policy below for the same job.</b> ${sc.reviewIntro || ""}</p>
        <ul class="policy">${lineOrder.map((li, n) => `<li data-hover="${P}.line:L${li + 1}"><b>Line ${n + 1}</b>${sc.lines[li]}</li>`).join("")}</ul></div>
      ${R.itemHTML(items[1])}${R.itemHTML(items[2])}`);
    R.wire(app, items);
    const ed = document.getElementById(`${P}.T1`), status = document.getElementById(`${P}.status`);
    const update = () => { const c = checkPolicy(ed.value); status.textContent = c.msg; status.className = "policy-status " + (c.ok ? "ok" : "bad"); return c; };
    update();
    let lastSnap = ed.value, warned = false;
    ed.addEventListener("input", () => {
      update(); warned = false;
      const err = ed.closest("fieldset").querySelector(".err"); err.hidden = true;
    });
    ed.addEventListener("keydown", (ev) => {   // Tab indents instead of leaving the editor
      if (ev.key === "Tab" && !ev.shiftKey) { ev.preventDefault(); document.execCommand("insertText", false, "  "); }
    });
    const snap = setInterval(() => {
      if (!document.body.contains(ed)) return clearInterval(snap);
      if (ed.value !== lastSnap) { lastSnap = ed.value; T.log("policy_snapshot", { id: `${P}.T1`, text: ed.value.slice(0, 8000) }); }
    }, 20000);
    btn.onclick = async () => {
      const err = ed.closest("fieldset").querySelector(".err");
      const c = update();
      if (ed.value.trim() === template.trim()) { err.textContent = "Please write your policy in the editor."; err.hidden = false; ed.scrollIntoView({ block: "center" }); return; }
      err.hidden = true;
      if (!R.validate(app, items)) return;
      if (!c.ok && !warned) {
        warned = true;
        err.textContent = `${c.msg} Please fix it, or press Next again to continue anyway.`; err.hidden = false;
        T.log("policy_invalid_warning", { msg: c.msg });
        ed.scrollIntoView({ block: "center" });
        return;
      }
      const raw = R.collect(app, items);
      const a = { T1: ed.value, T1_valid: c.ok };
      Object.entries(raw).forEach(([key, v]) => (a[key.split(".")[1]] = v));
      checkText(a);
      const seconds = T.pageSeconds();
      const fast = seconds < CFG.minSeconds.task;
      if (fast) { summary.fastScenarios++; T.log("fast_page", { seconds: Math.round(seconds) }); }
      clearInterval(snap);
      T.log("policy_snapshot", { id: `${P}.T1`, text: ed.value.slice(0, 8000), final: true });
      busy(btn, true);
      const ok = await save(T.page, a, { sid: t.sid, version: t.version, encounter: t.encounter, taskIndex: k + 1,
        lineOrder: lineOrder.map((i) => `L${i + 1}`), fast, seconds: Math.round(seconds) });
      if (ok) next(); else busy(btn, false);
    };
  }

  // ---------------------------------------------------------------- away reminder
  function awayModal(seconds) {
    if (document.querySelector(".away")) return;
    T.log("away_warning_shown", { seconds });
    const div = document.createElement("div");
    div.className = "away";
    div.innerHTML = `<div class="card" role="alertdialog" aria-modal="true"><h2>Welcome back</h2>
      <p>You were away from this page for about ${seconds} seconds. Please answer from your own knowledge, without AI tools, search engines or help from others.</p>
      <div class="actions"><button>Continue</button></div></div>`;
    document.getElementById("app").appendChild(div);
    div.querySelector("button").onclick = () => { T.log("away_warning_closed"); div.remove(); };
  }

  // ---------------------------------------------------------------- finish
  async function finish() {
    T.setPage("submit");
    T.flushFields();
    T.flush();
    const s = Object.assign({}, T.summary, summary);
    app.innerHTML = `<div class="card"><p class="muted">Saving…</p></div>`;
    let res = null;
    for (let attempt = 0; attempt < 3 && !(res && res.status === "ok"); attempt++) {
      try { res = await T.api.call("submit", { session: state.session, summary: s }); } catch (e) { await new Promise((r) => setTimeout(r, 2000)); }
    }
    if (!res || res.status !== "ok") return message("Not saved yet", `We could not save your answers. Please reload this page; if this continues, contact ${CFG.contactEmail}.`);
    T.enabled = false;
    debrief(res.code, res.decision);
  }

  // ---------------------------------------------------------------- debriefing and submission choice
  function debrief(code, decision) {
    document.getElementById("bar").style.width = "100%";
    document.body.classList.add("printable");
    app.classList.remove("nocopy");
    app.dataset.page = "debrief";
    app.innerHTML = `<div class="card"><h1>About this study</h1>${C.DEBRIEF}
      <p>Your participant code is <span class="code-box">${R.esc(code)}</span>. Please keep it in case you contact us.</p>
      <p class="no-print"><button type="button" class="secondary" id="print">Save or print this page</button></p>
      <h2>Do you agree to submit your answers?</h2>
      <p>Now that you have read about the study, please choose one option.</p>
      <div class="choice no-print"><button id="agree">I agree to submit my answers</button>
        <button id="decline" class="secondary">I do not agree (my answers will be deleted)</button></div>
      <p id="err" class="muted" hidden></p></div>`;
    window.scrollTo(0, 0);
    document.getElementById("print").onclick = () => window.print();
    const choose = async (agree) => {
      const btns = app.querySelectorAll(".choice button");
      btns.forEach((b) => (b.disabled = true));
      let r = null;
      for (let attempt = 0; attempt < 3 && !(r && r.status === "ok"); attempt++) {
        try { r = await T.api.call("decide", { decision, agree }); } catch (e) { await new Promise((ok) => setTimeout(ok, 2000)); }
      }
      if (!r || r.status !== "ok") {
        btns.forEach((b) => (b.disabled = false));
        const err = document.getElementById("err");
        err.hidden = false;
        err.textContent = `We could not record your choice. Please try again; if this continues, contact ${CFG.contactEmail}.`;
        return;
      }
      try { sessionStorage.removeItem("study_t"); } catch (e) { /* ignore */ }
      const card = app.querySelector(".card");
      card.querySelector(".choice").remove();
      const done = document.createElement("div");
      done.innerHTML = agree
        ? `<p class="rules">Thank you. Your answers have been submitted. You may close this page.</p>`
        : `<p class="rules">Your answers and the records of your session have been deleted. Your payment is not affected. Thank you for your time. You may close this page.</p>`;
      if (T.api.demo) done.innerHTML += `<p class="rules">Demo mode: <a href="demo/data.html">see what was recorded in this session</a>.</p>`;
      card.appendChild(done);
    };
    document.getElementById("agree").onclick = () => choose(true);
    document.getElementById("decline").onclick = () => choose(false);
  }

  boot();
})();
