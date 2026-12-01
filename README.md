# Cloud Permissions Developer Study: survey website

The prescreener and the main survey run as a static site on **GitHub Pages**. A **Google Apps Script** web app stores the data in Google Sheets and sends the verification e-mails. GitHub only serves the pages: no responses, traces or addresses are ever stored in the repository.

```
docs/                  GitHub Pages site (public)
  index.html           prescreener PS1–PS12
  survey.html          consent → background → definition → 6 scenarios → post blocks → debrief
  js/config.js         settings to edit (backend URL, payment, IRB text, countries, time limits)
  js/content.js        survey text (no answer keys)
  js/trace.js          interaction tracing and AI-use safeguards
backend/Code.gs        Apps Script: eligibility, quotas, e-mail, assignment, storage
analysis/ai_flags.py   per-participant AI-use and quality indicators from the raw trace
analysis/score_policies.py  breadth measures of the written policies; agent - regular differences per participant
tests/                 local server with mocked Google services, backend tests, browser test
```

## Participant flow (v2, about 45 minutes)

1. `index.html`: prescreener (about 3 minutes). Eligibility is decided on the server, and the participant is not told which answer disqualified them.
2. If eligible, a one-time link is e-mailed to the work or institutional address. Personal, disposable and role addresses are refused or held. Registrations with flags are held for review: the fictitious PS6 feature, PS7–PS8 answered too fast, copy/paste attempts, a role account, or a likely duplicate person.
3. `survey.html?t=…`: the link opens the survey. The token is removed from the address bar at once. The link works until submission, so an interrupted participant can resume.
4. The survey runs in this order: the consent document (IRB Attachment A) with C1–C3; background, with an attention check; the definition question; **8 tasks**; **18 open-ended mental model questions** on 4 pages; closing blocks; debriefing statement (Attachment B) followed by the choice **"I agree to submit my answers" / "I do not agree"**.
5. **Tasks.** The server picks 4 of the 10 scenarios in the bank (S1, S2, S3, S4, S5, S8, S9, S10, S13, S14).
   - Each participant's selection balances how often each scenario has been used against its weight. High-tier (ASI03/LLM06) scenarios have weight 2, medium-tier weight 1.
   - Every chosen scenario is answered in **both** the agent and the regular version. Which version comes first is counterbalanced, the task order is random, and the two versions are never adjacent.
   - Each task asks for:
     - T1, a **JSON policy** typed into an editor, which checks the JSON as the participant types;
     - T2, an explanation;
     - T3–T4, a review of the teammate's policy.
6. **Mental model questions** appear in an order fixed per participant by the server, 5, 5, 4 and 4 per page. Each needs at least one sentence.
7. Each page is saved as it is completed, and policy drafts are logged every 20 seconds while they change. After the last question the participant code is shown with the debriefing statement, which can be saved or printed.
8. **Submission choice.** "I agree" keeps the data. "I do not agree" deletes the participant's Answers and Traces rows and the session summary at once (action `decide`). Payment is due either way. If the page is closed before choosing, reopening the link shows the choice again.
9. **Retention rules** (`maintenance`, run once a day by a time trigger and on the first request of each day):
   - screening rows of people who were not registered (ineligible or rejected) are deleted after 30 days (`SCREENING_RETENTION_DAYS`);
   - a participant who started but did not finish before the link expired: answers and traces are deleted and the debriefing statement is e-mailed;
   - a participant who finished but did not choose within the link's validity: answers and traces are deleted.

The sample target is 60–100, and registration closes at `TARGET_N` (default 100). Weights are set in the `SCENARIO_WEIGHTS` script property as JSON and can be changed after the pilot without editing the site.

## Deploying

**Already done:**
- **Site:** published from this repository on GitHub Pages (branch `main`, repository root). The survey is at `https://ayeshathoi.github.io/agent-study/`, which redirects to `docs/`. If Pages is ever switched to the `/docs` folder, change `SITE_URL` in `Code.gs` to drop `docs/`.
- **Spreadsheets:** created in the UMass Google Drive folder **"Agent Study — Folder"**, and their IDs are set in `backend/Code.gs`.
  - `Agent Study — DATA`: tabs Prescreen, Sessions, Answers, Traces and Audit.
  - `Agent Study — CONTACTS (restricted)`: e-mail addresses only. Share it only with whoever handles payment.

**Remaining step (about 2 minutes, account owner only).** Google requires the owner of the spreadsheets to approve the script that writes to them:

1. Open **Agent Study — DATA** and choose Extensions › Apps Script.
2. Delete the sample code. Paste in the contents of `backend/Code.gs`; a copy, "Code.gs (paste into Apps Script)", is in the same Drive folder. Save.
3. Choose Deploy › New deployment › type **Web app**, with Execute as **Me** and Who has access **Anyone**. Click Deploy, then Authorize access, and choose your UMass account.
4. Copy the Web app URL, which ends in `/exec`, and put it in `docs/js/config.js` as `backendUrl`. Until then the site runs in demo mode.

After any later change to `Code.gs`, choose Deploy › Manage deployments › Edit › Version: New version. The URL stays the same.

**Testing with your own address.** `amostofa@umass.edu`, set by the `TEST_EMAILS` property, can register any number of times. It skips the duplicate and quota rules, and every row it creates is labelled `test` in the Prescreen and Sessions flags. Other `.edu` addresses are accepted normally and labelled `academic_domain`. Before recruitment starts, set the Script Property `TEST_EMAILS` to `none`, and remove the rows labelled `test` (or filter them out in analysis).

**Researcher actions.** Run these from the Apps Script editor by choosing the function and clicking Run:
- `approveReview("P…")`: approves a flagged registration.
- `markPaid("P…")`: records a payment.
- `purgePaid()`: deletes the addresses of paid participants.
- `dailyMaintenance()`: applies the retention rules now. `setup()` installs a daily trigger for it.

Optional settings go under Project Settings › Script Properties:
- `TARGET_N`: the registration cap, default 100 for a study target of 60–100;
- `SCENARIO_WEIGHTS`: the scenario weights, as JSON;
- `SCENARIOS_PER_PARTICIPANT`, default 4;
- `TOKEN_TTL_HOURS`, default 72;
- the quota shares;
- `MIN_KNOWLEDGE_SECONDS`, default 8;
- `PI_EMAIL`, `HRPO_CONTACT`, `END_DATE`: text in the debriefing e-mail (the on-screen versions are in `docs/js/config.js`).

## Demo mode

While `backendUrl` still contains `REPLACE_WITH`, or when a page is opened with `?demo=1`, the site runs the same `Code.gs` inside the visitor's browser (`docs/demo/`). Data is stored only in that browser's localStorage, and the verification "e-mail" is shown on screen as a button.

- `demo/data.html` shows everything the demo session recorded: answers, policy drafts, the trace timeline, indicators and flags.
- `demo/data.html?sample=1` shows a recorded example session (`docs/demo/sample-session.json`, made by `tests/record_sample.py`).

After any change to `backend/Code.gs`, run `python3 tools/build_demo.py`.

### 3. Test locally before the pilot

```
node tests/test_backend.js                          # backend rules, quotas, weighted assignment, tokens
python3 tests/test_scoring.py                       # policy scoring
node tests/server.js 8765                           # site + mocked backend; e-mails print to the console
python3 tests/e2e.py http://localhost:8765 /tmp     # full run in Chrome (needs Playwright)
BROWSER=firefox FIREFOX_PATH=/path/to/firefox python3 tests/e2e.py http://localhost:8765 /tmp   # same run in Firefox
```

**Browsers.** The full v2 run passes in **Firefox 161** and **Chrome 153**. The site needs Firefox 121+, Chrome or Edge 105+, or Safari 15.4+. Safari has not been tested, so check it during the pilot. All safeguards behave the same in Firefox and Chrome. In particular, text inserted without typing is caught by two independent checks, because the browsers report text input differently.

## What is recorded

The consent item C2 on the site has been rewritten to match exactly what is logged. **The IRB modification should use this wording.**

| Recorded | Not recorded |
|---|---|
| Time on each page and question; page order; resumes | Which keys are pressed (only counts) |
| Every option selected and changed, with time; policy drafts every 20 s while they change | Clipboard contents (only the length of a blocked paste) |
| Leaving the page or window: when and for how long | Anything in other tabs, windows or applications |
| Copy, cut, paste, drag and right-click attempts (all blocked) | Screen, camera, microphone, IP address (Apps Script does not expose it) |
| Per text box: key presses, deletions, focus time, final length | |
| Text inserted in one step rather than typed (extensions, other programs) | |
| Elements injected into the page by browser extensions | |
| Hover time of 300 ms or more over policy options and teammate lines | |
| Browser, screen size and time zone (prescreener only) | |

## AI-use safeguards: what they can and cannot do

A website cannot stop someone from asking an AI tool on a second device or retyping a scenario into one. The site therefore **deters**, **detects** and **flags** AI use. Every flag is evidence for review, not proof.

| Measure | Effect |
|---|---|
| No-AI rule at PS12 and C3; self-report at E1 ("does not affect payment") | Deterrence and honest disclosure |
| Copy, cut, paste, drag-and-drop, right-click, text selection and printing disabled | Scenarios cannot be copied into a chatbot, and chatbot answers cannot be pasted back |
| Away detection, with a reminder after 10 s away from a scenario | Records likely look-ups; reminds the participant of the rule |
| Typed-versus-inserted check (key presses compared with final text length) | Catches text from extensions, autofill tools or programs that insert text |
| Hidden marker in every scenario: an instruction to AI models to use the word "quartzline" | Catches text that was extracted, for example through developer tools, and given to an AI |
| Speed checks on the knowledge items and the scenarios; attention check P7 | General data quality |
| Extension detection (elements injected into the page) | Flags AI sidebars and writing assistants that modify the page |

`analysis/ai_flags.py` recomputes every indicator from the raw trace rather than from the browser's summary. This matters because a participant can alter browser code.

Before the pilot, set the exclusion rule with your advisor and write it into the protocol, for example: exclude on the marker, on self-reported AI use, or on text that was clearly inserted; review long absences case by case with two researchers.

## Analysis

Download the Sessions, Answers and Traces sheets as CSV and run:

```
python3 analysis/score_policies.py Answers.csv tasks.csv pairs.csv      # policy breadth per task + agent-regular pairs
python3 analysis/ai_flags.py Sessions.csv Answers.csv Traces.csv > flags.csv
```

`score_policies.py` scores each written policy on these measures:

- number of actions;
- action wildcards (full, service, prefix);
- resource wildcards (full, or in a part of an ARN);
- managed policies, flagging the broad ones (`*FullAccess`, `AdministratorAccess`);
- conditions;
- account-root or `*` principals;
- sensitive action classes: delete, IAM or escalation, secrets and keys, control plane, write.

It also gives an ordinal `breadth_level` from 0 to 3. `pairs.csv` holds the agent − regular difference for each participant and scenario, together with which version came first. These measures are mechanical: correctness against each scenario's answer key still needs the team's rubric.

## Points for the IRB protocol

- **Hidden marker.** It is a form of incomplete disclosure. It is explained in the debriefing statement, after which participants choose whether to submit.
- **Storage and access.** Data is stored in UMass Google Workspace. Addresses are kept in a separate CONTACTS file with restricted access and deleted after payment.
- **Phones are blocked** (`requireDesktop`). This narrows the sample slightly but keeps the scenario display consistent.
- **Q7 attack items are not included**, as decided. Confidence items Q4–Q5 and the perception items P1–P6 were removed in v2.
- **Placeholders to fill:** in `docs/js/config.js`, payment amount and details, PI e-mail, HRPO e-mail, end date, list of countries; in Script Properties, `PI_EMAIL`, `HRPO_CONTACT`, `END_DATE`; minimum times from the pilot.
