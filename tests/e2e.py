"""End-to-end browser test: prescreener -> e-mail link -> full survey -> debrief, then checks stored data.

Run:  node tests/server.js 8765 &   python3 tests/e2e.py http://localhost:8765 /tmp
Browser: BROWSER=chrome (default) or BROWSER=firefox; set FIREFOX_PATH / CHROME_PATH to the executable.
"""
import json
import os
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765"
SHOTS = sys.argv[2] if len(sys.argv) > 2 else "/tmp"


def get(path):
    return json.loads(urllib.request.urlopen(BASE + path).read())


def next_page(page):
    """Clicks Next and waits until the survey has rendered a different page."""
    before = page.get_attribute("#app", "data-page")
    page.click("#next")
    page.wait_for_function("b => document.querySelector('#app').dataset.page !== b || document.querySelector('.code-box')", arg=before)


def pick_radio(page, item, value):
    page.locator(f'[data-item="{item}"] input[value="{value}"]').check()


def answer_visible(page, overrides):
    """Answers every visible question on the page: first option unless overridden; text is typed key by key."""
    done = set()
    while True:
        items = [i for i in page.eval_on_selector_all("#app fieldset.item:not([hidden])", "els => els.map(e => e.dataset.item)")
                 if i not in done and not i.endswith(".T1")]   # the policy editor is filled by the test itself
        if not items:
            return
        done.update(items)
        _answer(page, items, overrides)


def _answer(page, items, overrides):
    for item in items:
        fs = page.locator(f'[data-item="{item}"]')
        if item in overrides:
            v = overrides[item]
            if fs.locator("textarea, input[type=email]").count():
                fs.locator("textarea, input[type=email]").first.click()
                page.keyboard.type(v, delay=5)
            elif fs.locator("select").count():
                fs.locator("select").first.select_option(v)
            else:
                fs.locator(f'input[value="{v}"]').check()
            continue
        if fs.locator("select[data-rank]").count():
            opts = fs.locator("select").first.locator("option").all_inner_texts()[1:4]
            for k, o in enumerate(opts):
                fs.locator("select").nth(k).select_option(label=o)
        elif fs.locator("select").count():
            fs.locator("select").first.select_option(index=1)
        elif fs.locator("textarea").count():
            fs.locator("textarea").click()
            page.keyboard.type("Typed answer for testing.", delay=5)
        else:
            fs.locator("input").first.check()


def main():
    with sync_playwright() as p:
        if os.environ.get("BROWSER", "chrome") == "firefox":
            # stock Firefox through WebDriver BiDi
            browser = p.firefox.launch(executable_path=os.environ.get("FIREFOX_PATH", "firefox"), channel="moz-firefox")
        else:
            browser = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH", "/usr/bin/google-chrome"), args=["--no-sandbox"])
        print("browser:", browser.browser_type.name, browser.version)
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        # ---------------- prescreener
        page.goto(BASE + "/")
        page.click("#go")
        answer_visible(page, {"PS1": "Yes", "PS4": "About weekly", "PS5": "AWS"})
        page.locator('[data-item="PS5"] input[value="Google Cloud"]').check()
        page.click("#next")
        # PS5a offers only the platforms selected in PS5
        offered = page.eval_on_selector_all('[data-item="PS5a"] input', "els => els.map(e => e.value)")
        assert offered == ["AWS", "Google Cloud"], offered
        answer_visible(page, {"PS5a": "AWS", "PS6": "dana@acme-corp.com", "PS7": "Yes"})
        page.screenshot(path=f"{SHOTS}/shot_prescreen.png", full_page=True)
        page.click("#next")
        page.wait_for_selector("text=Check your e-mail")
        mail = get("/_mail")
        assert len(mail) == 1, mail
        link = [w for w in mail[0]["body"].split() if "survey.html?t=" in w][0]

        # ---------------- survey
        page.goto(link)
        page.wait_for_selector("text=Consent document")
        assert "t=" not in page.url, "token must be removed from the address bar"
        answer_visible(page, {})
        next_page(page)
        answer_visible(page, {"ATT": "Somewhat disagree"})
        next_page(page)
        pick_radio(page, "D1", "Regular")
        page.click("#next")
        page.wait_for_selector("text=That is not correct")
        pick_radio(page, "D1", "Agent-based")
        next_page(page)

        for k in range(8):
            page.wait_for_selector(f"text=Task {k + 1} of 8")
            sid = page.eval_on_selector("textarea.policy-editor", "e => e.id.split('.')[0]")
            ed = page.locator("textarea.policy-editor")
            if k == 0:
                # copy and paste attempts are blocked and logged
                page.evaluate("""() => {
                  const dt = new DataTransfer(); dt.setData('text/plain', 'pasted AI answer');
                  document.querySelector('textarea.policy-editor').dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
                  document.querySelector('.scenario p').dispatchEvent(new ClipboardEvent('copy', {bubbles: true, cancelable: true}));
                }""")
                assert "pasted" not in ed.input_value()
                # leaving the page for more than 10 s triggers the reminder
                page.evaluate("() => window.dispatchEvent(new Event('blur'))")
                time.sleep(10.5)
                page.evaluate("() => window.dispatchEvent(new Event('focus'))")
                page.wait_for_selector("text=Welcome back")
                page.click(".away button")
                assert page.eval_on_selector(".canary", "e => e.getBoundingClientRect().width") <= 1
                # an untouched template is refused; invalid JSON gives one warning
                answer_visible(page, {f"{sid}.T2": "Only what the job needs.", f"{sid}.T3": "Reject"})
                page.click("#next")
                page.wait_for_selector("text=Please write your policy in the editor")
                ed.click()
                page.keyboard.press("ControlOrMeta+a")
                page.keyboard.type('{"Statement": [', delay=3)
                page.click("#next")
                page.wait_for_selector("text=press Next again to continue anyway")
            ed.click()
            page.keyboard.press("ControlOrMeta+a")
            head = '{"Version": "2012-10-17", '
            if k == 2:   # text inserted in one step (as by an extension or another program) is detected
                page.keyboard.insert_text(head)
            else:
                page.keyboard.type(head, delay=2)
            page.keyboard.type('"Statement": [{"Effect": "Allow", "Action": ["s3:GetObject"], "Resource": ["arn:aws:s3:::x/*"]}]}', delay=2)
            if k == 0:
                page.screenshot(path=f"{SHOTS}/shot_task.png", full_page=True)
            if k != 0:
                text = "Least privilege for the job." + (" quartzline" if k == 1 else "")
                answer_visible(page, {f"{sid}.T2": text, f"{sid}.T3": "Reject"})
            next_page(page)

        for block in range(8):   # 4 mental model pages + 4 closing pages
            answer_visible(page, {"ML1": "Yes", "AW1": "Yes, several", "E1": "No"})
            if block == 0:
                page.screenshot(path=f"{SHOTS}/shot_mm.png", full_page=True)
            next_page(page)
        page.wait_for_selector("text=Your participant code is")
        page.screenshot(path=f"{SHOTS}/shot_debrief.png", full_page=True)
        code = page.inner_text(".code-box")
        assert page.is_visible("text=What we did not tell you at the start")
        page.click("#agree")
        page.wait_for_selector("text=Your answers have been submitted")
        time.sleep(0.5)
        browser.close()

    # ---------------- stored data
    d = get("/_data")
    assert not errors, errors
    sess = d["Sessions"][0]
    assert sess["status"] == "submitted" and sess["pid"] == code and sess["decision"] == "agreed", sess
    flags = sess["flags"].split(",")
    for f in ("copy_paste_attempt", "canary", "fast_scenarios", "bulk_text_insert"):
        assert f in flags, (f, flags)
    assert "attention_check_failed" not in flags and "self_reported_help" not in flags, flags
    pages = [a["page"] for a in d["Answers"]]
    assert len(pages) == 3 + 8 + 4 + 4, pages
    tasks = [(json.loads(a["answers_json"]), json.loads(a["meta_json"])) for a in d["Answers"] if a["page"].startswith("t")]
    assert all(set(x) >= {"T1", "T1_valid", "T2", "T3", "T4"} for x, m in tasks), tasks[0]
    assert all(x["T1_valid"] for x, m in tasks)   # task 1 was fixed after the invalid-JSON warning
    assert sorted(m["version"] for x, m in tasks).count("agent") == 4
    mm = {}
    for a in d["Answers"]:
        if a["page"].startswith("mm"):
            mm.update(json.loads(a["answers_json"]))
    assert len(mm) == 18 and all(len(v) >= 15 for v in mm.values()), mm
    events = [e for t in d["Traces"] for e in json.loads(t["events_json"])]
    kinds = {e["e"] for e in events}
    assert "page_modified_by_extension" not in flags, flags
    for k in ("page_enter", "page_leave", "choice", "paste_blocked", "copy_blocked", "away_start", "away_end",
              "away_warning_shown", "field_summary", "definition_attempt", "policy_snapshot", "policy_invalid_warning"):
        assert k in kinds, (k, sorted(kinds))
    typed = [e for e in events if e["e"] == "field_summary" and e["d"]["keys"] > 0]
    assert typed and sum(e["d"]["bulk"] for e in typed) == 1, typed
    assert not any("pasted AI answer" in json.dumps(e) for e in events), "pasted text must not be stored"
    assert not any("dana@" in json.dumps(r) for r in d["Prescreen"] + d["Answers"] + d["Traces"] + d["Sessions"])
    print(f"e2e ok: code {code}, {len(events)} trace events, {len(pages)} pages saved, flags {flags}")


if __name__ == "__main__":
    main()
