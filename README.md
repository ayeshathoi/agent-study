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
4. The survey runs in this order: consent; background, with an attention check; the definition question; **8 tasks**; **18 open-ended mental model questions** on 4 pages; closing blocks; debrief.
5. **Tasks.** The server picks 4 of the 10 scenarios in the bank (S1, S2, S3, S4, S5, S8, S9, S10, S13, S14).
   - Each participant's selection balances how often each scenario has been used against its weight. High-tier (ASI03/LLM06) scenarios have weight 2, medium-tier weight 1.
   - Every chosen scenario is answered in **both** the agent and the regular version. Which version comes first is counterbalanced, the task order is random, and the two versions are never adjacent.
   - Each task asks for:
     - T1, a **JSON policy** typed into an editor, which checks the JSON as the participant types;
     - T2, an explanation;
     - T3–T4, a review of the teammate's policy.
6. **Mental model questions** appear in an order fixed per participant by the server, 5, 5, 4 and 4 per page. Each needs at least one sentence.
7. Each page is saved as it is completed, and policy drafts are logged every 20 seconds while they change. On submission, the participant code is shown with the debrief.

The sample target is 60–100, and registration closes at `TARGET_N` (default 100). Weights are set in the `SCENARIO_WEIGHTS` script property as JSON and can be changed after the pilot without editing the site.

## Deploying

### 1. Backend (Google Apps Script)

1. Create a Google Sheet with your UMass Google account, for example "Agentic IAM Study — DATA". Use only storage approved in the IRB data-management plan.
2. Open Extensions › Apps Script and replace `Code.gs` with `backend/Code.gs`. Save.
3. Open Project Settings › Script Properties and add:

   | Property | Value |
   |---|---|
   | `SITE_URL` | `https://<user>.github.io/<repo>/` |
   | `CONTACT_EMAIL` | the study address |
   | `TARGET_N` | registration cap (default 100; study target 60–100) |
   | optional | `SCENARIO_WEIGHTS` (JSON), `SCENARIOS_PER_PARTICIPANT` (4), `TOKEN_TTL_HOURS` (72), `ORG_CAP_SHARE` (0.10), `INDUSTRY_MIN_SHARE` (0.70), `AGENT_EXP_MIN_SHARE` (0.35), `POLICY3Y_MIN_SHARE` (0.40), `MIN_KNOWLEDGE_SECONDS` (8) |

4. Run `setup` once from the editor and accept the permissions. It does three things:
   - creates the secret key;
   - creates the sheets;
   - creates a **separate CONTACTS spreadsheet** that holds the e-mail addresses. Share that file only with the people who handle payment.
5. Deploy › New deployment › Web app, with **Execute as: Me** and **Who has access: Anyone**. Copy the URL ending in `/exec`.
6. Reload the DATA sheet. A **Study** menu appears with these actions:
   - approve a flagged registration;
   - mark a participant paid;
   - delete the addresses of paid participants. A keyed hash is kept, so the same address cannot register again.

After any change to `Code.gs`, use Deploy › Manage deployments › Edit › New version, so the URL stays the same.

### 2. Site (GitHub Pages, free)
On a free GitHub account, Pages works only from a **public** repository, so the code, survey text and hidden marker will be visible to anyone. That is acceptable because no data or answer keys are kept there. GitHub Education (Pro) also allows Pages from a private repository, but the site itself is still public.

1. Put `docs/` in the repository and set `backendUrl` in `docs/js/config.js` to the `/exec` URL.
2. Also replace the `payment`, `irbSummary`, `modelId`, `contactEmail` and `allowedCountries` placeholders.
3. Under Settings › Pages, set Source to "Deploy from a branch", choose `main`, and set the folder to `/docs`.
4. The prescreener is at `https://<user>.github.io/<repo>/`. Use that link in flyers and posts.

Everything in `docs/` is public. Answer keys, the incident table and the rationale doc must stay out of the repository.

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

## Points for the IRB modification

- **Hidden marker.** It is a form of incomplete disclosure. It is explained in the debrief, which also offers withdrawal.
- **Storage and access.** Data is stored in UMass Google Workspace. Addresses are kept in a separate CONTACTS file with restricted access and deleted after payment.
- **Phones are blocked** (`requireDesktop`). This narrows the sample slightly but keeps the scenario display consistent.
- **Q7 attack items are not included**, as decided. Confidence items Q4–Q5 and the perception items P1–P6 were removed in v2.
- **Placeholders to fill:** payment amount, IRB summary text, model ID in S6, list of countries, and minimum times from the pilot.
