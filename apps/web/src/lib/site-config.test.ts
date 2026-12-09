import {describe, expect, test} from 'bun:test';
import {
  DEFAULT_SITE_URL,
  INSTALL_METHODS,
  PUBLIC_AUTO_COMPACT_PCT,
  PUBLIC_BUILTIN_TOOLS_COUNT,
  PUBLIC_CONTRACT_MINOR,
  PUBLIC_CONTRACT_VERSION,
  PUBLIC_HOOK_EVENTS_COUNT,
  PUBLIC_RELEASE_VERSION,
  PUBLIC_SQLITE_SCHEMA_VERSION,
  getLocaleHref,
  normalizeBasePath,
  normalizeSiteUrl,
  stripBase,
  withBase,
} from './site-config';

describe('site-config deployment helpers', () => {
  test('normalizeSiteUrl handles defaults, trailing slashes, and invalid URLs', () => {
    expect(normalizeSiteUrl()).toBe(DEFAULT_SITE_URL);
    expect(normalizeSiteUrl('  https://cosmew.fit.hcmus.edu.vn///  ')).toBe('https://cosmew.fit.hcmus.edu.vn');
    expect(normalizeSiteUrl('http://localhost:4321/')).toBe('http://localhost:4321');
    expect(() => normalizeSiteUrl('not-a-valid-url')).toThrow('Invalid PUBLIC_SITE_URL');
    expect(() => normalizeSiteUrl('ftp://cosmew.example.com')).toThrow('Unsupported protocol');
  });

  test('normalizeBasePath cleans leading and trailing slashes for root and subpath mounts', () => {
    expect(normalizeBasePath()).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('  ///  ')).toBe('');
    expect(normalizeBasePath('cosmew')).toBe('/cosmew');
    expect(normalizeBasePath('/~student/cosmew/')).toBe('/~student/cosmew');
  });

  test('withBase and stripBase preserve external links and prefix internal routes safely', () => {
    expect(withBase('/', '')).toBe('/');
    expect(withBase('/docs/getting-started/', '')).toBe('/docs/getting-started/');
    expect(withBase('/', '/cosmew')).toBe('/cosmew/');
    expect(withBase('vi/docs/getting-started/', '/cosmew/')).toBe('/cosmew/vi/docs/getting-started/');
    expect(withBase('https://github.com/nguyenhuynhdt37/cosmew', '/cosmew')).toBe(
      'https://github.com/nguyenhuynhdt37/cosmew',
    );
    expect(stripBase('/cosmew/vi/docs/getting-started/', '/cosmew')).toBe('/vi/docs/getting-started/');
    expect(stripBase('/cosmew', '/cosmew')).toBe('/');
  });

  test('getLocaleHref toggles EN and VI symmetrically under both root and subpath deploys', () => {
    expect(getLocaleHref('vi', '/')).toBe('/vi/');
    expect(getLocaleHref('en', '/vi/')).toBe('/');
    expect(getLocaleHref('vi', '/docs/providers-and-auth/')).toBe('/vi/docs/providers-and-auth/');
    expect(getLocaleHref('en', '/vi/docs/providers-and-auth/')).toBe('/docs/providers-and-auth/');

    expect(getLocaleHref('vi', '/cosmew/', '/cosmew')).toBe('/cosmew/vi/');
    expect(getLocaleHref('en', '/cosmew/vi/', '/cosmew')).toBe('/cosmew/');
    expect(getLocaleHref('vi', '/cosmew/docs/commands-and-shortcuts/', '/cosmew')).toBe(
      '/cosmew/vi/docs/commands-and-shortcuts/',
    );
    expect(getLocaleHref('en', '/cosmew/vi/docs/commands-and-shortcuts/', '/cosmew')).toBe(
      '/cosmew/docs/commands-and-shortcuts/',
    );
  });

  test('install methods match current npm/bun/pnpm/source distribution options', () => {
    expect(INSTALL_METHODS.map(item => item.id)).toEqual(['npm', 'bun', 'pnpm', 'source']);
    for (const method of INSTALL_METHODS) {
      expect(method.command.length).toBeGreaterThan(0);
      expect(method.note.en.length).toBeGreaterThan(10);
      expect(method.note.vi.length).toBeGreaterThan(10);
    }
    expect(PUBLIC_RELEASE_VERSION).toBe('0.5.1');
    expect(PUBLIC_CONTRACT_VERSION).toBe('1.114');
    expect(PUBLIC_CONTRACT_MINOR).toBe(113);
    expect(PUBLIC_BUILTIN_TOOLS_COUNT).toBe(25);
    expect(PUBLIC_SQLITE_SCHEMA_VERSION).toBe(17);
    expect(PUBLIC_HOOK_EVENTS_COUNT).toBe(20);
    expect(PUBLIC_AUTO_COMPACT_PCT).toBe(80);
  });
});
