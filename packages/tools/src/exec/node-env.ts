/**
 * Cosmew mặc định đặt `NODE_ENV` là `production` cho chính nó (apps/cli/src/index.ts) và ghi lại
 * giá trị đã chèn tại đây. Lệnh và hook của người dùng phải thấy môi trường GỐC của họ: giá trị
 * `NODE_ENV=production` bị chèn sẽ làm `npm install` bỏ qua devDependencies trong dự án người dùng.
 * Biến đánh dấu mang giá trị đã chèn để giữ nguyên nếu người dùng tự đổi `NODE_ENV` sau đó.
 * Tiền tố `COSMEW_` giúp loại chính biến đánh dấu này khỏi môi trường host và hook.
 */
export const COSMEW_INJECTED_NODE_ENV = 'COSMEW_INJECTED_NODE_ENV';

/** Đúng khi `NODE_ENV` trong `env` là giá trị Cosmew đã chèn, không phải do người dùng đặt. */
export function isInjectedNodeEnv(env: NodeJS.ProcessEnv): boolean {
  const injected = env[COSMEW_INJECTED_NODE_ENV];
  return injected !== undefined && env.NODE_ENV === injected;
}
