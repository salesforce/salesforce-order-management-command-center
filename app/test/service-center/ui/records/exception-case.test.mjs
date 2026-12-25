/*
 * Copyright (c) 2026, Salesforce, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
// Process exception → Tie to a case: an open case of the exception's own customer, or a new case made for that customer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, exception, tied, otherCase, ownCases, openAction, field, primary, agreement, preview, submitOnce, refusedSubmit,
  nextRecordRead, bodies, from, fieldValue, newDemo } from './fixture.mjs';

const open = (t, name, rec = exception, options = {}) => openAction(t, name, rec, { kind: 'excase', op: 'exception', ...options });
const LABEL = 'Tie to a case';
const mode = (p, name) => p.getByRole('button', { name, exact: true });

test('Tie to a case offers only the exception’s own customer’s open cases', browser, async (t) => {
  const session = await open(t, 'excase-scope');
  const { fixture, record, panel, assertHealthy } = session;
  const p = panel(LABEL);
  await p.waitFor();
  const select = field(p, 'case');
  await select.waitFor();
  const reads = fixture.calls.filter((c) => c.pathname.startsWith('/api/cs/cases/')).map((c) => c.pathname);
  assert.ok(reads.length >= 1);
  assert.deepEqual([...new Set(reads)], [`/api/cs/cases/${record.accountId}`], 'cases are read for this customer only');
  const values = await select.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  assert.deepEqual(values, ownCases, 'only open cases, all of this customer');
  assert.equal(values.includes(otherCase), false, 'another customer’s case is not offered');
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /Choose the case/i);
  assertHealthy();
});

test('Tie to an open case sends the exact write once and the record reads back tied to it', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'excase-tie', exception, { demo });
  const { page, fixture, record, panel } = session;
  const { CaseNumber } = (await demo.route(`/api/cs/cases/${record.accountId}`)).cases.find((c) => c.Id === ownCases[1]);
  const p = panel(LABEL);
  await field(p, 'case').waitFor();
  await field(p, 'case').selectOption(ownCases[1]);
  await field(p, 'note').fill('Linked to the stock case');
  await preview(p);
  const request = { op: 'exception.preview', exceptionId: record.id, from: from(record), note: 'Linked to the stock case', caseId: ownCases[1] };
  assert.deepEqual(bodies(fixture, 'exception.preview'), [request]);
  assert.match(await p.innerText(), new RegExp(`Case\\s+.*${CaseNumber}`, 's'), 'the preview names the case by its number');
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.deepEqual(bodies(fixture, 'exception.submit'), [{ ...request, op: 'exception.submit', confirm: true }]);
  const read = await (await refreshed).json();
  assert.equal(read.edit.values.CaseId, ownCases[1]);
  assert.match(read.edit.values.Description, /Linked to the stock case$/);
  await fieldValue(page, 'Case').waitFor();
  assert.match(await fieldValue(page, 'Case').innerText(), new RegExp(CaseNumber), 'the Case field shows the case');
  session.assertHealthy();
});

test('Tie to a case refuses the case the exception is already tied to', browser, async (t) => {
  const { fixture, panel, record, assertHealthy } = await open(t, 'excase-already', tied);
  const p = panel(LABEL);
  await field(p, 'case').waitFor();
  assert.equal(record.edit.values.CaseId, tied.caseId);
  await field(p, 'case').selectOption(tied.caseId);
  assert.equal(await primary(p).isDisabled(), true);
  assert.match(await p.locator('.pv-est').innerText(), /already tied/i);
  assert.deepEqual(bodies(fixture, 'exception.preview'), []);
  assertHealthy();
});

test('A new case is made for the exception’s own customer, with a subject, priority and description', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'excase-new', exception, { demo });
  const { page, fixture, record, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await mode(p, 'A new case').click();
  assert.equal(await mode(p, 'A new case').getAttribute('aria-pressed'), 'true');
  assert.equal(await primary(p).isDisabled(), true, 'a subject is needed');
  assert.match(await p.locator('.pv-est').innerText(), /subject/i);
  await field(p, 'subject').fill('Payment capture follow-up');
  assert.deepEqual(await field(p, 'priority').locator('option').allInnerTexts(), ['The org’s default', ...record.edit.priorities]);
  await field(p, 'priority').selectOption('High');
  await field(p, 'description').fill('Capture failed twice.');
  await preview(p);
  const request = { op: 'exception.preview', exceptionId: record.id, from: from(record), note: '',
    newCase: { subject: 'Payment capture follow-up', priority: 'High', description: 'Capture failed twice.', accountId: record.accountId } };
  assert.deepEqual(bodies(fixture, 'exception.preview'), [request]);
  const refreshed = nextRecordRead(session);
  await submitOnce(session, p, 'exception');
  assert.deepEqual(bodies(fixture, 'exception.submit'), [{ ...request, op: 'exception.submit', confirm: true }]);
  const read = await (await refreshed).json();
  const made = (await demo.route(`/api/cs/cases/${record.accountId}`)).cases.filter((c) => c.Subject === 'Payment capture follow-up');
  assert.equal(made.length, 1, 'exactly one case was made, with the typed subject');
  assert.equal(ownCases.includes(made[0].Id), false, 'it is a new case, not one that was there');
  assert.equal(read.edit.values.CaseId, made[0].Id, 'the record is tied to the case that was made');
  await fieldValue(page, 'Case').waitFor();
  assert.match(await fieldValue(page, 'Case').innerText(), new RegExp(made[0].CaseNumber), 'the Case field shows the new case');
  session.assertHealthy();
});

test('A new case and an existing case are never asked together, and switching withdraws the preview', browser, async (t) => {
  const { fixture, panel, assertHealthy } = await open(t, 'excase-switch');
  const p = panel(LABEL);
  await field(p, 'case').waitFor();
  await field(p, 'case').selectOption(ownCases[0]);
  await preview(p);
  await agreement(p).check();
  await mode(p, 'A new case').click();
  assert.equal(await agreement(p).count(), 0, 'the old preview is gone');
  await field(p, 'subject').fill('Another subject');
  await preview(p);
  const [existing, made] = bodies(fixture, 'exception.preview');
  assert.equal(existing.caseId, ownCases[0]);
  assert.equal('newCase' in existing, false);
  assert.equal('caseId' in made, false, 'a new case sends no case Id');
  assert.equal(made.newCase.subject, 'Another subject');
  assertHealthy();
});

test('Tie to a case says so when the customer has no open case', browser, async (t) => {
  const empty = await open(t, 'excase-none', exception, { setup: ({ fixture }) => fixture.respondAlways((c) => c.pathname.startsWith('/api/cs/cases/'), { status: 200, json: { cases: [] } }) });
  const p = empty.panel(LABEL);
  await p.getByText(/no open case/i).waitFor();
  assert.equal(await field(p, 'case').count(), 0);
  await mode(p, 'A new case').click();
  assert.equal(await field(p, 'subject').count(), 1, 'a new case can still be made');
  empty.assertHealthy();
});

test('Tie to a case says so when the cases cannot be read, and offers no case to tie', browser, async (t) => {
  const failed = await open(t, 'excase-read-error', exception, { setup: ({ fixture }) => fixture.respondAlways((c) => c.pathname.startsWith('/api/cs/cases/'), { status: 503, json: { error: 'Cases are offline' } }) });
  const q = failed.panel(LABEL);
  await q.getByText(/Cases are offline/).waitFor();
  assert.equal(await field(q, 'case').count(), 0);
  assert.equal(await primary(q).isDisabled(), true);
  failed.assertHealthy();
});

test('A refused new case keeps the form, writes nothing and needs a fresh preview', browser, async (t) => {
  const session = await open(t, 'excase-new-refused');
  const { page, panel } = session;
  const p = panel(LABEL);
  await p.waitFor();
  await mode(p, 'A new case').click();
  await field(p, 'subject').fill('Payment capture follow-up');
  await field(p, 'priority').selectOption('High');
  await field(p, 'description').fill('Capture failed twice.');
  await preview(p);
  await refusedSubmit(session, p, 'exception', { status: 422, json: { error: 'The case could not be made.' } });
  assert.equal(await mode(p, 'A new case').getAttribute('aria-pressed'), 'true');
  assert.equal(await field(p, 'subject').inputValue(), 'Payment capture follow-up');
  assert.equal(await field(p, 'priority').inputValue(), 'High');
  assert.equal(await field(p, 'description').inputValue(), 'Capture failed twice.');
  assert.equal(await primary(p).isDisabled(), false, 'the same inputs can be previewed again');
  assert.equal(await fieldValue(page, 'Case').count(), 0, 'the record still has no case');
  await preview(p);
  assert.equal(bodies(session.fixture, 'exception.preview').length, 2, 'a fresh preview was needed');
  session.assertHealthy();
});

// Scope: the refusal is mocked, so this covers the page's recovery only. The rule that a case must be the exception's customer's is enforced
// by the relay (SomServiceActions.cls, the ProcessException write), not by this page, the JS gate or the sample org, so no browser test can
// prove it. SomServiceActionsTest covers the same-customer write and a case that doesn't exist; a case from another customer is not
// covered there yet (follow-up, outside this UI-test change).
test('When the org refuses a case write, the page keeps the record untied, says why and keeps the person’s choice', browser, async (t) => {
  const session = await open(t, 'excase-refused');
  const { page, panel } = session;
  const p = panel(LABEL);
  await field(p, 'case').waitFor();
  await field(p, 'case').selectOption(ownCases[0]);
  await preview(p);
  await refusedSubmit(session, p, 'exception', { status: 422, json: { error: 'That case belongs to another customer.' } });
  assert.equal(await field(p, 'case').inputValue(), ownCases[0]);
  assert.equal(await fieldValue(page, 'Case').count(), 0, 'the record still has no case');
  session.assertHealthy();
});
