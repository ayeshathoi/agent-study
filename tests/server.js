// Local test server: serves docs/ and runs backend/Code.gs (with mocked Google services) at /exec.
// Usage: node tests/server.js [port]   then open http://localhost:8080/
// Verification e-mails are printed to the console and listed at /_mail. Data tables at /_data.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { load } = require("./mock_gas");

const port = Number(process.argv[2] || 8080);
const root = path.join(__dirname, "..", "docs");
const g = load({ props: { SITE_URL: `http://localhost:${port}/`, CHECK_MX: "true" } });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };

http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/exec") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const out = g.ctx.doPost({ postData: { contents: body } }).content;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(out);
    });
    return;
  }
  if (url.pathname === "/_mail") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(g.mail)); }
  if (url.pathname === "/_data") {
    const out = {};
    ["Prescreen", "Sessions", "Answers", "Traces", "Audit"].forEach((n) => (out[n] = g.table(g.dataId, n)));
    out.Contacts = g.table(g.contactsId(), "Contacts");
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(out));
  }
  let file = path.normalize(path.join(root, url.pathname === "/" ? "index.html" : url.pathname));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("not found"); }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`Study site on http://localhost:${port}/`));

const origSend = g.ctx.MailApp.sendEmail;
g.ctx.MailApp.sendEmail = (m) => { origSend(m); console.log("[mail to " + m.to + "]", /https?:\S+/.exec(m.body)[0]); };
