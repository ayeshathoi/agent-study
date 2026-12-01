// DEMO MODE ONLY. Runs backend/Code.gs (copied to demo/Code.gs.js) inside the browser, with Google services
// replaced by in-memory stand-ins saved to localStorage. Used while config.js has no real backend URL, so the
// public site can be tried end to end. Nothing leaves the visitor's browser in demo mode.
(function () {
  const STORE = "study_demo_v2";

  // ---- synchronous SHA-256 / HMAC-SHA-256 (Apps Script's Utilities are synchronous) --------------------------
  const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
    0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb,
    0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f,
    0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function sha256Bytes(bytes) {
    const l = bytes.length, withPad = ((l + 9 + 63) >> 6) << 6;
    const m = new Uint8Array(withPad); m.set(bytes); m[l] = 0x80;
    const dv = new DataView(m.buffer);
    dv.setUint32(withPad - 4, (l * 8) >>> 0); dv.setUint32(withPad - 8, Math.floor((l * 8) / 2 ** 32));
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < withPad; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i++) new DataView(out.buffer).setUint32(i * 4, H[i]);
    return out;
  }
  const enc = (s) => new TextEncoder().encode(String(s));
  function hmac(key, msg) {
    let k = enc(key);
    if (k.length > 64) k = sha256Bytes(k);
    const kp = new Uint8Array(64); kp.set(k);
    const ip = kp.map((b) => b ^ 0x36), op = kp.map((b) => b ^ 0x5c), m = enc(msg);
    const inner = new Uint8Array(64 + m.length); inner.set(ip); inner.set(m, 64);
    const ih = sha256Bytes(inner);
    const outer = new Uint8Array(96); outer.set(op); outer.set(ih, 64);
    return sha256Bytes(outer);
  }
  const signed = (u8) => Array.from(u8, (b) => (b > 127 ? b - 256 : b));

  // ---- spreadsheets in localStorage ------------------------------------------------------------------------
  let db;
  try { db = JSON.parse(localStorage.getItem(STORE) || "null"); } catch (e) { db = null; }
  db = db || { props: {}, books: {}, mail: [] };
  const persist = () => { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch (e) { /* storage full or blocked */ } };

  function sheetApi(book, name) {
    const data = book.sheets[name];
    const sh = {
      getName: () => name,
      appendRow: (row) => { data.push(row.map((v) => (v instanceof Date ? v.toISOString() : v))); return sh; },
      setFrozenRows: () => sh,
      getLastRow: () => data.length,
      deleteRow: (r) => { data.splice(r - 1, 1); return sh; },
      getLastColumn: () => (data[0] || []).length,
      getDataRange: () => ({ getValues: () => data.map((r) => r.slice()) }),
      getRange: (r, c, nr, nc) => ({
        getValues: () => data.slice(r - 1, r - 1 + (nr || 1)).map((row) => row.slice(c - 1, c - 1 + (nc || 1))),
        setValue: (v) => { while (data[r - 1].length < c) data[r - 1].push(""); data[r - 1][c - 1] = v instanceof Date ? v.toISOString() : v; },
      }),
    };
    return sh;
  }
  function bookApi(id) {
    const book = db.books[id];
    return {
      getId: () => id, getUrl: () => "demo:" + id,
      getSheetByName: (n) => (book.sheets[n] ? sheetApi(book, n) : null),
      insertSheet: (n) => { book.sheets[n] = []; return sheetApi(book, n); },
      getSheets: () => Object.keys(book.sheets).map((n) => sheetApi(book, n)),
      deleteSheet: (s) => { delete book.sheets[s.getName()]; },
    };
  }
  if (!db.books.DATA) db.books.DATA = { sheets: { Sheet1: [] } };
  if (!db.books.CONTACTS) db.books.CONTACTS = { sheets: { Sheet1: [] } };
  db.props.DATA_SPREADSHEET_ID = "DATA";
  db.props.CONTACTS_SPREADSHEET_ID = "CONTACTS";

  const cache = {};
  const services = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in db.props ? db.props[k] : null), setProperty: (k, v) => { db.props[k] = String(v); } }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => bookApi("DATA"),
      openById: (id) => bookApi(id),
      create: () => { db.books.CONTACTS = db.books.CONTACTS || { sheets: { Sheet1: [] } }; return bookApi("CONTACTS"); },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
      computeDigest: (alg, s) => signed(sha256Bytes(enc(s))),
      computeHmacSha256Signature: (v, k) => signed(hmac(k, v)),
      getUuid: () => crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""),
    },
    MailApp: { sendEmail: (m) => db.mail.push({ to: m.to, subject: m.subject, body: m.body, at: new Date().toISOString() }) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '{"Status":0,"Answer":[{"data":"mx"}]}' }) },
  };

  let backend = null;
  function load() {
    if (backend) return backend;
    const code = window.DEMO_CODE_GS;
    const names = Object.keys(services);
    // eslint-disable-next-line no-new-func
    backend = new Function(...names, code + "\nreturn { doPost: doPost, setup: setup };")(...names.map((n) => services[n]));
    db.props.SITE_URL = location.href.replace(/[^/]*([?#].*)?$/, "");
    db.props.CHECK_MX = "false";
    backend.setup();
    persist();
    return backend;
  }

  window.DEMO_BACKEND = {
    store: STORE,
    call(action, payload) {
      const out = load().doPost({ postData: { contents: JSON.stringify(Object.assign({ action }, payload)) } });
      persist();
      const res = JSON.parse(out.content);
      // In demo mode the "e-mail" is shown on screen instead of being sent.
      if (action === "prescreen" && res.status === "sent") {
        const last = db.mail[db.mail.length - 1];
        res.demoLink = /https?:\S+/.exec(last.body)[0];
      }
      return res;
    },
    data() {
      const table = (book, name) => {
        const v = (db.books[book] && db.books[book].sheets[name]) || [];
        return v.slice(1).map((r) => Object.fromEntries(v[0].map((h, i) => [h, r[i]])));
      };
      const out = { mail: db.mail };
      ["Prescreen", "Sessions", "Answers", "Traces", "Audit"].forEach((n) => (out[n] = table("DATA", n)));
      out.Contacts = table("CONTACTS", "Contacts");
      return out;
    },
    reset() { localStorage.removeItem(STORE); sessionStorage.removeItem("study_t"); },
  };
})();
