# R01 — ghi chú nghiên cứu bên ngoài (truy cập 2026-12-01, chưa đọc toàn văn: Needs verification)

## Công trình học thuật (arXiv, chưa bình duyệt)
- Self-verification failures: 249 trajectory agent đã tự kiểm nhưng code hỏng khi đánh giá độc lập, 6 loại lỗi tự kiểm (tên bài và chi tiết: Needs verification).
- DeepSWE — https://arxiv.org/pdf/2607.07946 : verifier kiểm ít hơn → dương tính giả (2 FP, 8 FN / 735 rollout; mẫu nhỏ).
- PASS Is a Claim, Not an Observation — https://arxiv.org/pdf/2610.35950 : lời "đã sửa" của agent cần được kiểm cơ học.
- Can LLM-as-a-Judge Reliably Verify Rubrics in Agentic Scenarios? (RUVERBENCH) — https://arxiv.org/pdf/2606.29920 : nhiễu đáng kể khi kiểm rubric chi tiết.
- Grounded but Not Immune: Confirmation Bias in Agent-as-a-judge — https://arxiv.org/pdf/2611.05662
- When AIs Judge AIs (khảo sát agent-as-a-judge) — https://arxiv.org/pdf/2508.02994 ; gốc: Agent-as-a-judge (2024).
- MIRAGE-Bench (ảo giác của agent) — https://arxiv.org/pdf/2507.21017

## Công cụ
- Codex CLI: hooks (Stop, PostToolUse, SubagentStop), auto-review subagent bằng model riêng (từ ~v0.122, nguồn blog: https://codex.danielvaughan.com/2026/06/09/codex-cli-verification-patterns-ensuring-agent-generated-code-correctness-hooks-review-testing/) — Needs verification trên mã nguồn.
- Claude Code: kiểm frontend qua preview nhúng (desktop) hoặc Chrome DevTools MCP (CLI) — https://www.freecodecamp.org/news/how-to-make-your-coding-agent-check-its-work-in-the-browser/
- OpenCode: không thấy cơ chế kiểm chứng bắt buộc built-in; cộng đồng dùng skill review-work/oracle — https://raw.githubusercontent.com/code-yeongyu/oh-my-openagent/dev/packages/shared-skills/skills/review-work/SKILL.md
- Cảnh báo thực tế: "trang tải được" không phải test; reviewer khác model bắt được điểm mù — https://dev.to/moonrunnerkc/ai-coding-agents-can-verify-some-of-their-work-now-heres-what-they-still-miss-58mc

## Hàm ý thiết kế cho R01
1. Lời khẳng định của model là giả thuyết, bằng chứng phải do host quan sát (exit code, output, ảnh chụp, trạng thái HTTP, màn hình PTY).
2. Không dùng LLM-judge làm nguồn duy nhất; nếu dùng thì có bằng chứng gắn kèm và tách context (giảm thiên kiến xác nhận), tốt nhất kết hợp kiểm xác định.
3. Kiểm hành vi thật (web/TUI/API) phải kiểm đúng thay đổi, không chỉ "khởi động được".
4. Khác biệt có thể tạo: biến các quy ước/skill thành cơ chế có chế độ, ngân sách, chống tự sửa tiêu chí, và có benchmark đối chứng.
