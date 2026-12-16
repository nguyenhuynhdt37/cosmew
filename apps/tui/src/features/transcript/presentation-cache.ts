import {renderCache} from '../../ui/primitives/render-cache';
import type {TranscriptItem} from './model';

const MAX_RETAINED_WEIGHT = 4 * 1024 * 1024;

/** Đếm toàn bộ payload mục được giữ lại, bao gồm tham số tool và văn bản hook/part. */
export function createPresentationCache<Value>() {
  // Snapshot bản ghi và các payload lồng nhau là bất biến. Do đó đầu vào tool tái sử dụng
  // chỉ tốn một lần duyệt có giới hạn, không phải stringify lại ở mỗi delta.
  const weights = new WeakMap<object, number>();
  const weightOf = (value: unknown, depth = 0): number => {
    if (depth > 64) return MAX_RETAINED_WEIGHT + 1;
    if (typeof value === 'string') return Math.min(MAX_RETAINED_WEIGHT + 1, value.length * 2 + 16);
    if (value === null || typeof value !== 'object') return 8;
    const known = weights.get(value);
    if (known !== undefined) return known;
    // Vòng lặp tham chiếu không phải JSON model hợp lệ; bỏ qua an toàn thay vì đệ quy.
    weights.set(value, MAX_RETAINED_WEIGHT + 1);
    let weight = 32;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      weight += key.length * 2 + 8 + weightOf((value as Record<string, unknown>)[key], depth + 1);
      if (weight > MAX_RETAINED_WEIGHT) break;
    }
    weights.set(value, weight);
    return weight;
  };
  return renderCache<TranscriptItem, Value>(48, {maxWeight: MAX_RETAINED_WEIGHT, weight: item => weightOf(item)});
}
