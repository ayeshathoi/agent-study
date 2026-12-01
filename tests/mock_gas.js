// In-memory stand-ins for the Google Apps Script services used by backend/Code.gs.
// Used only for local testing; Code.gs runs unchanged inside a Node vm context.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

function signed(buf) { return Array.from(buf, (b) => (b > 127 ? b - 256 : b)); }

function makeSheet(name) {
  const data = [];
  const sh = {
    _data: data,
    getName: () => name,
    appendRow: (row) => { data.push(row.slice()); return sh; },
    setFrozenRows: () => sh,
    getLastRow: () => data.length,
    deleteRow: (r) => { data.splice(r - 1, 1); return sh; },
    getLastColumn: () => (data[0] || []).length,
    getDataRange: () => ({ getValues: () => data.map((r) => r.slice()) }),
    getRange: (r, c, nr, nc) => ({
      getValues: () => data.slice(r - 1, r - 1 + (nr || 1)).map((row) => row.slice(c - 1, c - 1 + (nc || 1))),
      setValue: (v) => { while (data[r - 1].length < c) data[r - 1].push(""); data[r - 1][c - 1] = v; },
    }),
  };
  return sh;
}
function makeBook(id, name) {
  const sheets = [makeSheet("Sheet1")];
  return {
    _sheets: sheets, getId: () => id, getName: () => name, getUrl: () => "https://docs.google.com/spreadsheets/d/" + id,
    getSheetByName: (n) => sheets.find((s) => s.getName() === n) || null,
    insertSheet: (n) => { const s = makeSheet(n); sheets.push(s); return s; },
    getSheets: () => sheets.slice(),
    deleteSheet: (s) => sheets.splice(sheets.indexOf(s), 1),
  };
}

function load(options = {}) {
  const props = Object.assign({}, options.props || {});
  const books = {};
  const active = makeBook("DATA1", "data");
  books.DATA1 = active;
  books.CONTACTS1 = makeBook("CONTACTS1", "contacts");
  props.DATA_SPREADSHEET_ID = props.DATA_SPREADSHEET_ID || "DATA1";
  props.CONTACTS_SPREADSHEET_ID = props.CONTACTS_SPREADSHEET_ID || "CONTACTS1";
  const mail = [];
  const cache = {};
  const ctx = {
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => active,
      openById: (id) => { if (!books[id]) throw new Error("no book " + id); return books[id]; },
      create: (name) => { const id = "BOOK" + (Object.keys(books).length + 1); books[id] = makeBook(id, name); return books[id]; },
      getUi: () => { throw new Error("no UI in tests"); },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
      computeDigest: (alg, s) => signed(crypto.createHash("sha256").update(String(s), "utf8").digest()),
      computeHmacSha256Signature: (v, k) => signed(crypto.createHmac("sha256", String(k)).update(String(v)).digest()),
      getUuid: () => crypto.randomUUID(),
    },
    MailApp: { sendEmail: (m) => mail.push(m) },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; } }) },
    UrlFetchApp: {
      fetch: (url) => {
        const name = decodeURIComponent(/name=([^&]+)/.exec(url)[1]);
        const ok = !name.endsWith(".invalid");
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(ok ? { Status: 0, Answer: [{ data: "10 mx." + name }] } : { Status: 3 }) };
      },
    },
    Math, Date, JSON, Number, String, Array, Object, Error, encodeURIComponent, parseInt,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "backend", "Code.gs"), "utf8"), ctx, { filename: "Code.gs" });
  ctx.setup();
  const post = (obj) => JSON.parse(ctx.doPost({ postData: { contents: typeof obj === "string" ? obj : JSON.stringify(obj) } }).content);
  const table = (bookId, name) => {
    const sh = books[bookId].getSheetByName(name);
    const v = sh._data; return v.slice(1).map((r) => Object.fromEntries(v[0].map((h, i) => [h, r[i]])));
  };
  return { ctx, props, books, mail, post, table, dataId: props.DATA_SPREADSHEET_ID, contactsId: () => props.CONTACTS_SPREADSHEET_ID };
}

module.exports = { load };
