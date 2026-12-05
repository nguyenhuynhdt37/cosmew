"""Draw only metrics backed by real preflight rows."""
from __future__ import annotations

import csv
import json
import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parents[1]
FONTS = pathlib.Path("/System/Library/Fonts/Supplemental")
AGENTS = {"cosmew": ("Cosmew", "#325777"), "opencode": ("OpenCode", "#a35d37"), "codex": ("Codex CLI", "#3c7b65")}
METRICS = {
    "D01": ("Mốc hiển thị onboarding", "ms"),
    "E02": ("RSS trung bình trong cửa sổ đã lấy mẫu", "MiB"),
    "E03": ("RSS đỉnh của cây tiến trình", "MiB"),
    "E05": ("Thời gian CPU tích lũy quan sát được", "giây CPU"),
    "E10": ("Số tiến trình đồng thời lớn nhất", "tiến trình"),
}


def font(size, bold=False):
    return ImageFont.truetype(str(FONTS / ("Arial Bold.ttf" if bold else "Arial.ttf")), size)


def page(title, subtitle):
    image = Image.new("RGB", (1440, 810), "white")
    draw = ImageDraw.Draw(image)
    draw.text((85, 65), title, font=font(48, True), fill="#171717")
    draw.text((87, 127), subtitle, font=font(25), fill="#4a4a4a")
    return image, draw


def horizontal(metric, title, unit, values):
    image, draw = page(title, f"PTY 120×40, hồ sơ chưa đăng nhập · n = 5 lượt mỗi CLI · đơn vị {unit}")
    maximum = max(value["max"] for value in values.values()) * 1.12
    left, right = 350, 1300
    pointer = lambda value: left + value / maximum * (right - left)
    for i in range(6):
        x = left + (right - left) * i / 5
        draw.line((x, 238, x, 610), fill="#d7e0e5", width=2)
        draw.text((x, 632), f"{maximum * i / 5:.3g}", font=font(26), fill="#434343", anchor="mt")
    for position, (agent, (label, color)) in enumerate(AGENTS.items()):
        y = 295 + position * 120
        v = values[agent]
        draw.text((left - 25, y), label, font=font(31, True), fill="#222222", anchor="rm")
        draw.line((pointer(v["min"]), y, pointer(v["max"]), y), fill=color, width=5)
        draw.rounded_rectangle((pointer(v["p25"]), y - 16, pointer(v["p75"]) + 2, y + 16), 6, fill=color)
        draw.line((pointer(v["median"]), y - 27, pointer(v["median"]), y + 27), fill="#172326", width=5)
    draw.text((88, 726), "Vạch dọc: trung vị. Hộp: P25–P75. Đường ngang: nhỏ nhất đến lớn nhất.", font=font(25), fill="#4a4a4a")
    image.save(ROOT / "charts" / f"pilot-{metric}.png")


def time_series(runs, key, title, label):
    image, draw = page(title, f"PTY onboarding, n = 5 lượt mỗi CLI · {label} theo giây kể từ khởi chạy")
    left, top, right, bottom = 115, 215, 1300, 620

    def samples(run):
        return [
            (sample["elapsed_ms"] / 1000, sample["rss_mib"] if key == "rss"
             else sum(sample["cpu_seconds_by_pid"].values()))
            for sample in run["process_samples"]
        ]

    max_x = max(x for run in runs for x, _ in samples(run))
    max_y = max(y for run in runs for _, y in samples(run)) * 1.07
    for i in range(6):
        y = bottom - (bottom - top) * i / 5
        x = left + (right - left) * i / 5
        draw.line((left, y, right, y), fill="#d7e0e5", width=2)
        draw.text((left - 12, y), f"{max_y * i / 5:.2g}", font=font(21), fill="#353535", anchor="rm")
        draw.text((x, bottom + 25), f"{max_x * i / 5:.1f}", font=font(21), fill="#353535", anchor="mt")
    for run in runs:
        points = [(left + x / max_x * (right - left), bottom - y / max_y * (bottom - top))
                  for x, y in samples(run)]
        if len(points) >= 2:
            draw.line(points, fill=AGENTS[run["harness"]][1], width=3)
    for index, (_, (text, color)) in enumerate(AGENTS.items()):
        x = 120 + 270 * index
        draw.line((x, 729, x + 55, 729), fill=color, width=5)
        draw.text((x + 70, 729), text, font=font(26), fill="#333333", anchor="lm")
    image.save(ROOT / "charts" / f"pilot-{key}-over-time.png")


def coverage(rows):
    image, draw = page("Độ bao phủ thu thập dữ liệu", "94 độ đo trong danh mục · số độ đo mỗi CLI")
    for index, row in enumerate(rows):
        y = 240 + index * 135
        label, color = AGENTS[row["harness"]]
        partial = int(row["partial_pilot_metrics"])
        count = int(row["specified_metrics"])
        draw.text((90, y), label, font=font(33, True), fill="#242424")
        draw.rounded_rectangle((350, y, 1290, y + 40), 10, fill="#e0e6e9")
        draw.rounded_rectangle((350, y, 350 + 940 * partial / count, y + 40), 10, fill=color)
        draw.text((365, y + 55), f"{partial}/{count} có dữ liệu pilot một phần", font=font(27), fill="#424242")
    draw.text((90, 720), "Số độ đo hoàn chỉnh cho so sánh chính thức: 0 trên mỗi CLI.", font=font(25), fill="#424242")
    image.save(ROOT / "charts" / "metric-coverage.png")


def main():
    summary = json.loads((ROOT / "statistics/pilot-summary.json").read_text())
    for key, (title, unit) in METRICS.items():
        values = {row["harness"]: row for row in summary["aggregates"] if row["metric_id"] == key and row["n"]}
        if len(values) == len(AGENTS):
            horizontal(key, title, unit, values)
    all_runs = [json.loads(line) for line in (ROOT / "raw-results/raw-runs.jsonl").read_text().splitlines()]
    runs = [run for run in all_runs if run.get("batch_id") == summary["selected_batch"] and run["resize_input_ms"] is not None]
    if runs:
        time_series(runs, "rss", "RSS theo thời gian ở bước mở giao diện", "MiB")
        time_series(runs, "cpu", "CPU tại từng mẫu của cây tiến trình", "giây CPU")
    with (ROOT / "statistics/metric-coverage.csv").open() as stream:
        coverage(list(csv.DictReader(stream)))


if __name__ == "__main__":
    main()
