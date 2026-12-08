import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatKey,
  matchNames,
} from '../../../src/main/features/lookup/close-matches.ts';

const names = [
  'billing-incidents',
  'new-channel',
  'support',
  'Refund Policy',
  'Invoice Retry',
  'engineering',
];
const id = (x) => x;

test('exact match ignores case and a leading #', () => {
  assert.deepEqual(matchNames('#Support', names, id), {
    exact: ['support'],
    formatting: [],
    close: [],
  });
});

test('separator-only difference is a formatting match, not exact', () => {
  const result = matchNames('billing_incidents', names, id);
  assert.deepEqual(result.exact, []);
  assert.deepEqual(result.formatting, ['billing-incidents']);
});

test('typos and partial words become close matches', () => {
  assert.deepEqual(matchNames('new_chanel', names, id).close, ['new-channel']);
  assert.equal(matchNames('refnd pol', names, id).close[0], 'Refund Policy');
  assert.equal(matchNames('Invoce retry', names, id).close[0], 'Invoice Retry');
});

test('unrelated and very short queries match nothing', () => {
  assert.deepEqual(matchNames('zzzz', names, id), {
    exact: [],
    formatting: [],
    close: [],
  });
  assert.deepEqual(matchNames('a', names, id).close, []);
});

test('an exact item is never repeated as formatting or close', () => {
  const result = matchNames('new_channel', ['new_channel', 'new-channel'], id);
  assert.deepEqual(result.exact, ['new_channel']);
  assert.deepEqual(result.formatting, ['new-channel']);
  assert.deepEqual(result.close, []);
});

test('close matches are capped at the limit', () => {
  const many = Array.from({ length: 8 }, (_, i) => `chan-${i + 1}`);
  assert.equal(matchNames('chan', many, id).close.length, 5);
});

test('formatKey normalizes separators, case and #', () => {
  assert.equal(formatKey(' #Billing__Incidents '), 'billing incidents');
});

test('short or empty names do not match inside longer queries', () => {
  assert.deepEqual(
    matchNames('email-alerts', ['ai', 'ops', '-', '...'], id).close,
    [],
  );
  assert.deepEqual(matchNames('devops-alerts', ['ops'], id).close, []);
});

test('a short query only matches at the start of a word', () => {
  assert.deepEqual(
    matchNames(
      'api',
      ['rapid-response', 'capital-planning', 'therapist-notes'],
      id,
    ).close,
    [],
  );
});

test('names that differ only by a number are not typos', () => {
  assert.deepEqual(
    matchNames('incident-2024', ['incident-2023', 'incident-2042'], id).close,
    [],
  );
  assert.deepEqual(
    matchNames('refund q3', ['Refund Q1', 'Refund Q2'], id).close,
    [],
  );
});
