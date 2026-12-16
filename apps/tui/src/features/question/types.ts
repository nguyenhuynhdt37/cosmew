/** Lựa chọn theo từng câu hỏi trong hộp thoại hỏi đáp (ADR 0042). */
export interface QuestionAnswerState {
  /** Dòng dưới con trỏ; `options.length` là dòng "Other" cho phép nhập tự do. */
  cursor: number;
  /** Chỉ số các tùy chọn đã chọn (tối đa một trừ khi câu hỏi cho phép chọn nhiều). */
  chosen: number[];
  /** Văn bản tự do của dòng "Other"; được tính là đã chọn khi không rỗng. */
  other: string;
}

export interface QuestionDialogState {
  questionId: string | null;
  /** Tab câu hỏi đang hiển thị. */
  tab: number;
  answers: QuestionAnswerState[];
  error?: string;
}
