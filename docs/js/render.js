// Renders question items and collects answers. Every choice is logged through TRACE.
(function () {
  const T = window.TRACE;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, "_");

  function shuffled(a) {
    const b = a.slice();
    for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; }
    return b;
  }

  // item -> HTML. Options may be [label] or [{value, html}].
  function itemHTML(item) {
    const qtext = item.html || /<code>|<b>/.test(item.q) ? item.q : esc(item.q);
    let opts = (item.options || []).map((o) => (typeof o === "string" ? { value: o, html: esc(o) } : o));
    if (item.shuffle) {
      const fixed = opts.filter((o) => (item.exclusive || []).includes(o.value));
      opts = shuffled(opts.filter((o) => !fixed.includes(o))).concat(fixed);
    }
    let body = "";
    const name = item.id;
    if (item.type === "radio" || item.type === "checkbox") {
      const t = item.type;
      body = `<div class="opts">` + opts.map((o, i) =>
        `<label class="opt" data-hover="${esc(name)}:${esc(o.value)}"><input type="${t}" name="${esc(name)}" value="${esc(o.value)}" id="${esc(name)}_${i}"> <span>${o.html}</span></label>`).join("") + `</div>`;
      if (item.other) body += `<input type="text" class="other" id="${esc(name)}_other" placeholder="Please specify" hidden maxlength="100">`;
    } else if (item.type === "select") {
      body = `<select name="${esc(name)}" id="${esc(name)}"><option value="">Select…</option>` +
        opts.map((o) => `<option value="${esc(o.value)}">${o.html}</option>`).join("") + `</select>`;
    } else if (item.type === "email") {
      body = `<input type="email" id="${esc(name)}" name="${esc(name)}" autocomplete="email" maxlength="254" spellcheck="false">`;
    } else if (item.type === "text") {
      body = `<textarea id="${esc(name)}" name="${esc(name)}" rows="4" maxlength="3000" spellcheck="true"></textarea>`;
    } else if (item.type === "scale" || item.type === "likert") {
      const labels = item.labels || [1, 2, 3, 4, 5].map(String);
      body = `<div class="scale">` + labels.map((l, i) => {
        const v = item.labels ? l : String(i + 1);
        const cap = item.labels ? esc(l) : `${i + 1}${i === 0 ? `<small>${esc(item.lo)}</small>` : ""}${i === 4 ? `<small>${esc(item.hi)}</small>` : ""}`;
        return `<label class="pt"><input type="radio" name="${esc(name)}" value="${esc(v)}" id="${esc(name)}_${i}"><span>${cap}</span></label>`;
      }).join("") + `</div>`;
    } else if (item.type === "rank") {
      body = `<div class="rank">` + Array.from({ length: item.pick }, (_, k) =>
        `<label>${k + 1}. <select id="${esc(name)}_${k}" data-rank="${esc(name)}"><option value="">Select…</option>` +
        opts.map((o) => `<option value="${esc(o.value)}">${o.html}</option>`).join("") + `</select></label>`).join("") + `</div>`;
    }
    const help = item.help ? `<p class="help">${esc(item.help)}</p>` : "";
    return `<fieldset class="item" data-item="${esc(name)}" id="item_${slug(name)}"${item.showIf ? " hidden" : ""}>
      <legend>${qtext}</legend>${help}${body}<p class="err" hidden></p></fieldset>`;
  }

  // Wires logging, exclusive options, "other" boxes and showIf for the items inside root.
  function wire(root, items) {
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    root.addEventListener("change", (ev) => {
      const el = ev.target;
      const fs = el.closest("[data-item]");
      if (!fs) return;
      const id = fs.dataset.item, item = byId[id];
      if (!item) return;
      if (el.type === "checkbox" && el.checked && item.exclusive) {
        const excl = item.exclusive.includes(el.value);
        fs.querySelectorAll("input[type=checkbox]").forEach((c) => {
          if (c !== el && (excl || item.exclusive.includes(c.value))) c.checked = false;
        });
      }
      if (item.other) fs.querySelector(".other").hidden = value(fs, item) !== "Other";
      if (el.type !== "text" && el.tagName !== "TEXTAREA" && el.type !== "email")
        T.log("choice", { item: id, v: value(fs, item), on: el.type === "checkbox" ? el.checked : undefined });
      fs.querySelector(".err").hidden = true;
      applyShowIf(root, items);
    });
    T.watchHover(root);
  }

  function value(fs, item) {
    if (item.type === "checkbox") return [...fs.querySelectorAll("input:checked")].map((c) => c.value);
    if (item.type === "radio" || item.type === "scale" || item.type === "likert") {
      const c = fs.querySelector("input:checked"); return c ? c.value : null;
    }
    if (item.type === "rank") return [...fs.querySelectorAll("select")].map((s) => s.value).filter(Boolean);
    const el = fs.querySelector("select, input, textarea");
    return el ? el.value.trim() : null;
  }

  function visible(fs) { return !fs.hidden; }

  function applyShowIf(root, items) {
    const answers = collect(root, items, true);
    items.filter((i) => i.showIf).forEach((i) => {
      const fs = root.querySelector(`[data-item="${i.id}"]`);
      const ok = Object.entries(i.showIf).every(([k, v]) => (Array.isArray(v) ? v.includes(answers[k]) : answers[k] === v));
      if (fs.hidden === ok) { fs.hidden = !ok; T.log("show_if", { item: i.id, shown: ok }); }
    });
  }

  function collect(root, items, raw) {
    const out = {};
    items.forEach((item) => {
      const fs = root.querySelector(`[data-item="${item.id}"]`);
      if (!fs || (!raw && !visible(fs))) return;
      out[item.id] = value(fs, item);
      if (item.other && out[item.id] === "Other") out[item.id + "_other"] = fs.querySelector(".other").value.trim();
    });
    return out;
  }

  // Returns true when every visible required item has an answer; marks the missing ones.
  function validate(root, items) {
    let ok = true, first = null;
    items.forEach((item) => {
      const fs = root.querySelector(`[data-item="${item.id}"]`);
      if (!fs || !visible(fs)) return;
      const v = value(fs, item);
      const optional = item.type === "text" && !item.required;
      let msg = "";
      if (!optional && (v === null || v === "" || (Array.isArray(v) && v.length === 0))) msg = "Please answer this question.";
      if (item.type === "rank" && Array.isArray(v) && v.length && (v.length < item.pick || new Set(v).size !== v.length))
        msg = `Please choose ${item.pick} different sources.`;
      if (item.minChars && typeof v === "string" && v && v.length < item.minChars) msg = "Please write at least one full sentence.";
      if (item.type === "email" && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) msg = "Please enter a valid e-mail address.";
      const err = fs.querySelector(".err");
      err.textContent = msg; err.hidden = !msg;
      if (msg) { ok = false; first = first || fs; }
    });
    if (first) { first.scrollIntoView({ behavior: "smooth", block: "center" }); T.log("validation_error"); }
    return ok;
  }

  window.RENDER = { itemHTML, wire, collect, validate, esc, shuffled, applyShowIf };
})();
