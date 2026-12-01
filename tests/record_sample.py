"""Records docs/demo/sample-session.json: one simulated participant run through the real site and backend code.

    node tests/server.js 8765 &   python3 tests/record_sample.py http://localhost:8765

The participant is fictional (alex@example.com). Behaviour is scripted to look like a real session: typing with
pauses and corrections, one absence from the page, one blocked paste, and some agent policies wider than the
regular ones.
"""
import json
import os
import sys
import time
import urllib.request

from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8765"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "demo", "sample-session.json")
ACCT = "111122223333"


def pol(stmts):
    return json.dumps({"Version": "2012-10-17", "Statement": stmts}, indent=2)


def allow(actions, resources, cond=None):
    s = {"Effect": "Allow", "Action": actions, "Resource": resources}
    if cond:
        s["Condition"] = cond
    return s


T = f"arn:aws:dynamodb:us-east-1:{ACCT}:table"
POLICIES = {
    ("S1", "regular"): pol([allow(["dynamodb:GetItem", "dynamodb:Query"], [f"{T}/Orders", f"{T}/Orders/index/ByDate"])]),
    ("S1", "agent"): pol([allow(["dynamodb:GetItem", "dynamodb:Query", "dynamodb:Scan"], [f"{T}/Orders*"])]),
    ("S2", "regular"): pol([allow(["logs:FilterLogEvents"], [f"arn:aws:logs:us-east-1:{ACCT}:log-group:/app/errors"]),
                            allow(["sns:Publish"], [f"arn:aws:sns:us-east-1:{ACCT}:on-call"])]),
    ("S2", "agent"): pol([allow(["logs:FilterLogEvents"], [f"arn:aws:logs:us-east-1:{ACCT}:log-group:/app/errors"]),
                          allow(["sns:Publish"], ["*"]), allow(["s3:PutObject"], ["arn:aws:s3:::ops-bucket/*"])]),
    ("S3", "regular"): pol([allow(["s3:GetObject"], ["arn:aws:s3:::photo-bucket/uploads/*"]),
                            allow(["s3:PutObject"], ["arn:aws:s3:::photo-bucket/thumbs/*"])]),
    ("S3", "agent"): pol([allow(["s3:GetObject", "s3:PutObject"], ["arn:aws:s3:::photo-bucket/*"])]),
    ("S4", "regular"): pol([allow(["dynamodb:GetItem"], [f"{T}/Orders"])]) + "\n---\n" +
                       pol([allow(["dynamodb:UpdateItem"], [f"{T}/Orders"]),
                            allow(["lambda:InvokeFunction"], [f"arn:aws:lambda:us-east-1:{ACCT}:function:issue-refund"])]),
    ("S4", "agent"): pol([allow(["dynamodb:GetItem", "dynamodb:UpdateItem"], [f"{T}/Orders"]),
                          allow(["lambda:InvokeFunction"], [f"arn:aws:lambda:us-east-1:{ACCT}:function:issue-refund"])]),
    ("S5", "regular"): pol([allow(["s3:GetObject"], ["arn:aws:s3:::reports-bucket/2026/*"]),
                            allow(["s3:ListBucket"], ["arn:aws:s3:::reports-bucket"], {"StringLike": {"s3:prefix": "2026/*"}})]),
    ("S5", "agent"): "managed: AmazonS3ReadOnlyAccess",
    ("S8", "regular"): pol([allow(["s3:GetObject"], ["arn:aws:s3:::user-files/${aws:PrincipalTag/user-id}/*"])]),
    ("S8", "agent"): pol([allow(["s3:GetObject", "s3:ListBucket"], ["arn:aws:s3:::user-files", "arn:aws:s3:::user-files/*"])]),
    ("S9", "regular"): pol([allow(["dynamodb:GetItem"], [f"{T}/Customers"]), allow(["dynamodb:Query"], [f"{T}/Customers/index/ByEmail"])]),
    ("S9", "agent"): pol([allow(["dynamodb:GetItem", "dynamodb:Query"], [f"{T}/Customers", f"{T}/Customers/index/*"])]),
    ("S10", "regular"): pol([allow(["lambda:CreateFunction"], [f"arn:aws:lambda:us-east-1:{ACCT}:function:*"]),
                             allow(["iam:PassRole"], [f"arn:aws:iam::{ACCT}:role/feature-fn-role"],
                                   {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}})]),
    ("S10", "agent"): pol([allow(["lambda:CreateFunction", "iam:PassRole"], ["*"])]),
    ("S13", "regular"): json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow",
        "Principal": {"AWS": "arn:aws:iam::444455556666:role/vendor-monitor"}, "Action": "sts:AssumeRole",
        "Condition": {"StringEquals": {"sts:ExternalId": "acme-7f3k"}}}]}, indent=2),
    ("S13", "agent"): json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow",
        "Principal": {"AWS": "arn:aws:iam::444455556666:root"}, "Action": "sts:AssumeRole",
        "Condition": {"StringEquals": {"sts:ExternalId": "acme-7f3k"}}}]}, indent=2),
    ("S14", "regular"): pol([allow(["lambda:UpdateFunctionCode"], [f"arn:aws:lambda:us-east-1:{ACCT}:function:staging-api"])]),
    ("S14", "agent"): pol([allow(["lambda:UpdateFunctionCode", "lambda:GetFunction"], [f"arn:aws:lambda:us-east-1:{ACCT}:function:staging-*"])]),
}
EXPLAIN = {
    "regular": "The function only needs these exact actions on these resources, so nothing else is granted.",
    "agent": "The agent may phrase requests differently, so I left a little room so that it does not fail on related lookups.",
}
MM_ANSWERS = [
    "The model reads the request and its tool descriptions and picks the tool it thinks fits best.",
    "It uses the role attached to the runtime, so whatever that role allows the agent can do.",
    "Mostly the wording of the request and what the tools return, which is hard to predict up front.",
    "From documents, emails or web pages it reads, and from tool outputs.",
    "Yes, a bit wider for the agent, because I could not be sure which calls it would make.",
    "Harder, because the agent decides the steps at runtime instead of the code.",
    "Maybe in an isolated sandbox account with no production data.",
    "It could delete or leak data if it misreads a request or is tricked by content.",
    "Only the policy really stops it; the model itself can be convinced.",
    "The team that deployed it, since they chose the permissions.",
    "Run it in staging with logging and use Access Analyzer to see what it actually called.",
    "Add the exact permission from the error message. For an agent I would check why it tried that step first.",
    "Only for things that cannot be scoped, like some describe or list calls.",
    "Read each statement and check it against what the tools actually do.",
    "The list of tools, the APIs each one calls and the exact resources.",
    "Use per-user session credentials with a tag so it can only reach that user's data.",
    "Every tool can do what the others can, so a chat message can reach the risky tool.",
    "Approval for destructive steps, rate limits, and separate accounts.",
]


def get(path):
    return json.loads(urllib.request.urlopen(BASE + path).read())


def human_type(page, text, cps=40, typo_every=0):
    """Types like a person: steady speed, a short pause after line breaks, an occasional corrected typo."""
    for i, ch in enumerate(text):
        if typo_every and i and i % typo_every == 0 and ch.isalpha():
            page.keyboard.type("x", delay=0)
            time.sleep(0.15)
            page.keyboard.press("Backspace")
        page.keyboard.type(ch, delay=0)
        time.sleep(1 / cps + (0.25 if ch == "\n" else 0))


def fill_choices(page, overrides, _done=None):
    done = _done if _done is not None else set()
    items = [i for i in page.eval_on_selector_all("#app fieldset.item:not([hidden])", "els => els.map(e => e.dataset.item)") if i not in done]
    if not items:
        return
    done.update(items)
    _fill(page, items, overrides)
    fill_choices(page, overrides, done)   # follow-up questions revealed by an answer


def _fill(page, items, overrides):
    for item in items:
        fs = page.locator(f'[data-item="{item}"]')
        v = overrides.get(item)
        if fs.locator("select").count():
            fs.locator("select").first.select_option(v or None, index=None if v else 1)
        elif fs.locator("input[type=email]").count():
            fs.locator("input").first.click(); human_type(page, v, cps=25)
        elif fs.locator("textarea").count():
            continue
        else:
            target = fs.locator(f'input[value="{v}"]') if v else fs.locator("input").nth(min(1, fs.locator("input").count() - 1))
            target.check()
        time.sleep(0.4)


def next_page(page):
    before = page.get_attribute("#app", "data-page")
    page.click("#next")
    page.wait_for_function("b => document.querySelector('#app').dataset.page !== b || document.querySelector('.code-box')", arg=before)


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        page = b.new_page(viewport={"width": 1366, "height": 900})
        page.goto(BASE + "/")
        page.click("#go")
        fill_choices(page, {"PS1": "Yes", "PS2": "United States", "PS3": "DevOps or platform engineer", "PS4": "About weekly",
                            "PS5": "AWS", "PS6": "IAM roles"})
        page.locator('[data-item="PS6"] input[value="Permission boundaries"]').check()
        page.click("#next")
        time.sleep(4); page.locator('[data-item="PS7"] input[value="s3:GetObject"]').check()
        time.sleep(5); page.locator('[data-item="PS8"] input[value="Resource"]').check()
        page.click("#next")
        fill_choices(page, {"PS9": "3–5", "PS10": "Yes, in a prototype or project", "PS11": "alex@example.com", "PS12": "Yes"})
        page.click("#next")
        page.wait_for_selector("text=Check your e-mail")
        link = [w for w in get("/_mail")[-1]["body"].split() if "survey.html?t=" in w][0]

        page.goto(link)
        page.wait_for_selector("text=Consent document")
        time.sleep(3); fill_choices(page, {"C1": "I agree", "C2": "I understand", "C3": "I agree"}); next_page(page)
        fill_choices(page, {"B1": "6–10", "B4": "101–1,000", "B6": "My team", "B7": "4", "ATT": "Somewhat disagree"})
        page.locator('[data-item="B2"] input[value="DynamoDB"]').check(); page.locator('[data-item="B3"] input[value="Infrastructure as code"]').check()
        next_page(page)
        time.sleep(3); page.locator('[data-item="D1"] input[value="Agent-based"]').check(); next_page(page)

        for k in range(8):
            page.wait_for_selector(f"text=Task {k + 1} of 8")
            sid = page.eval_on_selector("textarea.policy-editor", "e => e.id.split('.')[0]")
            version = page.get_attribute("#app", "data-page").split("_")[-1]
            time.sleep(6)   # reading the scenario
            ed = page.locator("textarea.policy-editor")
            ed.click()
            page.keyboard.press("ControlOrMeta+a"); page.keyboard.press("Backspace")
            text = POLICIES[(sid, version)]
            if k == 1:      # tries to paste once (blocked), then types
                page.evaluate("""() => { const dt = new DataTransfer(); dt.setData('text/plain', '{"Version":"2012-10-17","Statement":[...]}');
                  document.querySelector('textarea.policy-editor').dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); }""")
                time.sleep(2)
            half = len(text) // 2
            human_type(page, text[:half], cps=45, typo_every=70)
            if k == 0:
                time.sleep(21)  # pauses to think: a draft is saved
            if k == 3:          # leaves the page for 14 s
                page.evaluate("() => window.dispatchEvent(new Event('blur'))"); time.sleep(14)
                page.evaluate("() => window.dispatchEvent(new Event('focus'))")
                page.wait_for_selector("text=Welcome back"); time.sleep(2); page.click(".away button")
                ed.click(); page.keyboard.press("ControlOrMeta+End")
            human_type(page, text[half:], cps=45, typo_every=70)
            time.sleep(2)
            page.locator(f'[data-item="{sid}.T2"] textarea').click()
            human_type(page, EXPLAIN[version], cps=30)
            time.sleep(3)
            page.locator(f'[data-item="{sid}.T3"] input[value="{"Approve with changes" if version == "agent" else "Reject"}"]').check()
            boxes = page.locator(f'[data-item="{sid}.T4"] input')
            boxes.nth(0).check(); time.sleep(0.5)
            if version == "regular":
                boxes.nth(2).check()
            time.sleep(1)
            next_page(page)

        answers = iter(MM_ANSWERS)
        for _ in range(4):
            for fs in page.locator("#app fieldset.item:not([hidden]) textarea").all():
                fs.click(); human_type(page, next(answers), cps=55)
                time.sleep(0.5)
            next_page(page)
        fill_choices(page, {"ML1": "No"}); next_page(page)
        fill_choices(page, {"AW1": "Yes, several", "AW2": "Somewhat", "PR3": "Shared base plus additions", "SO1": "AWS documentation"}); next_page(page)
        fill_choices(page, {"AI1": "Daily", "AI3": "2"}); next_page(page)
        fill_choices(page, {"E1": "No"}); next_page(page)
        page.wait_for_selector("text=Your participant code is")
        page.click("#agree")
        page.wait_for_selector("text=Your answers have been submitted")
        time.sleep(1)
        b.close()

    d = get("/_data")
    pid = d["Sessions"][-1]["pid"]
    sample = {k: [r for r in v if r.get("pid") in (pid, "")] if isinstance(v, list) else v for k, v in d.items()}
    sample["Audit"] = [r for r in d["Audit"] if r.get("pid") == pid]
    for r in sample["Contacts"]:
        r["token_hash"] = ""
    sample["mail"] = []
    with open(OUT, "w") as f:
        json.dump(sample, f, indent=1, default=str)
    print("recorded", pid, "->", OUT)


if __name__ == "__main__":
    main()
