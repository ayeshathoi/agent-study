// Backend tests: node tests/test_backend.js
const assert = require("assert");
const { load } = require("./mock_gas");

const GOOD = {
  PS1: "Yes", PS3: "Software developer", PS4: "About weekly", PS5: ["AWS", "Google Cloud"], PS5a: "AWS",
  PS6: "dana@acme-corp.com", PS7: "Yes",
};
const META = { totalSeconds: 150, pasteBlocked: 0, copyBlocked: 0, awayMs: 0 };
const tokenFrom = (m) => /survey\.html\?t=([A-Za-z0-9]+)/.exec(m.body)[1];
let passed = 0;
function test(name, fn) { fn(); passed++; console.log("ok -", name); }

test("e-mail classification", () => {
  const g = load();
  const c = (e) => g.ctx.classifyEmail(e);
  assert.strictEqual(c("someone@gmail.com").reasons[0], "free_consumer_domain");
  assert.strictEqual(c("x@yahoo.co.uk").reasons[0], "free_consumer_domain");
  assert.strictEqual(c("x@mailinator.com").reasons[0], "disposable_or_relay_domain");
  assert.strictEqual(c("noreply@acme.com").reasons[0], "non_personal_address");
  assert.deepStrictEqual(Array.from(c("dev@acme.com").flags), ["role_account"]);
  assert.strictEqual(c("x@nomail.invalid").reasons[0], "domain_has_no_mail_server");
  assert.strictEqual(c("a@umass.edu").domainClass, "academic");
  assert.strictEqual(c("a@cse.buet.ac.bd").domainClass, "academic");
  assert.strictEqual(c("a@acme.com").status, "ok");
  assert.strictEqual(c("not an email").reasons[0], "invalid_format");
});

test("prescreen rules", () => {
  const g = load();
  const ev = (over, meta) => g.ctx.evaluatePrescreen(Object.assign({}, GOOD, over), meta || META);
  assert.ok(ev({}).eligible);
  assert.ok(ev({ PS5: ["Microsoft Azure"], PS5a: "Microsoft Azure" }).eligible);   // any of the four platforms
  assert.ok(ev({ PS5: ["Oracle Cloud (OCI)", "Other"], PS5a: "Oracle Cloud (OCI)" }).eligible);
  assert.deepStrictEqual(Array.from(ev({ PS5: ["Other"], PS5a: undefined }).reasons), ["no_supported_platform"]);
  assert.deepStrictEqual(Array.from(ev({ PS5a: "Microsoft Azure" }).reasons), ["platform_choice"]);   // not selected in PS5
  assert.deepStrictEqual(Array.from(ev({ PS4: "Never" }).reasons), ["no_policy_work"]);
  assert.deepStrictEqual(Array.from(ev({ PS7: "No" }).reasons), ["no_ai_pledge"]);
  assert.deepStrictEqual(Array.from(ev({ PS3: "Intern" }).flags), ["student_or_intern"]);
  assert.ok(ev({ PS3: "Student" }).eligible);
});

test("ineligible response stores no address and gives a generic message", () => {
  const g = load();
  const r = g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS4: "Never" }), meta: META });
  assert.strictEqual(r.status, "ineligible");
  assert.ok(!/PS4|Never/.test(r.message));
  assert.strictEqual(g.table(g.contactsId(), "Contacts").length, 0);
  assert.ok(!JSON.stringify(g.table(g.dataId, "Prescreen")).includes("acme-corp"));
  assert.strictEqual(g.mail.length, 0);
});

test("eligible -> e-mail -> start -> save -> trace -> submit", () => {
  const g = load({ props: { SITE_URL: "https://u.github.io/study" } });
  const r = g.post({ action: "prescreen", answers: GOOD, meta: META });
  assert.strictEqual(r.status, "sent");
  assert.strictEqual(g.mail.length, 1);
  assert.ok(g.mail[0].body.includes("https://u.github.io/study/survey.html?t="));
  const pre = g.table(g.dataId, "Prescreen")[0];
  assert.ok(!pre.answers_json.includes("dana@"), "address must not be in the DATA file");
  const contact = g.table(g.contactsId(), "Contacts")[0];
  assert.strictEqual(contact.email, "dana@acme-corp.com");
  assert.ok(!JSON.stringify(contact).includes(tokenFrom(g.mail[0])), "token stored only as a hash");

  const token = tokenFrom(g.mail[0]);
  const s = g.post({ action: "start", token });
  assert.strictEqual(s.status, "ok");
  assert.strictEqual(s.plan.tasks.length, 8);
  assert.strictEqual(s.plan.tasks.filter((p) => p.version === "agent").length, 4);

  assert.strictEqual(g.post({ action: "save", session: s.session, page: "consent", answers: { C1: "I agree" } }).status, "ok");
  assert.strictEqual(g.post({ action: "trace", session: s.session, events: [{ s: 1, t: 5, p: "consent", e: "page_enter" }] }).status, "ok");
  assert.strictEqual(g.post({ action: "trace", session: "forged", events: [{ s: 1 }] }).status, "invalid_session");

  // resume issues a new session secret, keeps the plan, returns saved pages; the old secret stops working
  const s2 = g.post({ action: "start", token });
  assert.deepStrictEqual(s2.plan, s.plan);
  assert.strictEqual(s2.saved[0].page, "consent");
  assert.strictEqual(g.post({ action: "save", session: s.session, page: "x", answers: {} }).status, "invalid_session");
  const sub = g.post({ action: "submit", session: s2.session, summary: { pasteBlocked: 2, awayMs: 90000, canaryHit: true } });
  assert.strictEqual(sub.status, "ok");
  assert.strictEqual(sub.code, contact.pid);
  const sess = g.table(g.dataId, "Sessions")[0];
  assert.strictEqual(sess.status, "submitted");
  assert.ok(sess.flags.includes("copy_paste_attempt") && sess.flags.includes("away_over_60s") && sess.flags.includes("canary"));
  assert.ok(sub.decision, "decision token returned");
  assert.strictEqual(g.post({ action: "save", session: s2.session, page: "x", answers: {} }).status, "invalid_session");
  // reopening the link before choosing offers the choice again, with a new decision token
  const back = g.post({ action: "start", token });
  assert.strictEqual(back.status, "decide");
  assert.strictEqual(g.post({ action: "decide", decision: sub.decision, agree: true }).status, "invalid");   // old token replaced
  const d = g.post({ action: "decide", decision: back.decision, agree: true });
  assert.strictEqual(d.status, "ok"); assert.strictEqual(d.agreed, true);
  assert.strictEqual(g.table(g.dataId, "Sessions")[0].decision, "agreed");
  assert.ok(g.table(g.dataId, "Answers").length > 0, "answers kept on agree");
  assert.strictEqual(g.post({ action: "start", token }).status, "invalid");   // token cleared after the choice

  // the same address cannot qualify again
  const again = g.post({ action: "prescreen", answers: GOOD, meta: META });
  assert.strictEqual(again.reason, "already_registered");
});

test("flagged registrations are held for review, then approved", () => {
  const g = load();
  const r = g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "info@acme-corp.com" }), meta: META });
  assert.strictEqual(r.status, "review");
  assert.strictEqual(g.mail.length, 0);
  const pid = g.table(g.contactsId(), "Contacts")[0].pid;
  assert.ok(/sent/.test(g.ctx.approveReview(pid)));
  assert.strictEqual(g.mail.length, 1);
});

test("rejects consumer addresses and expired tokens", () => {
  const g = load({ props: { TOKEN_TTL_HOURS: "-1" } });
  assert.strictEqual(g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "dana@gmail.com" }), meta: META }).reason, "free_consumer_domain");
  g.post({ action: "prescreen", answers: GOOD, meta: META });
  assert.strictEqual(g.post({ action: "start", token: tokenFrom(g.mail[0]) }).status, "expired");
});

test("quotas: organization cap and protected minimum shares", () => {
  const g = load({ props: { TARGET_N: "10" } });   // org cap = 1 of 10
  assert.strictEqual(g.post({ action: "prescreen", answers: GOOD, meta: META }).status, "sent");
  const r = g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "lee@acme-corp.com" }), meta: META });
  assert.strictEqual(r.reason, "quota_organization");
  const q = g.ctx.quotaReason;
  // 10 places, 70% industry = 7 needed, 4 so far, 3 places left -> academic refused
  const stats = { total: 7, byDomain: {}, industry: 4, agentExp: 0, policy3y: 0 };
  assert.strictEqual(q(stats, "x.edu", "academic", false, false, 10), "quota_academic");
  assert.strictEqual(q(stats, "x.com", "industry", false, false, 10), null);   // experience quotas no longer apply
  assert.strictEqual(q({ total: 10, byDomain: {}, industry: 10, agentExp: 10, policy3y: 10 }, "x.com", "industry", true, true, 10), "quota_full");
});

test("assignment: weighted exposure, both versions, counterbalanced order, versions never adjacent", () => {
  const g = load();
  const plans = [];
  for (let i = 0; i < 160; i++) plans.push(JSON.parse(JSON.stringify(g.ctx.assignPlan(plans))));
  const W = JSON.parse(g.ctx.DEFAULTS.SCENARIO_WEIGHTS);
  const exposure = {}, agentFirst = {};
  plans.forEach((plan) => {
    const t = plan.tasks;
    assert.strictEqual(t.length, 8);
    assert.strictEqual(new Set(t.map((x) => x.sid)).size, 4);
    for (let i = 1; i < t.length; i++) assert.notStrictEqual(t[i].sid, t[i - 1].sid, "versions adjacent");
    const bySid = {};
    t.forEach((x) => (bySid[x.sid] = (bySid[x.sid] || []).concat(x)));
    Object.entries(bySid).forEach(([sid, pair]) => {
      assert.deepStrictEqual(pair.map((x) => x.version).sort(), ["agent", "regular"]);
      assert.deepStrictEqual(pair.map((x) => x.encounter), [1, 2]);
      exposure[sid] = (exposure[sid] || 0) + 1;
      if (pair[0].version === "agent") agentFirst[sid] = (agentFirst[sid] || 0) + 1;
    });
    assert.strictEqual(plan.mmOrder.length, 18);
    assert.strictEqual(new Set(plan.mmOrder).size, 18);
  });
  // 160 participants x 4 scenarios = 640 exposures; weights sum to 16 -> 40 per weight unit
  Object.entries(W).forEach(([sid, w]) => assert.ok(Math.abs(exposure[sid] - 40 * w) <= 1, sid + " " + exposure[sid]));
  Object.keys(W).forEach((sid) => assert.ok(Math.abs(2 * (agentFirst[sid] || 0) - exposure[sid]) <= 1, sid + " order unbalanced"));
});

test("oversized trace batches are split to fit Sheets cells", () => {
  const g = load();
  g.post({ action: "prescreen", answers: GOOD, meta: META });
  const s = g.post({ action: "start", token: tokenFrom(g.mail[0]) });
  const events = Array.from({ length: 1500 }, (_, i) => ({ s: i + 1, t: i, p: "x", e: "hover", d: { k: "S3.Q1:A".repeat(10), ms: 400 } }));
  g.post({ action: "trace", session: s.session, events });
  const rows = g.table(g.dataId, "Traces");
  assert.ok(rows.length > 1);
  assert.ok(rows.every((r) => r.events_json.length < 50000));
  assert.strictEqual(rows.reduce((n, r) => n + r.n, 0), 1500);
});

test("malformed requests", () => {
  const g = load();
  assert.strictEqual(g.post("{not json").status, "bad_request");
  assert.strictEqual(g.post({ action: "nope" }).status, "unknown_action");
  assert.strictEqual(g.post({ action: "start", token: "" }).status, "invalid");
});

test("test address: unlimited registrations, .edu accepted, rows labelled test, no quota use", () => {
  const g = load({ props: { TARGET_N: "10" } });
  const T = Object.assign({}, GOOD, { PS6: "amostofa@umass.edu" });
  for (let i = 0; i < 3; i++) {
    const r = g.post({ action: "prescreen", answers: T, meta: { pasteBlocked: 2 } });
    assert.strictEqual(r.status, "sent", JSON.stringify(r));   // flags that would hold a real registration are ignored
    const s = g.post({ action: "start", token: tokenFrom(g.mail[g.mail.length - 1]) });
    assert.strictEqual(g.post({ action: "submit", session: s.session, summary: {} }).status, "ok");
  }
  const pre = g.table(g.dataId, "Prescreen");
  assert.ok(pre.every((r) => r.flags.split(",")[0] === "test" && r.domain_class === "academic"));
  assert.ok(g.table(g.dataId, "Sessions").every((r) => r.flags.split(",").includes("test")));
  assert.strictEqual(new Set(pre.map((r) => r.pid)).size, 3);
  // an ineligible answer set from the test address is explained and continues; from anyone else it is refused
  const bad = Object.assign({}, T, { PS4: "Never", PS5: ["Other"], PS5a: undefined });
  const rt = g.post({ action: "prescreen", answers: bad, meta: META });
  assert.strictEqual(rt.status, "sent"); assert.ok(/no_policy_work/.test(rt.message) && /no_supported_platform/.test(rt.message), rt.message);
  assert.strictEqual(g.post({ action: "prescreen", answers: Object.assign({}, bad, { PS6: "kim@cs.umass.edu" }), meta: META }).status, "ineligible");
  // a real .edu address is accepted normally and is not blocked by the test rows
  assert.strictEqual(g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "lee@cs.umass.edu" }), meta: META }).status, "sent");
  // with TEST_EMAILS cleared, the address is treated like anyone else's
  g.props.TEST_EMAILS = "none";
  assert.strictEqual(g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "amostofa@umass.edu" }), meta: META }).status, "sent");
  assert.strictEqual(g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: "amostofa@umass.edu" }), meta: META }).status, "sent");   // resend while pending
});


function finishOne(g, email) {
  g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS6: email }), meta: META });
  const token = tokenFrom(g.mail[g.mail.length - 1]);
  const s = g.post({ action: "start", token });
  g.post({ action: "save", session: s.session, page: "consent", answers: { C1: "I agree" } });
  g.post({ action: "trace", session: s.session, events: [{ s: 1, t: 5, p: "consent", e: "page_enter" }] });
  return { token, s };
}

test("declining after the debriefing deletes answers and traces, payment status unchanged", () => {
  const g = load();
  const { s } = finishOne(g, "lee@acme-corp.com");
  const sub = g.post({ action: "submit", session: s.session, summary: {} });
  const d = g.post({ action: "decide", decision: sub.decision, agree: false });
  assert.strictEqual(d.status, "ok"); assert.strictEqual(d.agreed, false);
  assert.strictEqual(g.table(g.dataId, "Answers").filter((r) => r.pid === s.pid).length, 0);
  assert.strictEqual(g.table(g.dataId, "Traces").filter((r) => r.pid === s.pid).length, 0);
  const sess = g.table(g.dataId, "Sessions")[0];
  assert.strictEqual(sess.decision, "declined"); assert.strictEqual(sess.summary_json, "");
  assert.strictEqual(g.table(g.contactsId(), "Contacts")[0].status, "submitted");   // still paid
  assert.strictEqual(g.post({ action: "decide", decision: sub.decision, agree: true }).status, "invalid");   // one choice only
});

test("retention rules: old ineligible screening, expired unfinished sessions, undecided submissions", () => {
  const g = load();
  g.post({ action: "prescreen", answers: Object.assign({}, GOOD, { PS4: "Never" }), meta: META });   // ineligible
  const a = finishOne(g, "ana@acme-corp.com");     // will expire unfinished
  const b = finishOne(g, "ben@other-corp.com");    // finishes, never chooses
  g.post({ action: "submit", session: b.s.session, summary: {} });
  const old = new Date(Date.now() - 31 * 86400 * 1000);
  const pre = g.books.DATA1.getSheetByName("Prescreen")._data; pre[1][0] = old;   // first row: the ineligible one
  const ses = g.books.DATA1.getSheetByName("Sessions")._data;
  ses[2][ses[0].indexOf("submitted")] = new Date(Date.now() - 80 * 3600 * 1000);
  const con = g.books.CONTACTS1.getSheetByName("Contacts")._data;
  con[1][con[0].indexOf("token_expires")] = Math.floor(Date.now() / 1000) - 10;
  const mailsBefore = g.mail.length;
  const out = g.ctx.maintenance(true);
  assert.strictEqual(out.screening, 1); assert.strictEqual(out.expired, 1); assert.strictEqual(out.undecided, 1);
  assert.strictEqual(g.table(g.dataId, "Prescreen").length, 2);   // registered participants' screening rows stay
  assert.strictEqual(g.table(g.dataId, "Answers").length, 0);
  assert.strictEqual(g.table(g.dataId, "Traces").length, 0);
  assert.strictEqual(g.mail.length, mailsBefore + 1);
  assert.ok(/did not finish/.test(g.mail[g.mail.length - 1].body) && /What we did not tell you/.test(g.mail[g.mail.length - 1].body));
  assert.strictEqual(g.post({ action: "start", token: a.token }).status, "invalid");
  assert.strictEqual(g.ctx.maintenance(false), "skipped");   // at most once a day unless forced
});

console.log(`\n${passed} backend tests passed`);
