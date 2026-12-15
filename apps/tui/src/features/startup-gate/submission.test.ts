import {expect, test} from 'bun:test';
import {CosmewError, ProviderBillingError} from '@cosmew/contracts';
import {requestFailure} from './submission';

test('requestFailure appends redacted detail after [CODE] while keeping cause -> action -> [CODE] order', () => {
  const err = new CosmewError('UNSUPPORTED', false, null, 'levels');
  const message = requestFailure(err);
  expect(message).toContain('Model or setting is unsupported.');
  expect(message).toContain('Check /model and /effort.');
  expect(message).toContain('Request failed [UNSUPPORTED] No effort levels known for this model.');
  expect(message.indexOf('Check /model and /effort.')).toBeLessThan(message.indexOf('[UNSUPPORTED]'));
});

test('requestFailure redacts credentials, bearer tokens, and secret prefixes from error details', () => {
  const raw = new Error(
    'Failed calling https://user:topsecret@api.example.com with Bearer tok_secret_123 and sk-live-abcdef123456 api_key=my_key_99',
  );
  const message = requestFailure(raw);
  expect(message).toContain('The request failed.');
  expect(message).toContain('Run /doctor for safe diagnostics.');
  expect(message).toContain('Request failed [ERROR]');
  expect(message).not.toContain('topsecret');
  expect(message).not.toContain('tok_secret_123');
  expect(message).not.toContain('sk-live-abcdef123456');
  expect(message).not.toContain('my_key_99');
  expect(message).toContain('[REDACTED]');
  expect(message.indexOf('Run /doctor for safe diagnostics.')).toBeLessThan(message.indexOf('[ERROR]'));
});

test('requestFailure omits redundant detail when message matches cause and avoids repeating ProviderBillingError hint', () => {
  const duplicate = new Error('The request failed.');
  expect(requestFailure(duplicate)).toBe(
    'The request failed.\nRun /doctor for safe diagnostics.\nRequest failed [ERROR].',
  );

  const billing = new ProviderBillingError('Add credits at https://example.test/billing');
  const message = requestFailure(billing);
  expect(message).toContain('Provider credits or quota ran out.');
  expect(message).toContain('Provider says: Add credits at https://example.test/billing');
  expect(message).toContain('Check billing or use /model.');
  expect(message.split('Add credits at https://example.test/billing').length - 1).toBe(1);
  expect(message.indexOf('Check billing or use /model.')).toBeLessThan(message.indexOf('[PROVIDER_BILLING]'));
});
