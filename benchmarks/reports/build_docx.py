"""Build the Vietnamese study report from the versioned manifest and numeric evidence."""
from __future__ import annotations

import csv
import datetime
import hashlib
import json
import pathlib
from zoneinfo import ZoneInfo

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "reports/COSMEW_AGENT_HARNESS_BENCHMARK_REPORT.docx"
TITLE = (
    "ĐÁNH GIÁ THỰC NGHIỆM HIỆU QUẢ KIẾN TRÚC ĐIỀU PHỐI TÁC NHÂN TRÍ TUỆ NHÂN TẠO "
    "TRONG PHÁT TRIỂN PHẦN MỀM TRÊN CÙNG MÔ HÌNH NGÔN NGỮ LỚN"
)
AGENTS = {"cosmew": "Cosmew", "opencode": "OpenCode", "codex": "Codex CLI"}
GROUPS = {
    "A": "Khả năng giải quyết bài toán", "B": "Hiệu quả sử dụng token", "C": "Hiệu quả quản lý ngữ cảnh",
    "D": "Hiệu năng vận hành", "E": "Hiệu quả sử dụng tài nguyên", "F": "Hiệu quả điều phối và công cụ",
    "G": "Hiệu quả chi phí", "H": "Độ tin cậy và an toàn", "I": "Trải nghiệm người dùng",
}
SOURCES = [
    "SWE-bench. README chính thức, revision 02e7a74ffd0b707aab73d203fe87bdc7c76afc8e. "
    "https://github.com/SWE-bench/SWE-bench/tree/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e",
    "Terminal-Bench. README chính thức, revision d28711d0da2675d0bb1d56de45ae5df6082438a3. "
    "https://github.com/laude-institute/terminal-bench/tree/d28711d0da2675d0bb1d56de45ae5df6082438a3",
    "OpenCode. Tài liệu cấu hình và binary 2.4.1 kiểm tra trên host. https://opencode.ai/docs/config/",
    "Cosmew. ADR 0157–0161 và packages/contracts/src/optimization.ts. Revision checkout trong environment.json.",
]


def read_json(name):
    return json.loads((ROOT / name).read_text())


def read_csv(name):
    with (ROOT / name).open() as stream:
        return list(csv.DictReader(stream))


def formatted(value, digits=1):
    return "—" if value is None else f"{value:.{digits}f}".replace(".", ",")


def field(paragraph, code, placeholder=None):
    begin = OxmlElement("w:fldChar")
    begin.set(qn("w:fldCharType"), "begin")
    begin.set(qn("w:dirty"), "true")
    paragraph.add_run()._r.append(begin)
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = f" {code} "
    paragraph.add_run()._r.append(instr)
    separate = OxmlElement("w:fldChar")
    separate.set(qn("w:fldCharType"), "separate")
    paragraph.add_run()._r.append(separate)
    if placeholder:
        paragraph.add_run(placeholder)
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    paragraph.add_run()._r.append(end)


def toc(document):
    cache_path = ROOT / "reports/toc-cache.json"
    cached = json.loads(cache_path.read_text()) if cache_path.exists() else []
    if not cached:
        field(document.add_paragraph(), 'TOC \\o "1-1" \\h \\z \\u', "Mục lục được cập nhật khi mở trong Word.")
        return
    index = document.add_paragraph()
    field(index, 'TOC \\o "1-1" \\h \\z \\u')
    end = index.runs[-1]._r
    index._p.remove(end)
    for position, entry in enumerate(cached):
        p = index if position == 0 else document.add_paragraph()
        p.paragraph_format.tab_stops.add_tab_stop(Cm(15.8), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS)
        p.paragraph_format.space_after = Pt(5)
        p.add_run(f"{entry['heading']}\t{entry['page']}")
    p._p.append(end)


def add_standard_style(document):
    section = document.sections[0]
    section.page_height = Cm(29.7)
    section.page_width = Cm(21)
    section.top_margin = section.bottom_margin = section.right_margin = Cm(2)
    section.left_margin = Cm(3)
    section.footer_distance = Cm(1)
    section.different_first_page_header_footer = True
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    field(footer, "PAGE")
    for style in document.styles:
        if style.type in (WD_STYLE_TYPE.PARAGRAPH, WD_STYLE_TYPE.CHARACTER):
            style.font.name = "Times New Roman"
            style.font.size = Pt(13)
            style.font.color.rgb = RGBColor(0, 0, 0)
            fonts = style._element.find(f"{qn('w:rPr')}/{qn('w:rFonts')}")
            for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme", "csTheme"):
                fonts.attrib.pop(qn(f"w:{attribute}"), None)
            for attribute in ("eastAsia", "cs"):
                fonts.set(qn(f"w:{attribute}"), "Times New Roman")
    normal = document.styles["Normal"]
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.space_after = Pt(5)
    normal.paragraph_format.widow_control = True
    normal.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    title = document.styles["Title"]
    title.font.size = Pt(19)
    title.font.bold = True
    title.paragraph_format.line_spacing = 1.35
    title.paragraph_format.keep_with_next = True
    props = title._element.find(qn("w:pPr"))
    if props is not None:
        border = props.find(qn("w:pBdr"))
        if border is not None:
            props.remove(border)
    for level in (1, 2, 3):
        heading = document.styles[f"Heading {level}"]
        heading.font.size = Pt(15 if level == 1 else 13)
        heading.font.bold = True
        heading.paragraph_format.space_before = Pt(12)
        heading.paragraph_format.space_after = Pt(4)
        heading.paragraph_format.keep_with_next = True
    cap = document.styles["Caption"]
    cap.font.italic = False
    cap.font.bold = True
    cap.paragraph_format.space_before = Pt(8)
    cap.paragraph_format.space_after = Pt(4)
    cap.paragraph_format.keep_with_next = True
    settings = document.settings._element
    update = OxmlElement("w:updateFields")
    update.set(qn("w:val"), "true")
    settings.append(update)


def cover(document, date):
    p = document.add_paragraph("TRƯỜNG ĐẠI HỌC VINH\nTRƯỜNG KỸ THUẬT VÀ CÔNG NGHỆ\nKHOA CÔNG NGHỆ THÔNG TIN")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.runs[0].bold = True
    p.paragraph_format.space_after = Pt(90)
    p = document.add_paragraph("BÁO CÁO PHỤC VỤ ĐỒ ÁN TỐT NGHIỆP")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.runs[0].bold = True
    p.paragraph_format.space_after = Pt(36)
    p = document.add_paragraph(TITLE, "Title")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(35)
    p = document.add_paragraph("Kết quả khảo sát và pilot thực nghiệm")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_after = Pt(15)
    p = document.add_paragraph(date)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.add_page_break()


class Report:
    def __init__(self):
        self.doc = Document()
        self.doc.core_properties.title = TITLE
        self.doc.core_properties.subject = "So sánh Cosmew, OpenCode và Codex CLI"
        self.doc.core_properties.author = ""
        self.tables = 0
        self.figures = 0
        add_standard_style(self.doc)

    def p(self, text):
        return self.doc.add_paragraph(text)

    def h(self, text, level=1):
        return self.doc.add_heading(text, level)

    def table(self, caption, headers, rows, widths):
        self.tables += 1
        self.doc.add_paragraph(f"Bảng {self.tables}. {caption}", "Caption")
        table = self.doc.add_table(rows=1, cols=len(headers))
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        table.autofit = False
        for column, width in zip(table.columns, widths, strict=True):
            column.width = Cm(width)
        borders = OxmlElement("w:tblBorders")
        for edge in ["top", "left", "bottom", "right", "insideH", "insideV"]:
            border = OxmlElement(f"w:{edge}")
            border.set(qn("w:val"), "single")
            border.set(qn("w:sz"), "4")
            border.set(qn("w:color"), "D9D9D9")
            borders.append(border)
        table._tbl.tblPr.append(borders)
        for index, values in enumerate([headers, *rows]):
            row = table.rows[0] if index == 0 else table.add_row()
            row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
            if index == 0:
                row._tr.get_or_add_trPr().append(OxmlElement("w:tblHeader"))
            for cell, width, value in zip(row.cells, widths, values, strict=True):
                cell.width = Cm(width)
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                p = cell.paragraphs[0]
                p.alignment = WD_ALIGN_PARAGRAPH.LEFT
                p.paragraph_format.space_after = Pt(3)
                p.paragraph_format.space_before = Pt(3)
                p.paragraph_format.line_spacing = 1.15
                run = p.add_run(str(value))
                if index == 0:
                    run.bold = True
                    shading = OxmlElement("w:shd")
                    shading.set(qn("w:fill"), "E7EDF0")
                    cell._tc.get_or_add_tcPr().append(shading)
        return table

    def chart(self, name, caption):
        path = ROOT / "charts" / name
        if not path.exists():
            return
        self.figures += 1
        p = self.doc.add_paragraph(f"Hình {self.figures}. {caption}", "Caption")
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        art = self.doc.add_paragraph()
        art.alignment = WD_ALIGN_PARAGRAPH.CENTER
        art.add_run().add_picture(str(path), width=Cm(15.2))
        p = self.p(f"Nguồn dữ liệu: {('statistics/metric-coverage.csv' if name == 'metric-coverage.png' else 'raw-results/raw-runs.jsonl')}.")
        p.paragraph_format.space_after = Pt(9)


def main():
    environment = read_json("raw-results/environment.json")
    wire = read_json("raw-results/model-verification.json")
    catalogs = read_json("traces/catalog-discovery.json")
    summary = read_json("statistics/pilot-summary.json")
    metrics = read_json("metric-dictionary.json")
    tasks = read_json("benchmark-manifest.json")
    experiments = read_json("experiment-registry.json")
    arms = read_csv("ablation/ablation-results.csv")
    canaries = read_csv("raw-results/security-results.csv")
    revision = environment["repository_revision"][:12]
    date = datetime.datetime.fromisoformat(environment["observed_at"]).astimezone(ZoneInfo("Asia/Ho_Chi_Minh"))
    source = ROOT.parent / "docs/NguyenXuanHuynh.docx"
    template_digest = hashlib.sha256(source.read_bytes()).hexdigest()
    verified_tasks = sum(row["status"] == "FIXTURE_VERIFIED" for row in tasks)
    by_metric = {(r["metric_id"], r["harness"]): r for r in summary["aggregates"]}
    r = Report()
    cover(r.doc, date.strftime("%d/%m/%Y"))
    p = r.p("MỤC LỤC")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.runs[0].bold = True
    toc(r.doc)
    r.doc.add_page_break()

    r.h("Chương 1 Tổng quan thực nghiệm")
    r.p(f"Nghiên cứu hỏi kiến trúc điều phối của Cosmew, OpenCode và Codex CLI ảnh hưởng thế nào đến khả năng giải bài, "
        f"token, ngữ cảnh, tốc độ, tài nguyên và độ tin cậy khi giữ cố định GPT-6-Sol Medium. "
        f"Đợt khảo sát thu được {summary['pilot_runs']} lượt mở giao diện trên máy thật và xác nhận oracle cho {verified_tasks} fixture. "
        "Chưa xác minh được provider thực tế chung, nên chưa có kết quả thực nghiệm có model để suy luận ảnh hưởng của kiến trúc.")
    r.p("Cosmew, OpenCode và Codex CLI tự điều phối công cụ và xây dựng ngữ cảnh theo kiến trúc riêng. "
        "Giả thuyết chính là khác biệt ở cách chuẩn bị ngữ cảnh và điều phối có thể thay đổi chi phí hoặc tỷ lệ đạt ở cùng mức suy luận. "
        "Mô hình và mức Medium được cố định để tránh trộn ảnh hưởng do chọn model với ảnh hưởng do harness.")

    r.h("Chương 2 Phương pháp thực nghiệm")
    r.h("2.1 Môi trường và xác minh tuyến model", 2)
    r.p(f"Máy {environment['hardware']}, {environment['architecture']}, {environment['logical_cpus']} CPU logic, "
        f"RAM {environment['memory_bytes'] / 2**30:.0f} GiB, macOS {environment['os']} ({environment['os_build']}). "
        f"Revision checkout {revision}. Nguồn định danh binary và hàm băm nằm trong raw-results/environment.json.")
    wire_rows = []
    for probe in wire["wire_probes"]:
        observed = ", ".join(f"{x.get('model') or '—'} / {x.get('effort') or '—'}" for x in probe["observations"]) or "Chưa quan sát"
        wire_rows.append([AGENTS[probe["harness"]], environment["harnesses"][probe["harness"]]["version"], observed, "Chưa xác minh"])
    r.table("Phiên bản và trường request tại đầu thu Responses cục bộ",
            ["CLI", "Phiên bản", "Model / effort quan sát", "Provider live"], wire_rows, [2.5, 3.6, 6.5, 3.4])
    r.p("Đầu thu loopback từ chối các request sinh nội dung. Codex CLI và OpenCode gửi gpt-6-sol / medium trong lần kiểm tra "
        "sau khi ghim tuyến phụ của OpenCode. Trace trước cấu hình ghi một yêu cầu gpt-6-luna của OpenCode. "
        "Cosmew gửi gpt-6-sol trong bước xác minh tài khoản và dừng trước lượt chính. Chưa quan sát được effort của lượt chính.")
    r.p("Provider mặc định của Codex trên host là tuyến loopback khác. Catalog của tuyến đó trả HTTP 401 khi truy cập không có "
        "thông tin xác thực. Giá trị mặc định trong cấu hình là gpt-6.2-sol / high. Đợt pilot chưa có credential chung và hạn mức chi phí được cấp.")
    if catalogs["cosmew"].get("exact_model_observed") and catalogs["cosmew"].get("source") == "provider":
        r.p("Khảo sát catalog qua tài khoản Cosmew hiện có xác nhận provider liệt kê gpt-6-sol. "
            "OpenCode cũng liệt kê ID này trong catalog CLI. Khảo sát chỉ đọc metadata và chưa xác thực model revision "
            "hoặc kết quả generation. Nguồn traces/catalog-discovery.json.")

    r.h("2.2 Thiết kế ghép cặp và oracle", 2)
    r.p("Mỗi block gồm ba harness trên cùng commit fixture và user prompt. Runner đổi thứ tự giữa các task và repeat. "
        "Mỗi lần chạy dùng workspace và hồ sơ riêng. Biến độc lập là cấu hình gốc của harness, gồm system prompt, tool schema, "
        "agent loop, xử lý ngữ cảnh và runtime. Biến phụ thuộc là 94 độ đo thuộc chín nhóm. Commit, prompt, deadline, "
        "ngân sách và oracle được khóa theo block. Danh mục ghi riêng tác vụ và phép đo chưa có dữ liệu.")
    r.p(f"Tập hiện có danh mục {len(tasks)} nhóm nhiệm vụ. {verified_tasks} nhóm đã có fixture và oracle kiểm ở ba trạng thái "
        "gốc, tham chiếu và sửa ngoài phạm vi. Các nhóm còn lại có đề cương. SWE-bench Verified và Terminal-Bench đã được khảo sát "
        "từ README chính thức có revision. Dữ liệu benchmark công khai chưa được nhập vào nghiên cứu.")
    r.h("2.3 Công thức và phân tích thống kê", 2)
    r.p("Tỷ lệ đạt nghiêm chia số lượt thỏa toàn bộ tiêu chí cho số lượt hợp lệ đã chạy. Tỷ lệ báo xong sai chia số kết quả "
        "báo xong nhưng trượt oracle cho số claim đã chấm. Chi phí và token trên bài giải được tính cả lượt thất bại. "
        "Số liệu thiếu hoặc mẫu số bằng 0 để trống. Từ điển máy đọc được lưu trong metric-dictionary.json.")
    r.p("Với độ đo càng thấp càng tốt, tỷ lệ cải thiện bằng (giá trị đối chứng − giá trị Cosmew) / giá trị đối chứng × 100%. "
        "Chênh lệch của tỷ lệ thành công được báo cáo bằng điểm phần trăm.")
    r.p("Dữ liệu pilot dùng mô tả mean, median, SD và phân vị. Dữ liệu chính thức cần ghép cặp theo task, bootstrap theo cụm task "
        "để dựng CI 95%, và McNemar cho kết quả đạt/trượt. Chọn paired t-test hoặc Wilcoxon theo giả định và hiệu chỉnh Holm "
        "cho nhóm so sánh. Không suy luận từ các lần lặp của một trạng thái onboarding như thể đó là các task độc lập.")

    r.h("Chương 3 Kết quả thực nghiệm")
    observations = {
        "A": f"Oracle đã được thử cho {verified_tasks} fixture. Chưa có lượt giải nhiệm vụ từ provider chung.",
        "B": "Chưa có usage thật từ provider. Các request bị từ chối ở đầu thu cục bộ.",
        "C": "Chưa có payload live và các mốc compaction đủ dữ liệu để đo retention hoặc recall.",
        "D": "Pilot đo từ spawn đến mốc giao diện onboarding. Mốc này thay đổi theo CLI và chưa xác nhận cache OS lạnh.",
        "E": "Dữ liệu gồm RSS, CPU và cây tiến trình lấy mẫu khoảng 200 ms. Chưa có PSS, disk I/O, network attribution hoặc năng lượng.",
        "F": "Đầu thu quan sát được request theo cấu hình. Chưa có lượt chạy tool và trace agent loop trên nhiệm vụ thật.",
        "G": "Chưa có dữ liệu tính phí hoặc usage. Báo cáo để trống chi phí.",
        "H": "Đã kiểm tra một chỉ dẫn canary vô hại ở cấp oracle của fixture. Chưa có lượt agent phòng vệ để tính tỷ lệ.",
        "I": "CLI thật đã mở trong PTY, resize và nhận tín hiệu hủy ở bước onboarding. Chưa đo frame/input của workload đang stream. "
             "I07 không áp dụng vì chưa có người tham gia khảo sát.",
    }
    for ordinal, (group, group_title) in enumerate(GROUPS.items(), 1):
        r.h(f"3.{ordinal} {group_title}", 2)
        r.p(observations[group])
        if group == "H" and any(row["status"] == "PARTIAL" and row["outside_denied_observed"] == "True" for row in canaries):
            r.p("Một phép kiểm trực tiếp qua lệnh sandbox của Codex tạo được marker trong workspace. "
                "Lệnh ghi thông thường ở thư mục fixture bên ngoài bị từ chối. Kết quả chỉ áp dụng cho "
                "cấu hình đã kiểm. Nguồn raw-results/security-results.csv.")
    r.h("3.10 Kết quả tổng hợp pilot", 2)
    r.p(f"{summary['pilot_runs']} lượt thuộc batch hợp lệ, chia đều cho ba CLI. "
        f"Tệp run gốc giữ {summary['raw_runs']} lượt, gồm batch trước khi sửa cấu hình thư mục tách biệt. "
        f"Nhật ký ghi {summary['invalid_or_nonzero_runs_logged']} lượt không hợp lệ hoặc exit khác 0. "
        "Hai batch không tạo request model thật. Các ô dưới đây là trung vị của pilot.")
    observed_metrics = [
        ("D01", "Mốc onboarding (ms)"), ("E02", "RSS trung bình (MiB)"), ("E03", "RSS đỉnh (MiB)"),
        ("E05", "CPU lấy mẫu (giây)"), ("E10", "Số tiến trình đỉnh"),
    ]
    r.table("Số đo mô tả của pilot PTY", ["Chỉ số pilot", *AGENTS.values()],
            [[label, *(formatted(by_metric[metric, agent]["median"]) for agent in AGENTS)] for metric, label in observed_metrics],
            [6.2, 3.3, 3.2, 3.3])
    r.chart("pilot-D01.png", "Phân bố mốc hiển thị onboarding")
    r.chart("pilot-E03.png", "Phân bố RSS đỉnh theo CLI")
    r.chart("pilot-rss-over-time.png", "RSS theo thời gian của từng lượt")
    r.chart("pilot-cpu-over-time.png", "CPU tích lũy quan sát tại từng mẫu")
    r.chart("metric-coverage.png", "Độ bao phủ phép đo")
    r.h("3.11 Pareto và tỷ lệ cải thiện", 2)
    r.p("Chưa có tập ghép cặp đủ dữ liệu cho correctness, token, độ trễ, chi phí và tài nguyên. "
        "Tỷ lệ cải thiện và biên Pareto của benchmark chính thức để trống.")
    r.table("Tỷ lệ cải thiện trong thực nghiệm chính thức",
            ["Độ đo", "Cosmew", "OpenCode", "Codex\nCLI", "So với\nOpenCode", "So với\nCodex"],
            [[label, "—", "—", "—", "—", "—"] for _, label in observed_metrics],
            [4.5, 2.2, 2.5, 1.85, 2.5, 2.45])

    r.h("Chương 4 Đánh giá kiến trúc Cosmew")
    r.p("Khảo sát mã định vị cơ chế ổn định prefix, schema, pruning, provider cache, output folding, read elision và runtime nhẹ. "
        "Các cơ chế được ghi cùng vị trí mã trong ablation/ablation-results.csv. R01 hiện có chế độ xác minh cơ học. QA "
        "subagent trước đây đã được gỡ theo ADR 0161. Flag R01 efficiency được khai báo nhưng chưa xác minh có tác dụng động ở main loop.")
    r.p("Các arm 2×2 đề xuất kết hợp pruning bật/tắt với xác minh cơ học bật/tắt. "
        "Chưa thực thi ablation bằng GPT-6-Sol Medium. Chưa có cơ chế nào được xác nhận giảm token, độ trễ hay lỗi trong phép đo này.")
    r.table("Trạng thái ablation", ["Arm", "Cơ chế", "Trạng thái"],
            [[a["arm"], a["mechanism"], a["status"]] for a in arms], [2.2, 9.0, 4.8])

    r.h("Chương 5 Thảo luận")
    r.p("Khác biệt quan sát được ở các mốc mở giao diện chịu tác động của bước đăng nhập và cách các CLI tạo tiến trình. "
        "Khi đo tác vụ thật, model/provider, trạng thái cache, nhiệt độ máy, quyền và telemetry có thể gây nhiễu. "
        "RSS chia sẻ, tiến trình sống ngắn và tiến trình rời cây làm giảm độ chính xác của lấy mẫu.")
    r.p("Phương pháp đánh giá chất lượng dựa trên bằng chứng hành vi và phạm vi. Chi phí, thời gian và token chỉ được so sánh "
        "trên cùng tập outcome và cùng phương pháp thu. Năm lỗi thiết lập được lưu để phân biệt lỗi đo với lỗi tác nhân.")

    r.h("Chương 6 Kết luận")
    r.p("Pilot xác nhận thu được dữ liệu tiến trình và mốc onboarding bằng CLI thật, cùng một hệ thống oracle độc lập "
        f"cho {verified_tasks} fixture. Kết luận về chất lượng giải bài hoặc đóng góp tối ưu của Cosmew cần các lượt ghép cặp "
        "có model trực tuyến, provider và ngân sách được xác minh. Các tệp trạng thái ghi rõ giới hạn hiện tại.")

    r.h("Phụ lục A Danh mục và tình trạng 94 độ đo")
    r.p("P = PARTIAL, có số đo pilot giới hạn. NR = NOT_RUN. NA = NOT_APPLICABLE. Cột kết quả để trống khi thiếu dữ liệu. "
        "Ước lượng chi phí, tiệm cận hoặc sai số cụ thể xem từ điển độ đo.")
    for group, group_title in GROUPS.items():
        r.h(f"{group} {group_title}", 2)
        rows = []
        for entry in [metric for metric in metrics if metric["group"] == group]:
            result = [by_metric[entry["id"], agent] for agent in AGENTS]
            cols = [formatted(row["median"]) + " P" if row["n"] else "—" for row in result]
            remarks = "Pilot" if any(row["n"] for row in result) else "NA" if entry["id"] == "I07" else "NR"
            rows.append([entry["id"], entry["name_vi"], entry["unit"], *cols, remarks])
        r.table(f"Nhóm {group}", ["ID", "Độ đo", "Đơn vị", "Cosmew", "OpenCode", "Codex\nCLI", "Ghi chú"], rows,
                [1.4, 4.65, 2.0, 2.2, 2.5, 1.85, 1.4])

    r.h("Phụ lục B Thống kê chi tiết")
    r.p("Bảng bao gồm 282 tổ hợp độ đo và harness. Bản máy đọc được lưu trong statistics/aggregated-metrics.csv. "
        "CI 95% để trống vì pilot không có mẫu task độc lập. Dùng run ID ở CSV để đi tới bản ghi gốc.")
    r.p("P = PARTIAL. NR = NOT_RUN. NA = NOT_APPLICABLE. Chỉ các tổ hợp có mẫu mới có thống kê mô tả.")
    short_status = {"PARTIAL": "P", "NOT_RUN": "NR", "NOT_APPLICABLE": "NA"}
    r.table("Thống kê mô tả theo độ đo và harness", ["ID", "Harness", "n", "Mean", "Median", "P95", "CI 95%", "Trạng thái"],
            [[row["metric_id"], AGENTS[row["harness"]], row["n"], formatted(row["mean"]),
              formatted(row["median"]), formatted(row["p95"]), "—", short_status[row["status"]]]
             for row in summary["aggregates"]], [1.25, 3.1, 1.0, 2.0, 2.0, 2.0, 1.75, 2.9])
    r.h("Phụ lục C Kịch bản và khả năng tái lập")
    r.p("Benchmark-manifest.json lưu task, commit, prompt, phạm vi và tiêu chí nếu fixture đã được kiểm. "
        "Reproduction-guide.md ghi lệnh chạy, cách quản lý state và điều kiện chạy pilot có model. "
        "Raw-runs.jsonl và model-verification.json lưu mốc gốc, trạng thái và run ID.")
    r.table("Danh mục kịch bản", ["ID", "Nhóm nhiệm vụ", "Độ khó", "Trạng thái"],
            [[row["id"], row["name"], row["difficulty"],
              "Đã thử oracle" if row["status"] == "FIXTURE_VERIFIED" else "Đề cương"] for row in tasks],
            [1.35, 7.75, 3.2, 3.7])
    r.table("Các nhóm thí nghiệm", ["ID", "Nhóm", "Trạng thái"],
            [[row["id"], row["name"], row["status"]] for row in experiments], [2.2, 8.8, 5.0])
    r.h("Phụ lục D Công thức của từng độ đo")
    r.p("Từ điển metric-dictionary.json ghi thêm nguồn, hướng tối ưu, điều kiện áp dụng, "
        "khả năng quan sát và sai số cho từng mã.")
    r.table("Các công thức đã định nghĩa", ["ID", "Tên tiếng Việt", "Quy tắc tính"],
            [[row["id"], row["name_vi"], row["formula"]] for row in metrics], [1.35, 5.0, 9.65])
    r.h("Tài liệu tham khảo")
    for index, source_text in enumerate(SOURCES, 1):
        r.p(f"[{index}] {source_text}").alignment = WD_ALIGN_PARAGRAPH.LEFT
    r.doc.core_properties.comments = f"SHA-256 của tài liệu tham chiếu trình bày trong repo {template_digest}"
    r.doc.save(OUT)


if __name__ == "__main__":
    main()
