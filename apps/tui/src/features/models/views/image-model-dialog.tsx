/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal} from 'solid-js';
import type {ImageModelCandidate, ImageModelStatus, ImageSelectionSource, Selection} from '@cosmew/contracts';
import {useClientState} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient} from '../../../platform/client-call';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import {useDialogSize, useDialogTask} from '../../../ui/dialog/picker-dialog';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';

export interface ImageModelDialogProps {
  width?: number;
  initialQuery?: string;
  onChanged?: () => void;
  onClose?: () => void;
  isStreaming?: boolean;
}

type ImageModelChoice = Selection | null;
type Translate = (en: string, vi: string) => string;

function isSameSelection(
  selection: Selection | null | undefined,
  candidate: Pick<ImageModelCandidate, 'accountId' | 'modelId'>,
): boolean {
  return Boolean(selection && selection.accountId === candidate.accountId && selection.modelId === candidate.modelId);
}

function tierCategory(tier: number, tr: Translate): string {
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

function sourceLabel(source: ImageSelectionSource, tr: Translate): string {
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

function accountStatusLabel(status: ImageModelCandidate['accountStatus'], tr: Translate): string {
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

function candidateFooter(
  candidate: ImageModelCandidate,
  isPinned: boolean,
  isResolved: boolean,
  tr: Translate,
): {label: string; tone: UiThemeToken} {
  if (isPinned) return {label: tr('Pinned', 'Đã ghim'), tone: 'success'};
  if (isResolved) return {label: tr('Active', 'Đang dùng'), tone: 'accent'};
  if (candidate.activeAccount) return {label: tr('Active', 'Đang dùng'), tone: 'path'};
  if (candidate.accountStatus === 'valid') return {label: tr('Valid', 'Hợp lệ'), tone: 'dim'};
  if (candidate.accountStatus === 'unvalidated') return {label: tr('Unverified', 'Chưa xác minh'), tone: 'warning'};
  return {label: accountStatusLabel(candidate.accountStatus, tr), tone: 'error'};
}

function buildAutoOption(status: ImageModelStatus, tr: Translate): OpenDialogSelectOption<ImageModelChoice> {
  const isAuto = status.pinned === null;
  const fallbackText = status.fallbackEnabled ? tr('enabled', 'bật') : tr('disabled', 'tắt');
  const configuredText = status.configuredModel ?? tr('none', 'không');
  const detail: string[] = [
    tr(
      'Order: Pinned / Config → Active account → Gemini Image > OpenAI > Gateway > xAI',
      'Thứ tự: Ghim / Cấu hình → Tài khoản đang dùng → Gemini Image > OpenAI > Gateway > xAI',
    ),
    `${tr('Configured default', 'Mặc định cấu hình')}: ${configuredText} · ${tr('Fallback on failure', 'Dự phòng khi lỗi')}: ${fallbackText}`,
  ];
  if (status.resolved) {
    const {candidate, source} = status.resolved;
    detail.push(
      `${tr('Effective model', 'Mô hình đang hiệu lực')}: ${candidate.accountAlias} · ${candidate.modelId} (${sourceLabel(source, tr)})`,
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
    searchText: 'auto priority default clear reset 4-tier tu dong uu tien',
    detail,
  };
}

function buildCandidateOption(
  candidate: ImageModelCandidate,
  index: number,
  status: ImageModelStatus,
  tr: Translate,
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
    ].join(' '),
    detail: [
      `${tr('Account', 'Tài khoản')}: ${candidate.accountAlias} (${candidate.providerName}) · ${tr('Wire', 'Giao thức')}: ${candidate.wire} · ${tr('Score', 'Điểm')}: ${candidate.score}`,
      `${tr('Catalog', 'Danh mục')}: ${catalogText} · ${tr('Fallback', 'Dự phòng')}: ${fallbackText}`,
      tags.join(' · '),
    ],
  };
}

export function ImageModelDialog(props: ImageModelDialogProps) {
  const {client, revision} = useClientState();
  const overlay = useOverlay();
  const tr = useTranslateText();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const [localRevision, setLocalRevision] = createSignal(0);

  const status = createMemo<ImageModelStatus>(() => {
    revision();
    localRevision();
    return client.imageModelStatus();
  });

  const subtitle = createMemo(() => {
    const current = status();
    if (!current.resolved) {
      return tr('No image-capable account signed in', 'Chưa đăng nhập tài khoản hỗ trợ tạo ảnh');
    }
    const {candidate, source} = current.resolved;
    return `${candidate.accountAlias} · ${candidate.modelId} (${sourceLabel(source, tr)})`;
  });

  const options = createMemo<OpenDialogSelectOption<ImageModelChoice>[]>(() => {
    const current = status();
    if (current.candidates.length === 0 && current.pinned === null) return [];
    return [
      buildAutoOption(current, tr),
      ...current.candidates.map((candidate, index) => buildCandidateOption(candidate, index, current, tr)),
    ];
  });

  const currentValue = createMemo<ImageModelChoice | undefined>(() => options().find(option => option.current)?.value);

  const notice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy()) {
      return {
        text: tr('Saving image model selection…', 'Đang lưu lựa chọn mô hình tạo ảnh…'),
        tone: 'info',
        busy: true,
      };
    }
    const message = task.message();
    return message ? {text: message, tone: 'error'} : undefined;
  });

  const handleClose = () => {
    if (props.onClose) props.onClose();
    else overlay.close();
  };

  const handleSelect = (option: OpenDialogSelectOption<ImageModelChoice>) => {
    void task.run(async () => {
      await callClient(client, 'selectImageModel', option.value);
      setLocalRevision(value => value + 1);
      props.onChanged?.();
      handleClose();
    });
  };

  return (
    <OpenDialogSelect
      title={tr('Image generation model', 'Mô hình tạo ảnh')}
      subtitle={subtitle()}
      searchInTitle={false}
      filterable={options().length > 0}
      initialQuery={props.initialQuery}
      placeholder={tr('Filter by model, account, provider, or tier…', 'Lọc theo mô hình, tài khoản, nhà cung cấp…')}
      options={options()}
      current={currentValue()}
      emptyText={tr(
        'No image-capable accounts signed in. Run /connect to sign in to Google Gemini, OpenAI, OpenRouter, xAI, or configure a gateway image model.',
        'Chưa đăng nhập tài khoản hỗ trợ tạo ảnh. Chạy /connect để đăng nhập Google Gemini, OpenAI, OpenRouter, xAI hoặc cấu hình gateway có mô hình ảnh.',
      )}
      noMatchText={tr('No matching image models', 'Không tìm thấy mô hình tạo ảnh phù hợp')}
      notice={notice()}
      selectLabel={active =>
        !active ? undefined : active.value === null ? tr('use auto', 'dùng tự động') : tr('pin model', 'ghim mô hình')
      }
      onSelect={handleSelect}
      onClose={handleClose}
      width={size.width}
      isActive={!task.busy()}
    />
  );
}
