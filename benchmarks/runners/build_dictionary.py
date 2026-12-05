"""Check exact requested membership and publish the frozen metric definitions."""
from __future__ import annotations

import argparse
import csv
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
COUNTS = dict(zip("ABCDEFGHI", (10, 12, 12, 12, 12, 13, 6, 10, 7), strict=True))


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--specification", type=pathlib.Path, help="cross-check the original task attachment")
    options = args.parse_args()
    expected = [f"{group}{index:02}" for group, count in COUNTS.items() for index in range(1, count + 1)]
    supplied = None
    if options.specification:
        spec = options.specification.read_text()
        supplied = dict((key, (name, unit)) for key, name, unit in re.findall(
            r"^\| ([A-I][0-9]{2}) \| ([^|]+?) \| ([^|]+?) \|$", spec, re.M))
        assert list(supplied) == expected
    rows = []
    with (ROOT / "configs/metric-definitions.tsv").open() as stream:
        for mid, name, unit, name_vi, formula, source, scope, direction, limit in csv.reader(stream, delimiter="\t"):
            if supplied is not None:
                assert supplied[mid] == (name, unit)
            ratio = formula.split(" / ", 1)
            rows.append({
                "id": mid, "group": mid[0], "name": name, "name_vi": name_vi.strip(),
                "definition": f"{name_vi.strip()} trong phạm vi {scope}.",
                "formula": formula, "unit": unit, "source": source, "instrument": source,
                "scope": scope, "numerator": ratio[0] if len(ratio) == 2 else None,
                "denominator": ratio[1].split(" × ", 1)[0] if len(ratio) == 2 else None,
                "applicability": scope, "direction": direction,
                "measurement_error": limit, "limitations": limit,
                "observability": f"Cần có đầy đủ {source.lower()} theo phạm vi đã định.",
                "reproduction": f"Đóng băng manifest và nhóm đo {mid[0]}. Lưu {source.lower()} cùng run ID.",
            })
    assert [row["id"] for row in rows] == expected
    (ROOT / "metric-dictionary.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
    with (ROOT / "metric-dictionary.md").open("w") as stream:
        stream.write("# Từ điển 94 độ đo\n\n\x60metric-dictionary.json\x60 lưu đầy đủ trường máy đọc được. Giá trị thiếu và mẫu số bằng 0 để trống.\n")
        for group in COUNTS:
            stream.write(f"\n## Nhóm {group}\n\n")
            for row in (row for row in rows if row["group"] == group):
                stream.write(f"### {row['id']} {row['name_vi']}\n\n")
                stream.write(f"{row['name']} ({row['unit']}). {row['formula']}. Nguồn đo gồm {row['source']}. ")
                stream.write(f"Phạm vi áp dụng là {row['scope']}. Hướng đánh giá là {row['direction']}. {row['limitations']}.\n\n")


if __name__ == "__main__":
    main()
