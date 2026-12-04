import assert from 'node:assert/strict';
import { test } from 'node:test';
import { caseEntryContent } from '../../../src/contracts/cases.ts';
import { checkedCaseEntry } from '../../../src/main/features/cases/service.ts';

test('Request can be summary-only or detail-only, with no label', () => {
  const problem = { section: 'problem', kind: 'text' };
  assert.equal(
    checkedCaseEntry({ ...problem, text: 'Double charge' }).text,
    'Double charge',
  );
  const detail = checkedCaseEntry({
    ...problem,
    detail: 'The retry charged both invoices.',
  });
  assert.equal(detail.text, '');
  assert.equal(
    checkedCaseEntry(detail).detail,
    'The retry charged both invoices.',
  );
  assert.throws(
    () => checkedCaseEntry({ ...problem, text: ' ', detail: ' ' }),
    /invalid-entry/,
  );
  assert.throws(
    () =>
      checkedCaseEntry({
        ...problem,
        text: 'Double charge',
        label: 'Observed',
      }),
    /invalid-entry/,
  );
});

test('text sections preserve old notes and default new questions to Open', () => {
  for (const section of ['summary', 'customer', 'reproduction', 'next'])
    assert.equal(
      checkedCaseEntry({ section, kind: 'text', text: 'Note' }).text,
      'Note',
    );
  assert.equal(
    checkedCaseEntry({ section: 'questions', kind: 'item', text: 'Retry?' })
      .pill,
    'Open',
  );
  const old = checkedCaseEntry({
    section: 'customer',
    kind: 'row',
    label: 'Plan',
    text: 'Annual',
    detail: 'Renews in June',
  });
  assert.equal(caseEntryContent(old), 'Plan: Annual\nRenews in June');
});
