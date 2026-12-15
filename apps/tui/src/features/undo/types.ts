export interface UndoDialogProps {
  width: number;
  onCancel(): void;
  onUndone(draft: string, notice?: string): void;
}
