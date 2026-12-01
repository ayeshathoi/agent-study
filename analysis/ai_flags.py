#!/usr/bin/env python3
"""Per-participant AI-use and data-quality indicators, recomputed from the raw trace.

The browser sends its own summary on submission, but a participant can alter browser code, so the
indicators here are recomputed from the Traces sheet. Download the Sessions, Answers and Traces
sheets as CSV (File > Download > CSV) and run:

    python3 ai_flags.py Sessions.csv Answers.csv Traces.csv > flags.csv

Indicators are evidence for review, not proof of AI use. Each flagged case should be checked by two
researchers against the full trace and the free-text answers before exclusion (see README).
"""
import csv
import json
import sys
from collections import defaultdict

CANARY = "quartzline"
MIN_SCENARIO_SECONDS = 60
csv.field_size_limit(10 ** 8)


def main(sessions_csv, answers_csv, traces_csv):
    events = defaultdict(list)
    for row in csv.DictReader(open(traces_csv, encoding="utf-8")):
        events[row["pid"]].extend(json.loads(row["events_json"]))
    answers = defaultdict(dict)
    for row in csv.DictReader(open(answers_csv, encoding="utf-8")):
        answers[row["pid"]][row["page"]] = (json.loads(row["answers_json"] or "{}"), json.loads(row["meta_json"] or "{}"))

    out = csv.writer(sys.stdout)
    cols = ["pid", "status", "client_flags", "away_count", "away_seconds", "longest_away_s", "away_on_scenarios_s",
            "paste_attempts", "copy_attempts", "bulk_inserts", "foreign_nodes", "canary", "fast_scenarios",
            "median_scenario_s", "typed_chars", "final_chars", "keys_per_char", "attention_failed", "self_report",
            "review"]
    out.writerow(cols)
    for s in csv.DictReader(open(sessions_csv, encoding="utf-8")):
        pid = s["pid"]
        ev = sorted({e["s"]: e for e in events[pid]}.values(), key=lambda e: e["s"])   # de-duplicate resent batches
        aways = [e["d"]["ms"] for e in ev if e["e"] == "away_end"]
        away_sc = sum(e["d"]["ms"] for e in ev if e["e"] == "away_end" and e["p"].startswith("t"))
        count = lambda kind: sum(1 for e in ev if e["e"] == kind)
        fields = [e["d"] for e in ev if e["e"] == "field_summary" and e["d"].get("len")]
        typed = sum(f["keys"] for f in fields)
        final = sum(max(0, f["len"] - f.get("init", 0)) for f in fields)   # pre-filled editor text is not counted
        pages = answers.get(pid, {})
        sc_secs = sorted(m.get("seconds", 0) for p, (a, m) in pages.items() if p.startswith("t"))
        texts = " ".join(str(v) for a, m in pages.values() for v in a.values() if isinstance(v, str)).lower()
        attention = pages.get("background", ({}, {}))[0].get("ATT")
        self_report = pages.get("post4", ({}, {}))[0].get("E1", "")
        row = {
            "pid": pid, "status": s["status"], "client_flags": s.get("flags", ""),
            "away_count": len(aways), "away_seconds": round(sum(aways) / 1000), "longest_away_s": round(max(aways, default=0) / 1000),
            "away_on_scenarios_s": round(away_sc / 1000),
            "paste_attempts": count("paste_blocked"), "copy_attempts": count("copy_blocked") + count("cut_blocked"),
            "bulk_inserts": count("bulk_insert"), "foreign_nodes": count("foreign_node"),
            "canary": int(CANARY in texts or count("canary_in_answer") > 0),
            "fast_scenarios": sum(1 for x in sc_secs if x < MIN_SCENARIO_SECONDS),
            "median_scenario_s": sc_secs[len(sc_secs) // 2] if sc_secs else "",
            "typed_chars": typed, "final_chars": final,
            # Fewer key presses than characters in the final answers means text arrived without typing.
            "keys_per_char": round(typed / final, 2) if final else "",
            "attention_failed": int(attention is not None and attention != "Somewhat disagree"),
            "self_report": self_report,
        }
        reasons = []
        if row["canary"]: reasons.append("canary")
        if row["bulk_inserts"] or (final > 40 and typed < 0.8 * final): reasons.append("text_not_typed")
        if row["paste_attempts"]: reasons.append("paste_attempt")
        if row["away_on_scenarios_s"] > 120 or row["longest_away_s"] > 60: reasons.append("long_away")
        if row["foreign_nodes"]: reasons.append("page_modified")
        if row["fast_scenarios"] >= 3: reasons.append("speeding")
        if row["attention_failed"]: reasons.append("attention")
        if self_report and self_report not in ("No", "Prefer not to say"): reasons.append("self_reported_help")
        row["review"] = ";".join(reasons)
        out.writerow([row[c] for c in cols])


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
