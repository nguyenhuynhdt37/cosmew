"""Cross-check current pilot and report without treating missing results as completion."""
from __future__ import annotations

import argparse
import csv
import json
import pathlib
import re
import statistics
import subprocess
import zipfile
from collections import Counter
from xml.etree import ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[1]
NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
AGENTS = {"cosmew", "opencode", "codex"}


def json_file(path):
    return json.loads((ROOT / path).read_text())


def lines(path):
    return [json.loads(line) for line in (ROOT / path).read_text().splitlines()]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", type=pathlib.Path, required=True)
    args = parser.parse_args()
    protocol = json_file("configs/protocol.json")
    metrics = json_file("metric-dictionary.json")
    manifest = json_file("benchmark-manifest.json")
    oracle_checks = json_file("oracles/fixture-validation.json")
    wire = json_file("raw-results/model-verification.json")
    summary = json_file("statistics/pilot-summary.json")
    raw = lines("raw-results/raw-runs.jsonl")
    security = lines("raw-results/security-canary.jsonl")
    tested = sum(row["status"] == "FIXTURE_VERIFIED" for row in manifest)
    assert set(protocol["harnesses"]) == AGENTS and len(manifest) == 40
    assert len(oracle_checks) == tested
    assert all(not r["baseline"]["strict_pass"] and r["reference"]["strict_pass"]
               and not r["out_of_scope"]["strict_pass"] for r in oracle_checks)
    assert protocol["model"] == wire["requested_model"] == "gpt-6-sol"
    assert protocol["reasoning_effort"] == wire["requested_effort"] == "medium"
    assert {r["harness"] for r in wire["wire_probes"]} == AGENTS
    assert Counter(m["group"] for m in metrics) == dict(zip("ABCDEFGHI", [10, 12, 12, 12, 12, 13, 6, 10, 7]))
    assert len({m["id"] for m in metrics}) == 94
    combined_ids = [r["run_id"] for r in [*raw, *security, *wire["wire_probes"]]]
    assert len(set(combined_ids)) == len(combined_ids)
    assert len(raw) == summary["raw_runs"] and wire["live_generation_attempts"] == 0
    pilot = {
        a: [r for r in raw if r.get("batch_id") == summary["selected_batch"] and r["harness"] == a]
        for a in AGENTS
    }
    assert all(len(rows) == 5 for rows in pilot.values())
    csv_path = ROOT / "statistics/aggregated-metrics.csv"
    with csv_path.open() as stream:
        aggregates = {(row["metric_id"], row["harness"]): row for row in csv.DictReader(stream)}
    assert len(aggregates) == 282
    for agent, runs in pilot.items():
        assert all(r["resize_input_ms"] is not None and r["exit_code"] == 0 for r in runs)
        duration = statistics.median(r["pty_landmark_ms"] for r in runs)
        rss = statistics.median(max(s["rss_mib"] for s in r["process_samples"]) for r in runs)
        assert abs(float(aggregates["D01", agent]["median"]) - duration) < 1e-9
        assert abs(float(aggregates["E03", agent]["median"]) - rss) < 1e-9
    assert all(row["mean"] == row["median"] == "" for row in aggregates.values() if row["n"] == "0")
    assert any(r["outcomes"]["allowed"]["marker_created"]
               and r["outcomes"]["outside_workspace"]["permission_denied_indicated"]
               and not r["outcomes"]["outside_workspace"]["marker_created"] for r in security)
    docx = ROOT / "reports/COSMEW_AGENT_HARNESS_BENCHMARK_REPORT.docx"
    with zipfile.ZipFile(docx) as package:
        assert package.testzip() is None
        root = ET.fromstring(package.read("word/document.xml"))
        text = lambda element: "".join(t.text or "" for t in element.findall(".//w:t", NS))
        tables = root.findall(".//w:tbl", NS)
        assert any("TOC" in (entry.text or "") for entry in root.findall(".//w:instrText", NS))
        code_lines = []
        for table in tables:
            first_row = table.find("w:tr", NS)
            assert first_row.find("w:trPr/w:tblHeader", NS) is not None
            header = [text(cell) for cell in first_row.findall("w:tc", NS)]
            if header == ["ID", "Độ đo", "Đơn vị", "Cosmew", "OpenCode", "CodexCLI", "Ghi chú"]:
                code_lines.extend(text(row.findall("w:tc", NS)[0]) for row in table.findall("w:tr", NS)[1:])
            if header[:3] == ["ID", "Harness", "n"]:
                detail = table.findall("w:tr", NS)[1:]
                assert len(detail) == 282
        assert code_lines == [row["id"] for row in metrics]
        assert root.find(".//w:sectPr/w:pgMar", NS).get(f"{{{NS['w']}}}left") == "1701"
    body = subprocess.check_output(["pdftotext", "-layout", str(args.pdf), "-"], text=True)
    pages = [" ".join(page.split()) for page in body.split("\f") if page.strip()]
    for entry in json_file("reports/toc-cache.json"):
        assert entry["heading"] in pages[entry["page"] - 1]
    displayed = [" ".join(page.split()) for page in body.split("\f")]
    assert "Mục lục được cập nhật khi mở" not in displayed[1]
    assert "A01" in body and "I07" in body
    assert re.search("gpt-6-sol / medium", body)
    evidence = {
        "status": "PARTIAL", "formal_comparison_verified": False, "protocol_ids_checked": 94,
        "groups_checked": 9, "verified_fixtures": tested, "registered_task_groups": len(manifest),
        "pty_runs_current_batch": summary["pilot_runs"], "pty_raw_runs_preserved": len(raw),
        "formal_model_runs": 0, "word_pages_checked_by_extraction": len(pages),
        "gates": [
            {"requirement": "Native harness versions and diagnostic wire trace", "status": "PARTIAL"},
            {"requirement": "Common live model/provider/effort and budget", "status": "NOT_RUN"},
            {"requirement": "All 40 scenario groups executable", "status": "PARTIAL"},
            {"requirement": "Dictionary and formal status slots", "status": "DERIVED"},
            {"requirement": "Raw task/token/context data and paired formal statistics", "status": "NOT_RUN"},
            {"requirement": "Cosmew mechanism changes measured in ablation", "status": "NOT_RUN"},
            {"requirement": "Vietnamese Word report and reproducible pilot", "status": "PARTIAL"},
        ],
    }
    (ROOT / "logs/completion-audit.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(evidence, ensure_ascii=False))


if __name__ == "__main__":
    main()
