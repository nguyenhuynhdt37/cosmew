# Tái lập nghiên cứu

Dùng Python 3.11 trở lên trên macOS cùng ba CLI theo các phiên bản trong environment.json. Các lệnh dưới đây chạy từ gốc checkout. Chạy tuần tự và tránh workload nặng khác khi đo tài nguyên.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/runners/fixtures.py
PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/runners/preflight.py
PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/statistics/analyze.py
PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/runners/controlled.py --list --tasks T01 T05 --repeats 5
```

Preflight sử dụng đầu thu Responses loopback từ chối sinh nội dung và CLI thật trong PTY. Không chuyển tiếp request model. Mỗi lần chạy thêm một batch JSONL có run ID độc lập. Giữ các batch trước. Analyzer chọn batch đầy đủ mới nhất, giữ khiếm khuyết trước đó trong bảng lỗi, và không quảng bá số đo onboarding thành kết quả chính thức.

Trước khi chạy controller có model, dùng host đo cô lập đã được cấp và ghi lại thông tin giới hạn chi phí bằng chứng chính thức. Credential của OpenAI Responses được đưa qua biến môi trường OPENAI_API_KEY, giữ riêng ở tiến trình relay. Tệp authorization đặt ngoài workspace và không chứa secret. Tệp ghi trạng thái host đã xác minh trong `isolated_host`, `approved_usd`, `maximum_request_usd` và nguồn `maximum_charge_evidence`. Cận trên phải bao gồm input chưa cache, output, tier và các mục nhà cung cấp định giá cho mọi request sẽ chuyển tiếp. Relay giữ toàn bộ cận trên cho mỗi attempt, kể cả lỗi và retry.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/runners/controlled.py --authorization /absolute/path/approved-budget.json --tasks T01 --repeats 1
```

Nếu block ghép cặp đầu tiên chưa xác minh được response model và usage cho cả ba, controller giữ cả ba kết quả rồi dừng. Live runner hiện ở phạm vi pilot cho các fixture đã qua oracle. Để chuyển sang thực nghiệm chính thức, xác minh telemetry sự kiện cuối CLI, chi phí, isolation và từng khả năng ở manifest. Không đọc số liệu của harness khác vào fixture hay prompt.

Dùng Python bundle của Codex có python-docx và Pillow để dựng lại biểu đồ và Word. Word dùng cấu trúc bìa và phân cấp của mẫu trường trong `docs/NguyenXuanHuynh.docx`, áp dụng lề 3/2/2/2 cm và font 13 theo yêu cầu báo cáo. Khi mở Word, cập nhật mục lục bằng chức năng cập nhật trường nếu ứng dụng chưa làm tự động.

```sh
<python-bundle> benchmarks/charts/render.py
<python-bundle> benchmarks/reports/build_docx.py
```

Phép kiểm canary riêng, không gọi model, chạy từ gốc checkout bằng `PYTHONDONTWRITEBYTECODE=1 python3 benchmarks/runners/canary.py`. Kết quả ghi trong raw-results/security-canary.jsonl.

Có thể tái xuất từ điển bằng `python3 benchmarks/runners/build_dictionary.py`. Discovery catalog đọc riêng qua `python3 benchmarks/collectors/catalog.py` nếu tài khoản dùng cho đợt nghiên cứu còn hiệu lực.

Để kiểm mục lục, render Word thành PDF trong thư mục ngoài bộ artifact; dùng `<python-bundle> benchmarks/reports/cache_toc.py /path/to/report.pdf` rồi dựng và render lại Word. Kiểm page map và số liệu với `python3 benchmarks/runners/audit.py --pdf /path/to/final/report.pdf`.
