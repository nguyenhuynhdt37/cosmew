import type {ImageModelCandidate, ImageModelStatus, ImageSelectionSource, Selection} from '@cosmew/contracts';
import type {OpenDialogSelectOption} from '../../ui/dialog/open-dialog-select/types';
import type {UiThemeToken} from '../../ui/tokens/ui-theme';
import type {TranslateFn} from './types';

export type ImageModelChoice = Selection | null;

export function isSameSelection(
  selection: Selection | null | undefined,
  candidate: Pick<ImageModelCandidate, 'accountId' | 'modelId'>,
): boolean {
  return Boolean(selection && selection.accountId === candidate.accountId && selection.modelId === candidate.modelId);
}

export function tierCategory(tier: number, tr: TranslateFn): string {
  switch (tier) {
    case 1:
      return tr('Tier 1 — Gemini / Imagen', 'Tầng 1 — Gemini / Imagen');
    case 2:
      return tr('Tier 2 — OpenAI', 'Tầng 2 — OpenAI');
    case 3:
      return tr('Tier 3 — OpenRouter / Gateway', 'Tầng 3 — OpenRouter / Gateway');
    default:
      return tr('Tier 4 — xAI', 'Tầng 4 — xAI');
  }
}

export function imageSourceLabel(source: ImageSelectionSource, tr: TranslateFn): string {
  switch (source) {
    case 'explicit':
      return tr('explicit', 'chỉ định');
    case 'pinned':
      return tr('pinned', 'đã ghim');
    case 'config':
      return tr('config', 'cấu hình');
    case 'active-account':
      return tr('active-account', 'tài khoản đang dùng');
    case 'priority-ranked':
      return tr('priority-ranked', 'xếp hạng ưu tiên');
  }
}

export function accountStatusLabel(status: ImageModelCandidate['accountStatus'], tr: TranslateFn): string {
  switch (status) {
    case 'valid':
      return tr('Valid', 'Hợp lệ');
    case 'unvalidated':
      return tr('Unverified', 'Chưa xác minh');
    case 'invalid':
      return tr('Invalid', 'Không hợp lệ');
    case 'logged-out':
      return tr('Signed out', 'Đã đăng xuất');
  }
}

export function candidateFooter(
  candidate: ImageModelCandidate,
  isPinned: boolean,
  isResolved: boolean,
  tr: TranslateFn,
): {label: string; tone: UiThemeToken} {
  if (isPinned) return {label: tr('Pinned', 'Đã ghim'), tone: 'success'};
  if (isResolved) return {label: tr('Active', 'Đang dùng'), tone: 'accent'};
  if (candidate.activeAccount) return {label: tr('Active acct', 'TK đang dùng'), tone: 'path'};
  if (candidate.accountStatus === 'valid') return {label: tr('Valid', 'Hợp lệ'), tone: 'dim'};
  if (candidate.accountStatus === 'unvalidated') return {label: tr('Unverified', 'Chưa xác minh'), tone: 'warning'};
  return {label: accountStatusLabel(candidate.accountStatus, tr), tone: 'error'};
}

export function imageModelSubtitle(status: ImageModelStatus, tr: TranslateFn): string {
  if (status.resolved) {
    const {candidate, source} = status.resolved;
    return `${candidate.accountAlias} · ${candidate.modelId} (${imageSourceLabel(source, tr)})`;
  }
  if (status.pinned) {
    return tr(`Pinned: ${status.pinned.modelId} (unavailable)`, `Đã ghim: ${status.pinned.modelId} (không khả dụng)`);
  }
  return tr('No image-capable account signed in', 'Chưa đăng nhập tài khoản hỗ trợ tạo ảnh');
}

export function buildAutoOption(status: ImageModelStatus, tr: TranslateFn): OpenDialogSelectOption<ImageModelChoice> {
  const isAuto = status.pinned === null;
  const pinnedMissing =
    status.pinned !== null && !status.candidates.some(candidate => isSameSelection(status.pinned, candidate));
  const fallbackText = status.fallbackEnabled ? tr('enabled', 'bật') : tr('disabled', 'tắt');
  const configuredText = status.configuredModel ?? tr('none', 'không');
  const detail: string[] = [
    tr(
      'Order: Pinned / Config → Active account → Gemini Image > OpenAI > Gateway > xAI',
      'Thứ tự: Ghim / Cấu hình → Tài khoản đang dùng → Gemini Image > OpenAI > Gateway > xAI',
    ),
    `${tr('Configured default', 'Mặc định cấu hình')}: ${configuredText} · ${tr('Fallback on failure', 'Dự phòng khi lỗi')}: ${fallbackText}`,
  ];
  if (pinnedMissing && status.pinned) {
    detail.push(
      tr(
        `Pinned model (${status.pinned.modelId}) is currently unavailable. Select Auto priority to unpin.`,
        `Mô hình đã ghim (${status.pinned.modelId}) hiện không khả dụng. Chọn Tự động theo ưu tiên để bỏ ghim.`,
      ),
    );
  } else if (status.resolved) {
    const {candidate, source} = status.resolved;
    detail.push(
      `${tr('Effective model', 'Mô hình đang hiệu lực')}: ${candidate.accountAlias} · ${candidate.modelId} (${imageSourceLabel(source, tr)})`,
    );
  } else {
    detail.push(
      tr(
        'No image-capable accounts signed in. Run /connect to sign in to Google Gemini, OpenAI, OpenRouter, xAI, or a gateway.',
        'Chưa đăng nhập tài khoản hỗ trợ tạo ảnh. Chạy /connect để đăng nhập Google Gemini, OpenAI, OpenRouter, xAI hoặc gateway.',
      ),
    );
  }
  return {
    id: 'auto',
    value: null,
    title: tr('Auto priority (4-tier)', 'Tự động theo ưu tiên (4 tầng)'),
    description: tr(
      'Pinned / Config → Active account → Gemini Image > OpenAI > Gateway > xAI',
      'Ghim / Cấu hình → Tài khoản đang dùng → Gemini Image > OpenAI > Gateway > xAI',
    ),
    category: tr('Automatic', 'Tự động'),
    current: isAuto,
    footer: isAuto ? tr('Active', 'Đang dùng') : tr('Auto', 'Tự động'),
    footerTone: isAuto ? 'success' : 'dim',
    searchText: 'auto priority default automatic clear reset 4-tier tu dong uu tien tự động ưu tiên',
    detail,
  };
}

export function buildCandidateOption(
  candidate: ImageModelCandidate,
  index: number,
  status: ImageModelStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<ImageModelChoice> {
  const isPinned = isSameSelection(status.pinned, candidate);
  const isResolved = isSameSelection(status.resolved?.candidate, candidate);
  const footer = candidateFooter(candidate, isPinned, isResolved, tr);
  const catalogText = candidate.catalogVerified ? tr('verified', 'đã xác minh') : tr('preset', 'mặc định');
  const fallbackText = status.fallbackEnabled ? tr('enabled', 'bật') : tr('disabled', 'tắt');
  const tags: string[] = [
    `${tr('Tier', 'Tầng')} ${candidate.tier}`,
    `${tr('Account status', 'Trạng thái tài khoản')}: ${accountStatusLabel(candidate.accountStatus, tr)}`,
  ];
  if (candidate.configuredDefault) tags.push(tr('configured default', 'mặc định cấu hình'));
  if (candidate.activeAccount) tags.push(tr('active account', 'tài khoản đang dùng'));

  return {
    id: `candidate:${candidate.accountId}:${candidate.modelId}`,
    value: {accountId: candidate.accountId, modelId: candidate.modelId},
    title: `#${index + 1} ${candidate.modelId}`,
    description: `${candidate.accountAlias} · ${candidate.providerName} · ${tr(`Tier ${candidate.tier}`, `Tầng ${candidate.tier}`)} (${candidate.wire})`,
    category: tierCategory(candidate.tier, tr),
    current: isPinned,
    footer: footer.label,
    footerTone: footer.tone,
    searchText: [
      candidate.accountAlias,
      candidate.providerId,
      candidate.providerName,
      candidate.modelId,
      candidate.modelName,
      candidate.wire,
      `tier ${candidate.tier}`,
      `tầng ${candidate.tier}`,
      `tang ${candidate.tier}`,
    ].join(' '),
    detail: [
      `${tr('Account', 'Tài khoản')}: ${candidate.accountAlias} (${candidate.providerName}) · ${tr('Wire', 'Giao thức')}: ${candidate.wire} · ${tr('Score', 'Điểm')}: ${candidate.score}`,
      `${tr('Catalog', 'Danh mục')}: ${catalogText} · ${tr('Fallback', 'Dự phòng')}: ${fallbackText}`,
      tags.join(' · '),
    ],
  };
}

export function buildImageModelOptions(
  status: ImageModelStatus,
  tr: TranslateFn,
): OpenDialogSelectOption<ImageModelChoice>[] {
  if (status.candidates.length === 0 && status.pinned === null) return [];
  return [
    buildAutoOption(status, tr),
    ...status.candidates.map((candidate, index) => buildCandidateOption(candidate, index, status, tr)),
  ];
}
