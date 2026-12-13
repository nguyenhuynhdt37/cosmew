import {expect, spyOn, test} from 'bun:test';
import {createClientFixture} from '../../core/testing/client-fixture';
import {dialogFixture} from '../../core/features/picker/test-fixture';
import {ThemeEngine} from '../../theme/theme';
import {DOWN, ENTER, ESC, openSolid} from './solid-session';

test.each([
  ['/resume', 'Mở lại phiên'],
  ['/model', 'Chọn mô hình'],
  ['/tasks', 'Tác vụ nền và tác nhân'],
  ['/context', 'Ngữ cảnh · mức dùng ước tính'],
  ['/mcp invalid', 'Cách dùng: /mcp'],
  ['/hooks invalid', 'Cách dùng: /hooks'],
  ['/extensions invalid', 'Cách dùng: /extensions'],
  ['/plugin install --ref', 'Thiếu giá trị cho --ref'],
] as const)('Vietnamese locale reaches %s', async (command, marker) => {
  const {client} = dialogFixture();
  client.trustWorkspace();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const ui = await openSolid(client, {width: 80, rows: 24});
  try {
    await ui.submit(command);
    await ui.waitFor(marker, 1000);
    expect(ui.frame()).toContain(marker);
  } finally {
    await ui.close();
  }
});

test.each(['light', 'dark'])(`/language in %s theme supports apply, cancel, and restart at 40×15`, async mode => {
  const {client} = createClientFixture();
  const themeEngine = new ThemeEngine({env: {FORCE_COLOR: '3'}});
  await themeEngine.setTheme(mode);
  const options = {width: 40, rows: 15, themeEngine};
  const first = await openSolid(client, options);
  try {
    await first.submit('/language');
    await first.waitFor('Interface language');
    expect(first.frame()).toContain('Tiếng Việt');
    await first.press(DOWN);
    await first.press(ESC);
    expect(client.userPreferences().uiLanguage).toBeUndefined();

    await first.submit('/language');
    await first.waitFor('Interface language');
    await first.press(DOWN);
    await first.press(ENTER);
    expect(client.userPreferences().uiLanguage).toBe('vi');

    await first.submit('/language');
    await first.waitFor('Ngôn ngữ giao diện');
    expect(first.frame()).toMatch(/❯.*Tiếng Việt/);
    for (const line of first.frame().split('\n')) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    await first.press(ESC);
  } finally {
    await first.close();
  }

  const restarted = await openSolid(client, options);
  try {
    await restarted.submit('/language');
    await restarted.waitFor('Ngôn ngữ giao diện');
    expect(restarted.frame()).toMatch(/❯.*Tiếng Việt/);
  } finally {
    await restarted.close();
  }
});

test('/language reports when the new language applies only to the current session', async () => {
  const {client} = createClientFixture();
  const notices = spyOn(client, 'appearanceNotices').mockImplementation(() =>
    client.userPreferences().uiLanguage ? ['Could not save user settings; changes apply for this session only.'] : [],
  );
  const ui = await openSolid(client, {width: 90, rows: 30});
  try {
    await ui.submit('/language');
    await ui.waitFor('Interface language');
    await ui.press(DOWN);
    await ui.press(ENTER);
    const notice = await ui.waitFor('Lựa chọn chỉ áp dụng trong phiên này.');
    expect(notice).toContain('Không lưu được ngôn ngữ.');
    expect(client.userPreferences().uiLanguage).toBe('vi');
  } finally {
    await ui.close();
    notices.mockRestore();
  }
});
