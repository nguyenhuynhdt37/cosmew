export interface CodeBlockProps {
  code: string;
  /** Khối mã Markdown đang mở; dùng tô màu tạm có giới hạn cho đến khi đóng. */
  provisional?: boolean;
  language?: string;
  lineNumbers?: boolean;
  width?: number;
  foreground?: string;
  /** Hiện tên ngôn ngữ phía trên mã (mặc định); câu trả lời Markdown ẩn nó giống bản tham chiếu. */
  label?: boolean;
}
