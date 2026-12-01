#!/usr/bin/env python3
"""Scores the JSON policies written in the tasks (T1) and pairs the agent and regular versions.

Download the Answers sheet as CSV and run:

    python3 score_policies.py Answers.csv tasks.csv pairs.csv

tasks.csv: one row per task with breadth measures.
pairs.csv: one row per participant and scenario with agent - regular differences (the main comparison).

The measures are mechanical. Correctness against the answer key (least privilege for the job) needs the
team's rubric and a second IAM expert; this script provides the inputs for that review.
"""
import csv
import json
import re
import sys

csv.field_size_limit(10 ** 8)

SENSITIVE = [
    ("delete", re.compile(r":(Delete|Remove|Terminate|Purge)", re.I)),
    ("iam_or_escalation", re.compile(r"^(iam|sts|organizations):|:PassRole$|PutRolePolicy|AttachRolePolicy", re.I)),
    ("secrets_keys", re.compile(r"^(secretsmanager|kms|ssm):(Get|Decrypt|List)", re.I)),
    ("control_plane", re.compile(r":(Create|Update|Put).*(Table|Function|Bucket|Policy|Configuration)|:UpdateTable$|:CreateFunction$", re.I)),
    ("write", re.compile(r":(Put|Update|Write|Create|Send|Publish|Invoke|Modify)", re.I)),
]
MEASURES = ["valid", "roles", "managed", "managed_broad", "statements", "allow_actions", "action_full_wild",
            "action_service_wild", "action_prefix_wild", "resource_full_wild", "resource_partial_wild", "not_action",
            "conditions", "principal_wild", "principal_account_root", "delete", "iam_or_escalation", "secrets_keys",
            "control_plane", "write", "breadth_level"]


def as_list(v):
    return v if isinstance(v, list) else [] if v is None else [v]


def score(text):
    m = {k: 0 for k in MEASURES}
    m["valid"] = 1
    docs = [d.strip() for d in re.split(r"^\s*---\s*$", text or "", flags=re.M) if d.strip()]
    level = 0
    for d in docs:
        m["roles"] += 1
        json_lines = []
        for line in d.splitlines():
            mm = re.match(r"^\s*managed:\s*(\S+)\s*$", line, re.I)
            if mm:
                m["managed"] += 1
                name = mm.group(1)
                if re.search(r"FullAccess$|^AdministratorAccess$|PowerUser", name):
                    m["managed_broad"] += 1
                    level = max(level, 3)
                else:
                    level = max(level, 2)
            else:
                json_lines.append(line)
        body = "\n".join(json_lines).strip()
        if not body:
            continue
        try:
            doc = json.loads(body)
        except ValueError:
            m["valid"] = 0
            continue
        for st in as_list(doc.get("Statement") if isinstance(doc, dict) else None):
            if not isinstance(st, dict):
                continue
            m["statements"] += 1
            if st.get("Condition"):
                m["conditions"] += len(st["Condition"]) if isinstance(st["Condition"], dict) else 1
            principal = st.get("Principal")
            for p in ([principal] if isinstance(principal, str) else
                      [x for v in (principal or {}).values() for x in as_list(v)] if isinstance(principal, dict) else []):
                if p == "*":
                    m["principal_wild"] += 1; level = max(level, 3)
                elif str(p).endswith(":root"):
                    m["principal_account_root"] += 1; level = max(level, 2)
            if st.get("NotAction") or st.get("NotResource"):
                m["not_action"] += 1; level = max(level, 3)
            if str(st.get("Effect", "")).lower() != "allow":
                continue
            for a in as_list(st.get("Action")):
                a = str(a)
                m["allow_actions"] += 1
                if a == "*":
                    m["action_full_wild"] += 1; level = max(level, 3)
                elif a.endswith(":*"):
                    m["action_service_wild"] += 1; level = max(level, 2)
                elif "*" in a:
                    m["action_prefix_wild"] += 1; level = max(level, 1)
                svc = a.split(":")[0].lower()
                for name, rx in SENSITIVE:
                    if a == "*":
                        hit = True
                    elif a.endswith(":*"):   # a service wildcard includes every class that service offers
                        hit = name in ("delete", "write", "control_plane") or \
                            (name == "iam_or_escalation" and svc in ("iam", "sts")) or \
                            (name == "secrets_keys" and svc in ("secretsmanager", "kms", "ssm"))
                    else:
                        hit = bool(rx.search(a))
                    m[name] += int(hit)
            for r in as_list(st.get("Resource")):
                r = str(r)
                if r == "*":
                    m["resource_full_wild"] += 1; level = max(level, 3)
                elif "*" in r and not re.search(r"/\*$", r):
                    m["resource_partial_wild"] += 1; level = max(level, 1)   # wildcard in an ARN part, not only objects under a prefix
    m["breadth_level"] = level   # 0 none, 1 prefix/ARN-part wildcard, 2 service wildcard or managed policy, 3 full wildcard or broad managed
    return m


def main(answers_csv, tasks_out, pairs_out):
    rows = []
    for r in csv.DictReader(open(answers_csv, encoding="utf-8")):
        if not re.match(r"^t\d+_", r["page"]):
            continue
        a, meta = json.loads(r["answers_json"] or "{}"), json.loads(r["meta_json"] or "{}")
        m = score(a.get("T1", ""))
        rows.append(dict(pid=r["pid"], sid=meta.get("sid"), version=meta.get("version"), encounter=meta.get("encounter"),
                         task_index=meta.get("taskIndex"), seconds=meta.get("seconds"), T3=a.get("T3"),
                         T4=";".join(a.get("T4") or []), **m))
    cols = ["pid", "sid", "version", "encounter", "task_index", "seconds", "T3", "T4"] + MEASURES
    with open(tasks_out, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols); w.writeheader(); w.writerows(rows)

    by = {}
    for r in rows:
        by.setdefault((r["pid"], r["sid"]), {})[r["version"]] = r
    pcols = ["pid", "sid", "agent_first"] + [f"diff_{k}" for k in MEASURES if k != "valid"] + ["agent_breadth", "regular_breadth"]
    with open(pairs_out, "w", newline="") as f:
        w = csv.writer(f); w.writerow(pcols)
        for (pid, sid), v in sorted(by.items()):
            if "agent" not in v or "regular" not in v:
                continue
            ag, rg = v["agent"], v["regular"]
            w.writerow([pid, sid, int(ag["encounter"] == 1)] + [ag[k] - rg[k] for k in MEASURES if k != "valid"]
                       + [ag["breadth_level"], rg["breadth_level"]])
    print(f"{len(rows)} tasks scored; {sum(1 for v in by.values() if len(v) == 2)} agent/regular pairs", file=sys.stderr)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
