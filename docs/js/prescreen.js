// Eligibility questionnaire (PS1, PS3, PS4, PS5, PS5a, PS6, PS7) and registration.
(function () {
  const CFG = window.STUDY_CONFIG, C = window.STUDY_CONTENT, T = window.TRACE, R = window.RENDER;
  const app = document.getElementById("app");
  const items = Object.fromEntries(C.PRESCREEN.map((i) => [i.id, i]));
  const PAGES = [
    { name: "ps_about", ids: ["PS1", "PS3", "PS4", "PS5"] },
    { name: "ps_register", ids: ["PS5a", "PS6", "PS7"] },
  ];
  const answers = {}, timing = {};
  let started = null;

  function progress(i) { document.getElementById("bar").style.width = Math.round((i / (PAGES.length + 1)) * 100) + "%"; }

  function isPhone() { return matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 700; }

  function intro() {
    T.setPage("ps_intro");
    progress(0);
    if (CFG.requireDesktop && isPhone()) {
      T.log("device_blocked");
      app.innerHTML = `<div class="card"><h1>Please use a computer</h1><p>This study shows code and policy text that needs a larger screen and a keyboard. Please open this page on a laptop or desktop computer.</p></div>`;
      return;
    }
    app.innerHTML = `<div class="card">
      <h1>Who can take part?</h1>
      <p>Researchers at the University of Massachusetts Amherst are studying how developers set up permissions for cloud applications. These questions take about 3 minutes and decide whether you are eligible. Eligible participants receive a link to a ${CFG.minutes}-minute online survey that pays ${R.esc(CFG.payment)}.</p>
      <p>The questions ask about your role, your experience with cloud permissions and the cloud platforms you use. If you are eligible, you will be asked for your work or institutional e-mail address so that we can send you a personal survey link. Your address is stored separately from your answers, used only for this study and payment, and deleted after payment.</p>
      <p class="rules">Please answer from your own knowledge. Copying and pasting are disabled, and this form records how long each page takes and whether you leave it. It does not record which keys you press or anything outside this page. Answers of people who are not eligible are deleted after 30 days.</p>
      <p>Taking part is voluntary, and you may stop at any time by closing this page. Questions: ${R.esc(CFG.contactEmail)}. Continuing indicates that you agree to answer the screening questions.</p>
      <div class="actions"><button id="go">Start</button></div></div>`;
    document.getElementById("go").onclick = () => { started = T.now(); show(0); };
  }

  function show(i) {
    const page = PAGES[i];
    T.setPage(page.name);
    progress(i + 1);
    // PS5a offers only the supported platforms the respondent selected in PS5.
    const list = page.ids.map((id) => id === "PS5a"
      ? Object.assign({}, items[id], { options: (() => { const o = C.PLATFORMS.filter((p) => (answers.PS5 || []).includes(p)); return o.length ? o : C.PLATFORMS; })() }) : items[id]);
    app.innerHTML = `<div class="card">
      ${list.map(R.itemHTML).join("")}
      <div class="actions"><button id="next">${i === PAGES.length - 1 ? "Submit" : "Next"}</button></div></div>`;
    R.wire(app, list);
    window.scrollTo(0, 0);
    document.getElementById("next").onclick = () => {
      if (!R.validate(app, list)) return;
      Object.assign(answers, R.collect(app, list));
      timing[page.name] = T.pageSeconds();
      // Early end for clear ineligibility, without saying which answer caused it.
      // (Not in demo mode, where the study team checks the whole form with a test address.)
      if (i === 0 && !T.api.demo && (answers.PS1 !== "Yes" || answers.PS4 === "Never" || !C.PLATFORMS.some((p) => (answers.PS5 || []).includes(p)))) return submit();
      if (i < PAGES.length - 1) return show(i + 1);
      submit();
    };
  }

  async function submit() {
    const btn = document.getElementById("next");
    if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    T.setPage("ps_submit");
    T.flush();   // no session yet: events are kept locally and sent with the registration
    const s = T.summary;
    const meta = {
      totalSeconds: started === null ? null : Math.round((T.now() - started) / 1000),
      pageSeconds: timing, pasteBlocked: s.pasteBlocked, copyBlocked: s.copyBlocked, dropBlocked: s.dropBlocked,
      awayMs: s.awayMs, awayCount: s.awayCount, bulkInserts: s.bulkInserts, foreignNodes: s.foreignNodes,
      ua: navigator.userAgent.slice(0, 200), screen: [screen.width, screen.height], tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      events: (T.pre || []).slice(-600),
    };
    let res;
    try { res = await T.api.call("prescreen", { answers, meta }); }
    catch (e) { res = { status: "error", message: "We could not reach the study server. Please check your connection and try again." }; }
    T.log("prescreen_result", { status: res.status, reason: res.reason || "" });
    progress(PAGES.length + 1);
    const retry = res.status === "error" || ["invalid_format", "free_consumer_domain", "disposable_or_relay_domain",
      "non_personal_address", "domain_has_no_mail_server"].includes(res.reason);
    const demoLink = res.demoLink ? `<p class="rules">Demo mode: no e-mail is sent. The message would contain this personal link.</p>
      <div class="actions"><a class="button secondary" href="demo/data.html">See what was recorded</a> <a class="button" href="${R.esc(res.demoLink)}">Open the survey</a></div>` : "";
    app.innerHTML = `<div class="card"><h1>${res.status === "sent" ? "Check your e-mail" : "Thank you"}</h1>
      <p>${R.esc(res.message || "")}</p>${demoLink}${retry ? `<div class="actions"><button id="back">Change e-mail address</button></div>` : ""}</div>`;
    if (retry) document.getElementById("back").onclick = () => show(PAGES.length - 1);
  }

  intro();
})();
