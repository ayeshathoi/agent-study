/**
 * Backend for the Cloud Permissions Developer Study (Google Apps Script web app).
 *
 * GitHub Pages serves the static site; this script stores data in Google Sheets and sends e-mail.
 *   - DATA spreadsheet (the one this script is bound to): Prescreen, Sessions, Answers, Traces, Audit.
 *   - CONTACTS spreadsheet (separate file, created by setup()): e-mail addresses and tokens only.
 * Answers and traces are keyed by a random participant ID (pid); e-mail addresses never enter the DATA file.
 *
 * Endpoints (POST, body = JSON sent as text/plain to avoid a CORS preflight):
 *   prescreen {answers, meta}            -> eligibility, quotas, verification e-mail
 *   start     {token}                    -> session + scenario plan (resumable until submission)
 *   save      {session, page, answers, meta}
 *   trace     {session, events}          (also accepted from navigator.sendBeacon)
 *   submit    {session, summary}         -> participant code; link invalidated
 */

// ------------------------------------------------------------------ settings (Script Properties override these)
var DEFAULTS = {
  STUDY_NAME: 'Cloud Permissions Developer Study',
  SITE_URL: 'https://ayeshathoi.github.io/agent-study/docs/',   // folder that contains survey.html (Pages publishes the repository root)
  CONTACT_EMAIL: 'amostofa@umass.edu',
  // Spreadsheets in the study's UMass Google Drive folder "Agent Study — Folder"
  DATA_SPREADSHEET_ID: '1cGvrqZVkc6NEHgIEV22g7dPOJqsOAn-T-MePbig1OVc',
  CONTACTS_SPREADSHEET_ID: '1noHG5sNCNxr73jH5HJjNTBhXaFymWEPP25fS18dmMx8',
  TARGET_N: '100',               // study target 60–100; registration closes at this number
  TOKEN_TTL_HOURS: '72',
  MAX_SENDS_PER_ADDRESS: '3',
  ORG_CAP_SHARE: '0.10',          // at most 10% from one organization domain
  INDUSTRY_MIN_SHARE: '0.70',     // at least 70% non-academic domains
  AGENT_EXP_MIN_SHARE: '0.35',    // at least 35% with agent experience (PS10)
  POLICY3Y_MIN_SHARE: '0.40',     // at least 40% with 3+ years of policy experience (PS9)
  MIN_KNOWLEDGE_SECONDS: '8',     // PS7+PS8 page faster than this -> flag
  CHECK_MX: 'true',
  FICTITIOUS_FEATURE: 'IAM Policy Relay',
  SCENARIOS_PER_PARTICIPANT: '4',
  // Addresses that may register any number of times while the survey is being checked. They skip the duplicate
  // and quota rules, and every row they create is labelled "test" so it can be removed before analysis.
  // Clear this property (Script Properties: TEST_EMAILS = none) before recruitment starts.
  TEST_EMAILS: 'amostofa@umass.edu',
  // Tier weights: high (ASI03 / LLM06) = 2, medium = 1. Override with a JSON object in the property SCENARIO_WEIGHTS.
  SCENARIO_WEIGHTS: '{"S1":2,"S2":2,"S4":2,"S8":2,"S10":2,"S14":2,"S3":1,"S5":1,"S9":1,"S13":1}',
};
var MM_COUNT = 18;

var FREE_DOMAINS = ('gmail.com googlemail.com ymail.com rocketmail.com msn.com icloud.com me.com mac.com aol.com aim.com ' +
  'proton.me protonmail.com protonmail.ch pm.me tutanota.com tutanota.de tuta.io tutamail.com mail.com email.com zoho.com ' +
  'zohomail.com ya.ru mail.ru inbox.ru list.ru bk.ru qq.com 163.com 126.com yeah.net sina.com sohu.com aliyun.com naver.com ' +
  'daum.net hanmail.net rediffmail.com fastmail.com fastmail.fm hey.com comcast.net verizon.net att.net sbcglobal.net ' +
  'bellsouth.net cox.net charter.net earthlink.net optonline.net btinternet.com sky.com virginmedia.com orange.fr wanadoo.fr ' +
  'free.fr laposte.net libero.it t-online.de freenet.de web.de seznam.cz wp.pl o2.pl interia.pl bol.com.br uol.com.br ' +
  'terra.com.br shaw.ca rogers.com sympatico.ca bigpond.com optusnet.com.au xtra.co.nz duck.com mailfence.com posteo.de ' +
  'posteo.net runbox.com hushmail.com lycos.com inbox.com').split(' ');
var FREE_PROVIDER_LABELS = ['gmail', 'yahoo', 'hotmail', 'outlook', 'live', 'ymail', 'aol', 'gmx', 'yandex'];
var DISPOSABLE_OR_RELAY = ('mailinator.com guerrillamail.com guerrillamail.info sharklasers.com 10minutemail.com temp-mail.org ' +
  'tempmail.com yopmail.com trashmail.com getnada.com dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com ' +
  'mohmal.com emailondeck.com tempr.email discard.email spamgourmet.com mailnesia.com burnermail.io 33mail.com simplelogin.com ' +
  'simplelogin.co anonaddy.me addy.io mozmail.com privaterelay.appleid.com duck.com').split(' ');
var REJECT_LOCAL = ['noreply', 'no-reply', 'donotreply', 'do-not-reply', 'postmaster', 'abuse', 'mailer-daemon'];
var REVIEW_LOCAL = ['info', 'admin', 'support', 'contact', 'sales', 'hello', 'team', 'office', 'hr', 'jobs', 'careers',
  'security', 'webmaster', 'billing', 'it', 'dev', 'devops'];
var EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

var HEADERS = {
  Prescreen: ['ts', 'pid', 'eligible', 'status', 'reasons', 'flags', 'domain_class', 'agent_exp', 'policy_3y', 'seconds_total',
              'seconds_knowledge', 'answers_json', 'meta_json'],
  Sessions: ['pid', 'session_hash', 'status', 'plan_json', 'started', 'last_seen', 'submitted', 'pages_saved', 'summary_json', 'flags'],
  Answers: ['ts', 'pid', 'page', 'answers_json', 'meta_json'],
  Traces: ['ts', 'pid', 'seq_first', 'seq_last', 'n', 'events_json'],
  Audit: ['ts', 'pid', 'action', 'detail'],
  Contacts: ['pid', 'email', 'email_key', 'domain', 'domain_class', 'local_compact', 'status', 'flags', 'token_hash',
             'token_expires', 'sent_count', 'created', 'verified', 'submitted', 'paid', 'purged'],
};

// ------------------------------------------------------------------ helpers
function prop(name) {
  var props = PropertiesService.getScriptProperties();
  if (name === 'SECRET' && !props.getProperty('SECRET')) {   // created on first use; never leaves Script Properties
    props.setProperty('SECRET', (Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  var v = props.getProperty(name);
  return v === null || v === undefined || v === '' ? DEFAULTS[name] : v;
}
function num(name) { return Number(prop(name)); }
function nowSec() { return Math.floor(Date.now() / 1000); }
function hex(bytes) { return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
function sha256(s) { return hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)); }
function hmacKey(s) { return hex(Utilities.computeHmacSha256Signature(s, prop('SECRET'))); }
function randomToken() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function newPid(existing) {
  var alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (;;) {
    var id = 'P';
    var u = randomToken();
    for (var i = 0; i < 7; i++) id += alphabet[parseInt(u.substr(i * 2, 2), 16) % alphabet.length];
    if (!existing[id]) return id;
  }
}

function dataBook() { return SpreadsheetApp.openById(prop('DATA_SPREADSHEET_ID')); }
function contactsBook() { return SpreadsheetApp.openById(prop('CONTACTS_SPREADSHEET_ID')); }
function sheet(book, name) {
  var sh = book.getSheetByName(name);
  if (!sh) {
    sh = book.insertSheet(name);
    sh.appendRow(HEADERS[name]);
    sh.setFrozenRows(1);
  }
  return sh;
}
function rows(sh) {
  var v = sh.getDataRange().getValues();
  var h = v[0], out = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _row: i + 1 };
    for (var j = 0; j < h.length; j++) o[h[j]] = v[i][j];
    out.push(o);
  }
  return out;
}
function setCells(sh, rowNum, obj) {
  var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  for (var k in obj) {
    var c = h.indexOf(k);
    if (c >= 0) sh.getRange(rowNum, c + 1).setValue(obj[k]);
  }
}
function append(sh, obj) {
  var h = HEADERS[sh.getName()];
  sh.appendRow(h.map(function (k) { return obj[k] === undefined ? '' : obj[k]; }));
}
function audit(pid, action, detail) {
  append(sheet(dataBook(), 'Audit'), { ts: new Date(), pid: pid || '', action: action, detail: detail || '' });
}

// ------------------------------------------------------------------ e-mail classification
function normalizeEmail(email) {
  var e = String(email || '').trim().toLowerCase();
  var at = e.lastIndexOf('@');
  return e.slice(0, at).split('+')[0] + '@' + e.slice(at + 1);
}
function compactLocal(local) { return local.split('+')[0].toLowerCase().replace(/[._\-0-9]/g, ''); }
function isFreeDomain(domain) {
  if (FREE_DOMAINS.indexOf(domain) >= 0) return true;
  var labels = domain.split('.');
  if (FREE_PROVIDER_LABELS.indexOf(labels[0]) >= 0) {
    var rest = labels.slice(1);
    return rest.length >= 1 && rest.length <= 2 && rest.every(function (x) { return x.length <= 3; });
  }
  return false;
}
function isAcademic(domain) {
  var labels = domain.split('.');
  if (labels[labels.length - 1] === 'edu') return true;
  return labels.length >= 3 && (labels[labels.length - 2] === 'edu' || labels[labels.length - 2] === 'ac') &&
    labels[labels.length - 1].length === 2;
}
/** true / false, or null when the lookup could not be made. Uses Google Public DNS over HTTPS. */
function hasMailRoute(domain) {
  try {
    var types = ['MX', 'A'];
    for (var i = 0; i < types.length; i++) {
      var r = UrlFetchApp.fetch('https://dns.google/resolve?name=' + encodeURIComponent(domain) + '&type=' + types[i],
        { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) return null;
      var d = JSON.parse(r.getContentText());
      if (d.Status === 0 && d.Answer && d.Answer.length) return true;
    }
    return false;
  } catch (e) { return null; }
}
function classifyEmail(email) {
  email = String(email || '').trim();
  var reasons = [], flags = [];
  if (email.length > 254 || !EMAIL_RE.test(email)) return { status: 'reject', reasons: ['invalid_format'], flags: [] };
  var lower = email.toLowerCase(), at = lower.lastIndexOf('@');
  var local = lower.slice(0, at), domain = lower.slice(at + 1);
  var domainClass = isAcademic(domain) ? 'academic' : 'industry';
  if (DISPOSABLE_OR_RELAY.indexOf(domain) >= 0) reasons.push('disposable_or_relay_domain');
  else if (isFreeDomain(domain)) reasons.push('free_consumer_domain');
  if (REJECT_LOCAL.indexOf(local) >= 0) reasons.push('non_personal_address');
  else if (REVIEW_LOCAL.indexOf(local.split('+')[0]) >= 0) flags.push('role_account');
  if (!reasons.length && prop('CHECK_MX') === 'true') {
    var route = hasMailRoute(domain);
    if (route === false) reasons.push('domain_has_no_mail_server');
    else if (route === null) flags.push('mx_not_checked');
  }
  return { status: reasons.length ? 'reject' : 'ok', reasons: reasons, flags: flags, local: local, domain: domain, domainClass: domainClass };
}

// ------------------------------------------------------------------ prescreener rules (PS1–PS12)
function has(a, v) { return Array.isArray(a) && a.indexOf(v) >= 0; }
function evaluatePrescreen(a, meta) {
  var reasons = [], flags = [];
  if (a.PS1 !== 'Yes') reasons.push('age');
  if (!a.PS2 || a.PS2 === 'Other') reasons.push('country');
  if (!a.PS4 || a.PS4 === 'Never') reasons.push('no_policy_work');
  if (!has(a.PS5, 'AWS')) reasons.push('no_aws');
  if (a.PS7 !== 's3:GetObject') reasons.push('knowledge_ps7');
  if (a.PS8 !== 'Resource') reasons.push('knowledge_ps8');
  if (a.PS12 !== 'Yes') reasons.push('no_ai_pledge');
  if (has(a.PS6, prop('FICTITIOUS_FEATURE'))) flags.push('fictitious_feature');
  meta = meta || {};
  if (meta.knowledgeSeconds !== undefined && meta.knowledgeSeconds < num('MIN_KNOWLEDGE_SECONDS')) flags.push('fast_knowledge');
  if ((meta.pasteBlocked || 0) + (meta.copyBlocked || 0) > 0) flags.push('copy_paste_attempt');
  if ((meta.awayMs || 0) > 30000) flags.push('left_page_30s');
  return {
    eligible: reasons.length === 0, reasons: reasons, flags: flags,
    agentExp: a.PS10 === 'Yes, in production' || a.PS10 === 'Yes, in a prototype or project',
    policy3y: ['3–5', '6–10', 'More than 10'].indexOf(a.PS9) >= 0,
  };
}

/** Returns a quota reason or null. `stats` = counts over accepted registrations. */
function quotaReason(stats, domain, domainClass, agentExp, policy3y, N) {
  if (stats.total >= N) return 'quota_full';
  if ((stats.byDomain[domain] || 0) >= Math.max(1, Math.ceil(num('ORG_CAP_SHARE') * N))) return 'quota_organization';
  var remaining = N - stats.total;
  // A minimum share is protected by refusing non-qualifying people once the remaining places are all needed.
  function needs(count, share) { return Math.ceil(share * N) - count >= remaining; }
  if (domainClass === 'academic' && needs(stats.industry, num('INDUSTRY_MIN_SHARE'))) return 'quota_academic';
  if (!agentExp && needs(stats.agentExp, num('AGENT_EXP_MIN_SHARE'))) return 'quota_agent_experience';
  if (!policy3y && needs(stats.policy3y, num('POLICY3Y_MIN_SHARE'))) return 'quota_experience';
  return null;
}

var PUBLIC = {
  ineligible: 'Thank you for your interest. Based on your answers, you are not eligible for this study.',
  invalid_format: 'Please enter a valid e-mail address.',
  free_consumer_domain: 'Please use your work or institutional e-mail address, not a personal one.',
  disposable_or_relay_domain: 'Please use your work or institutional e-mail address, not a forwarding or temporary one.',
  non_personal_address: 'Please use your own work e-mail address.',
  domain_has_no_mail_server: 'We could not find a mail server for this address. Please check it.',
  already_registered: 'This address has already been used for the study.',
  too_many_attempts: 'Too many attempts with this address. Please contact the study team.',
  quota: 'Thank you for your interest. We already have enough participants with your profile.',
  quota_full: 'Thank you for your interest. The study has reached its target number of participants.',
  review: 'Thank you. Our team will review your registration and contact you by e-mail.',
  sent: 'Thank you. Please check your inbox for a confirmation link. It may take a few minutes to arrive.',
};

function handlePrescreen(body) {
  var a = body.answers || {}, meta = body.meta || {};
  var ev = evaluatePrescreen(a, meta);
  var record = { ts: new Date(), pid: '', eligible: ev.eligible, status: '', reasons: ev.reasons.join(','),
    flags: ev.flags.join(','), domain_class: '', agent_exp: ev.agentExp, policy_3y: ev.policy3y,
    seconds_total: meta.totalSeconds || '', seconds_knowledge: meta.knowledgeSeconds || '',
    answers_json: '', meta_json: JSON.stringify(meta).slice(0, 45000) };
  var copy = {};
  for (var k in a) if (k !== 'PS11') copy[k] = a[k];   // the address never enters the DATA file
  record.answers_json = JSON.stringify(copy);
  var data = dataBook();
  var testers = String(prop('TEST_EMAILS') || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
  var isTest = !!a.PS11 && EMAIL_RE.test(String(a.PS11).trim()) && testers.indexOf(normalizeEmail(a.PS11)) >= 0;
  var testNote = '';
  if (!ev.eligible && isTest) {   // test addresses see why and continue, so the whole survey can be checked
    testNote = ' [Test address: a real participant with these answers would be ineligible because of: ' + ev.reasons.join(', ') + '.]';
    ev.flags.push('test_ineligible:' + ev.reasons.join('|'));
    ev.eligible = true;
  }

  if (!ev.eligible) {
    record.status = 'ineligible';
    append(sheet(data, 'Prescreen'), record);
    return { status: 'ineligible', message: PUBLIC.ineligible };
  }
  var c = classifyEmail(a.PS11);
  if (c.status === 'reject') {
    record.status = 'email_' + c.reasons[0];
    append(sheet(data, 'Prescreen'), record);
    return { status: 'reject', reason: c.reasons[0], message: PUBLIC[c.reasons[0]] };
  }
  record.domain_class = c.domainClass;

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var csh = sheet(contactsBook(), 'Contacts');
    var all = rows(csh), key = hmacKey(normalizeEmail(a.PS11));
    if (isTest) key = key + ':test:' + randomToken().slice(0, 8);   // every test registration is a new participant
    var existing = null, pids = {};
    all.forEach(function (r) { pids[r.pid] = true; if (r.email_key === key) existing = r; });
    if (existing) {
      if (existing.status === 'verified' || existing.status === 'submitted' || existing.paid) {
        record.status = 'duplicate';
        append(sheet(data, 'Prescreen'), record);
        return { status: 'reject', reason: 'already_registered', message: PUBLIC.already_registered };
      }
      if (existing.status === 'review') return { status: 'review', message: PUBLIC.review };
      if (Number(existing.sent_count) >= num('MAX_SENDS_PER_ADDRESS'))
        return { status: 'reject', reason: 'too_many_attempts', message: PUBLIC.too_many_attempts };
      var t = issueToken(csh, existing._row, Number(existing.sent_count) + 1);
      sendVerification(a.PS11.trim(), t);
      audit(existing.pid, 'resend', '');
      return { status: 'sent', message: PUBLIC.sent };
    }

    // quota statistics over accepted registrations
    var accepted = all.filter(function (r) {   // test registrations do not count toward quotas
      return ['pending', 'review', 'verified', 'submitted'].indexOf(r.status) >= 0 && String(r.flags).indexOf('test') < 0;
    });
    var pre = {}; rows(sheet(data, 'Prescreen')).forEach(function (r) { if (r.pid) pre[r.pid] = r; });
    var stats = { total: accepted.length, byDomain: {}, industry: 0, agentExp: 0, policy3y: 0 };
    accepted.forEach(function (r) {
      stats.byDomain[r.domain] = (stats.byDomain[r.domain] || 0) + 1;
      if (r.domain_class === 'industry') stats.industry++;
      var p = pre[r.pid] || {};
      if (p.agent_exp === true || p.agent_exp === 'TRUE') stats.agentExp++;
      if (p.policy_3y === true || p.policy_3y === 'TRUE') stats.policy3y++;
    });
    var q = isTest ? null : quotaReason(stats, c.domain, c.domainClass, ev.agentExp, ev.policy3y, num('TARGET_N'));
    if (q) {
      record.status = q;
      append(sheet(data, 'Prescreen'), record);
      return { status: 'reject', reason: q, message: q === 'quota_full' ? PUBLIC.quota_full : PUBLIC.quota };
    }

    var flags = ev.flags.concat(c.flags);
    if (isTest) flags.unshift('test');
    var lc = compactLocal(c.local);
    if (!isTest && lc && all.some(function (r) {
      return r.domain === c.domain && r.local_compact === lc && String(r.flags).indexOf('test') < 0;
    })) flags.push('possible_duplicate_person');
    if (c.domainClass === 'academic') flags.push('academic_domain');
    var reviewFlags = ['role_account', 'possible_duplicate_person', 'fictitious_feature', 'fast_knowledge', 'copy_paste_attempt'];
    var needsReview = !isTest && flags.some(function (f) { return reviewFlags.indexOf(f) >= 0; });
    var pid = newPid(pids);
    append(csh, { pid: pid, email: a.PS11.trim(), email_key: key, domain: c.domain, domain_class: c.domainClass,
      local_compact: lc, status: needsReview ? 'review' : 'pending', flags: flags.join(','), sent_count: 0, created: new Date() });
    record.pid = pid;
    record.flags = flags.join(',');
    record.status = needsReview ? 'review' : 'invited';
    append(sheet(data, 'Prescreen'), record);
    if (needsReview) { audit(pid, 'review', flags.join(',')); return { status: 'review', message: PUBLIC.review }; }
    var token = issueToken(csh, csh.getLastRow(), 1);
    sendVerification(a.PS11.trim(), token);
    audit(pid, 'invited', '');
    return { status: 'sent', message: PUBLIC.sent + testNote };
  } finally {
    lock.releaseLock();
  }
}

function issueToken(csh, rowNum, sentCount) {
  var token = randomToken();
  setCells(csh, rowNum, { token_hash: sha256(token), token_expires: nowSec() + num('TOKEN_TTL_HOURS') * 3600, sent_count: sentCount });
  return token;
}

function surveyLink(token) {
  var base = prop('SITE_URL');
  if (base.slice(-1) !== '/') base += '/';
  return base + 'survey.html?t=' + token;
}

function sendVerification(to, token) {
  var hours = num('TOKEN_TTL_HOURS');
  MailApp.sendEmail({
    to: to,
    name: prop('STUDY_NAME'),
    replyTo: prop('CONTACT_EMAIL'),
    subject: 'Your link to the ' + prop('STUDY_NAME'),
    body: 'Hello,\n\nThank you for your interest in the ' + prop('STUDY_NAME') + '.\n\n' +
      'Your address is confirmed by opening the link below, which also starts the survey. Please open it on a computer ' +
      '(not a phone), when you have about 30 uninterrupted minutes. The link expires in ' + hours + ' hours and works ' +
      'until you submit the survey.\n\n' + surveyLink(token) + '\n\n' +
      'If you did not request this, ignore this message. Questions: ' + prop('CONTACT_EMAIL') + '\n',
  });
}

// ------------------------------------------------------------------ scenario assignment
function shuffle(a) {
  for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
/**
 * Plan for one participant: {tasks: [{sid, version, encounter, lineSeed}], mmOrder: [...]}.
 *  - Scenarios: the k with the lowest (times assigned / weight); ties broken at random. Exposure follows the weights.
 *  - Each chosen scenario is shown in both versions; which comes first is counterbalanced per scenario.
 *  - Task order is random, with the two versions of a scenario never adjacent.
 */
function assignPlan(existingPlans) {
  var weights = JSON.parse(prop('SCENARIO_WEIGHTS'));
  var k = num('SCENARIOS_PER_PARTICIPANT');
  var count = {}, agentFirst = {};
  Object.keys(weights).forEach(function (sid) { count[sid] = 0; agentFirst[sid] = 0; });
  existingPlans.forEach(function (plan) {
    (plan.tasks || []).forEach(function (t) {
      if (!(t.sid in count) || t.encounter !== 1) return;
      count[t.sid]++;
      if (t.version === 'agent') agentFirst[t.sid]++;
    });
  });
  var sids = shuffle(Object.keys(weights).filter(function (sid) { return Number(weights[sid]) > 0; }));
  sids.sort(function (a, b) { return count[a] / weights[a] - count[b] / weights[b]; });
  var chosen = sids.slice(0, k);
  var tasks = [];
  chosen.forEach(function (sid) {
    var regularFirst = count[sid] - agentFirst[sid];
    var first = agentFirst[sid] < regularFirst ? 'agent' : agentFirst[sid] > regularFirst ? 'regular' : (Math.random() < 0.5 ? 'agent' : 'regular');
    var second = first === 'agent' ? 'regular' : 'agent';
    var seed = Math.floor(Math.random() * 1e9);
    tasks.push({ sid: sid, version: first, encounter: 1, lineSeed: seed });
    tasks.push({ sid: sid, version: second, encounter: 2, lineSeed: seed + 1 });
  });
  for (var attempt = 0; attempt < 1000; attempt++) {
    shuffle(tasks);
    var ok = true;
    for (var i = 1; i < tasks.length; i++) if (tasks[i].sid === tasks[i - 1].sid) { ok = false; break; }
    // the first encounter of a scenario must come before the second
    var seen = {};
    tasks.forEach(function (t) { if (t.encounter === 2 && !seen[t.sid]) ok = false; seen[t.sid] = true; });
    if (ok) break;
  }
  // encounter numbers follow the final order
  var met = {};
  tasks.forEach(function (t) { t.encounter = met[t.sid] ? 2 : 1; met[t.sid] = true; });
  var mm = [];
  for (var m = 1; m <= MM_COUNT; m++) mm.push('MM' + m);
  return { tasks: tasks, mmOrder: shuffle(mm) };
}

// ------------------------------------------------------------------ sessions
function sessionByHash(sessionHash) {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('s:' + sessionHash);
  if (hit) return JSON.parse(hit);
  var sh = sheet(dataBook(), 'Sessions');
  var found = rows(sh).filter(function (r) { return r.session_hash === sessionHash; })[0];
  if (!found) return null;
  var s = { pid: found.pid, row: found._row, status: found.status };
  cache.put('s:' + sessionHash, JSON.stringify(s), 21600);
  return s;
}
function requireSession(body) {
  if (!body.session || String(body.session).length > 100) return null;
  var s = sessionByHash(sha256(String(body.session)));
  return s && s.status !== 'submitted' ? s : null;
}

function handleStart(body) {
  var token = String(body.token || '');
  if (!token || token.length > 200) return { status: 'invalid' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var csh = sheet(contactsBook(), 'Contacts');
    var th = sha256(token);
    var c = rows(csh).filter(function (r) { return r.token_hash === th; })[0];
    if (!c) return { status: 'invalid' };
    if (c.status === 'submitted') return { status: 'done' };
    if (Number(c.token_expires) < nowSec()) { audit(c.pid, 'expired', ''); return { status: 'expired' }; }
    var ssh = sheet(dataBook(), 'Sessions');
    var all = rows(ssh);
    var mine = all.filter(function (r) { return r.pid === c.pid; })[0];
    var session = randomToken();
    if (mine) {   // resume: issue a fresh session secret (the old one stops working), keep the plan
      if (mine.session_hash) CacheService.getScriptCache().remove('s:' + mine.session_hash);
      setCells(ssh, mine._row, { session_hash: sha256(session), last_seen: new Date() });
      var saved = rows(sheet(dataBook(), 'Answers')).filter(function (r) { return r.pid === c.pid; })
        .map(function (r) { return { page: r.page, answers: JSON.parse(r.answers_json || '{}') }; });
      audit(c.pid, 'resume', '');
      return { status: 'ok', session: session, pid: c.pid, plan: JSON.parse(mine.plan_json), saved: saved };
    }
    var plans = all.map(function (r) { try { return JSON.parse(r.plan_json); } catch (e) { return []; } });
    var plan = assignPlan(plans);
    append(ssh, { pid: c.pid, session_hash: sha256(session), status: 'started', plan_json: JSON.stringify(plan),
      started: new Date(), last_seen: new Date(), pages_saved: 0 });
    setCells(csh, c._row, { status: 'verified', verified: new Date() });
    audit(c.pid, 'started', '');
    return { status: 'ok', session: session, pid: c.pid, plan: plan, saved: [] };
  } finally {
    lock.releaseLock();
  }
}

function handleSave(body) {
  var s = requireSession(body);
  if (!s) return { status: 'invalid_session' };
  append(sheet(dataBook(), 'Answers'), { ts: new Date(), pid: s.pid, page: String(body.page || '').slice(0, 40),
    answers_json: JSON.stringify(body.answers || {}).slice(0, 45000), meta_json: JSON.stringify(body.meta || {}).slice(0, 45000) });
  return { status: 'ok' };
}

function handleTrace(body) {
  var s = requireSession(body);
  if (!s) return { status: 'invalid_session' };
  var events = Array.isArray(body.events) ? body.events.slice(0, 2000) : [];
  if (!events.length) return { status: 'ok' };
  var sh = sheet(dataBook(), 'Traces');
  // Sheets cells hold at most 50,000 characters, so long batches are split.
  var chunk = [], size = 0;
  function flush() {
    if (!chunk.length) return;
    append(sh, { ts: new Date(), pid: s.pid, seq_first: chunk[0].s, seq_last: chunk[chunk.length - 1].s, n: chunk.length,
      events_json: JSON.stringify(chunk) });
    chunk = []; size = 0;
  }
  events.forEach(function (e) {
    var len = JSON.stringify(e).length;
    if (len > 40000) return;
    if (size + len > 40000) flush();
    chunk.push(e); size += len;
  });
  flush();
  return { status: 'ok' };
}

function handleSubmit(body) {
  var s = requireSession(body);
  if (!s) return { status: 'invalid_session' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var summary = body.summary || {};
    var flags = [];
    var pre = rows(sheet(dataBook(), 'Prescreen')).filter(function (r) { return r.pid === s.pid; })[0];
    if (pre && String(pre.flags).split(',').indexOf('test') >= 0) flags.push('test');
    if ((summary.copyBlocked || 0) + (summary.pasteBlocked || 0) > 0) flags.push('copy_paste_attempt');
    if ((summary.awayMs || 0) > 60000) flags.push('away_over_60s');
    if ((summary.bulkInserts || 0) > 0) flags.push('bulk_text_insert');
    if (summary.canaryHit) flags.push('canary');
    if ((summary.foreignNodes || 0) > 0) flags.push('page_modified_by_extension');
    if (summary.attentionFailed) flags.push('attention_check_failed');
    if (summary.selfReportHelp) flags.push('self_reported_help');
    if ((summary.fastScenarios || 0) > 0) flags.push('fast_scenarios');
    var ssh = sheet(dataBook(), 'Sessions');
    setCells(ssh, s.row, { status: 'submitted', submitted: new Date(), summary_json: JSON.stringify(summary).slice(0, 45000),
      flags: flags.join(','), session_hash: '' });
    var csh = sheet(contactsBook(), 'Contacts');
    var c = rows(csh).filter(function (r) { return r.pid === s.pid; })[0];
    if (c) setCells(csh, c._row, { status: 'submitted', submitted: new Date(), token_hash: '' });
    CacheService.getScriptCache().remove('s:' + sha256(String(body.session)));
    audit(s.pid, 'submitted', flags.join(','));
    return { status: 'ok', code: s.pid };
  } finally {
    lock.releaseLock();
  }
}

// ------------------------------------------------------------------ web entry points
function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json({ status: 'bad_request' }); }
  if (JSON.stringify(body).length > 400000) return json({ status: 'too_large' });
  try {
    switch (body.action) {
      case 'prescreen': return json(handlePrescreen(body));
      case 'start': return json(handleStart(body));
      case 'save': return json(handleSave(body));
      case 'trace': return json(handleTrace(body));
      case 'submit': return json(handleSubmit(body));
      default: return json({ status: 'unknown_action' });
    }
  } catch (err) {
    try { audit('', 'error', String(body.action) + ': ' + String(err && err.message || err).slice(0, 300)); } catch (e2) {}
    return json({ status: 'error', message: 'Something went wrong. Please try again in a minute.' });
  }
}
function doGet() { return json({ ok: true, study: prop('STUDY_NAME') }); }

// ------------------------------------------------------------------ researcher functions (run from the editor or the menu)
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Study')
    .addItem('1. Setup (run once)', 'setup')
    .addItem('Approve a flagged registration…', 'menuApprove')
    .addItem('Mark a participant paid…', 'menuMarkPaid')
    .addItem('Delete e-mail addresses of paid participants', 'purgePaid')
    .addToUi();
}

function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', randomToken() + randomToken());
  if (!prop('DATA_SPREADSHEET_ID')) props.setProperty('DATA_SPREADSHEET_ID', SpreadsheetApp.getActiveSpreadsheet().getId());
  if (!prop('CONTACTS_SPREADSHEET_ID')) {
    var cb = SpreadsheetApp.create(prop('STUDY_NAME') + ' — CONTACTS (restricted)');
    props.setProperty('CONTACTS_SPREADSHEET_ID', cb.getId());
  }
  ['Prescreen', 'Sessions', 'Answers', 'Traces', 'Audit'].forEach(function (n) { sheet(dataBook(), n); });
  sheet(contactsBook(), 'Contacts');
  var first = dataBook().getSheetByName('Sheet1');
  if (first && dataBook().getSheets().length > 1) dataBook().deleteSheet(first);
  return 'Setup complete. Contacts file: ' + contactsBook().getUrl();
}

/** Approves a registration held for review and sends its link. */
function approveReview(pid) {
  var csh = sheet(contactsBook(), 'Contacts');
  var c = rows(csh).filter(function (r) { return r.pid === pid && r.status === 'review'; })[0];
  if (!c) return 'No registration under review with ID ' + pid;
  setCells(csh, c._row, { status: 'pending' });
  var token = issueToken(csh, c._row, Number(c.sent_count) + 1);
  sendVerification(c.email, token);
  audit(pid, 'approve_review', '');
  return 'Link sent for ' + pid;
}
function markPaid(pid) {
  var csh = sheet(contactsBook(), 'Contacts');
  var c = rows(csh).filter(function (r) { return r.pid === pid; })[0];
  if (!c) return 'Unknown ID ' + pid;
  setCells(csh, c._row, { paid: new Date() });
  audit(pid, 'paid', '');
  return pid + ' marked paid';
}
/** Deletes stored addresses of paid participants; the keyed hash stays so the address cannot register again. */
function purgePaid() {
  var csh = sheet(contactsBook(), 'Contacts');
  var n = 0;
  rows(csh).forEach(function (r) {
    if (r.paid && r.email) { setCells(csh, r._row, { email: '', local_compact: '', purged: new Date() }); n++; }
  });
  audit('', 'purge', String(n));
  return n + ' addresses deleted';
}
function menuApprove() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Participant ID to approve');
  if (r.getSelectedButton() === ui.Button.OK) ui.alert(approveReview(r.getResponseText().trim()));
}
function menuMarkPaid() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Participant ID paid');
  if (r.getSelectedButton() === ui.Button.OK) ui.alert(markPaid(r.getResponseText().trim()));
}
