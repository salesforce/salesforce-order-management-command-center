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
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright();
const browser = { skip: pw ? false : 'Playwright is needed', timeout: 60_000 };
const action = (name) => (call) => call.body?.op === name;
const bodies = (fixture, name) => fixture.calls.filter(action(name)).map((call) => call.body);
const field = (panel, key) => panel.locator(`[data-key="${key}"]`);
const primary = (panel) => panel.locator('.pv-foot button.primary');
const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');
const from = (record) => ({ status: record.status, description: record.edit?.values?.Description || '', caseId: record.edit?.values?.CaseId ?? null });

async function openRecord(t, name, { obj, id, kind, op, demo = createDemo({ now: T0, latency: false }) }) {
  const record = await demo.route(`/api/cs/record/${obj}/${id}`);
  const session = await openServiceSession(pw, name, {
    path: `/service/#/c/${record.accountId}/r/${obj}/${id}/${kind}`,
    demo,
    operations: [`${op}.preview`, `${op}.submit`],
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return { ...session, record, recordPath: `/api/cs/record/${obj}/${id}` };
}

async function preview(panel) {
  await primary(panel).click();
  await agreement(panel).waitFor();
  assert.equal(await agreement(panel).isChecked(), false, 'a preview does not check the agent acknowledgement');
  assert.equal(await primary(panel).isDisabled(), true, 'Submit stays disabled until the acknowledgement is checked');
}

async function submitOnce(session, panel, op) {
  const pending = session.fixture.holdNext(action(`${op}.submit`));
  const submit = primary(panel);
  await submit.evaluate((element) => { element.click(); element.click(); element.click(); });
  await pending.started;
  assert.equal(await submit.isDisabled(), true, 'Submit is disabled while the action is in flight');
  pending.release();
  await session.page.getByRole('region', { name: /: done$/ }).waitFor();
  assert.equal(bodies(session.fixture, `${op}.submit`).length, 1, 'a rapid repeat click sends one record write');
}

test('An exception status change previews its exact current state, needs acknowledgement, and reloads the record', browser, async (t) => {
  const session = await openRecord(t, 'record-exception-status', { obj: 'ProcessException', id: 'DPE000000009101', kind: 'exstatus', op: 'exception' });
  const { page, fixture, record, recordPath } = session;
  const panel = page.getByRole('region', { name: 'Change status', exact: true });
  await panel.waitFor();
  await field(panel, 'status').selectOption('Triaged');
  await field(panel, 'note').fill('Customer confirmed the details');
  await preview(panel);
  const request = { op: 'exception.preview', exceptionId: record.id, from: from(record), status: 'Triaged', note: 'Customer confirmed the details' };
  assert.deepEqual(bodies(fixture, 'exception.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === recordPath && response.ok());
  await submitOnce(session, panel, 'exception');
  assert.deepEqual(bodies(fixture, 'exception.submit'), [{ ...request, op: 'exception.submit', confirm: true }]);
  assert.equal((await (await refreshed).json()).status, 'Triaged', 'the record is read again after its status changes');
  session.assertHealthy();
});

test('Exception note and case controls keep their distinct action payloads in the browser', browser, async (t) => {
  const noteSession = await openRecord(t, 'record-exception-note', { obj: 'ProcessException', id: 'DPE000000009101', kind: 'exnote', op: 'exception' });
  const notePanel = noteSession.page.getByRole('region', { name: 'Add a note', exact: true });
  await notePanel.waitFor();
  await field(notePanel, 'note').fill('Customer called with more details');
  await preview(notePanel);
  assert.deepEqual(bodies(noteSession.fixture, 'exception.preview'), [{ op: 'exception.preview', exceptionId: noteSession.record.id,
    from: from(noteSession.record), note: 'Customer called with more details' }]);
  noteSession.assertHealthy();

  const caseSession = await openRecord(t, 'record-exception-case', { obj: 'ProcessException', id: 'DPE000000009101', kind: 'excase', op: 'exception' });
  const casePanel = caseSession.page.getByRole('region', { name: 'Tie to a case', exact: true });
  await casePanel.waitFor();
  await casePanel.getByRole('button', { name: 'A new case', exact: true }).click();
  await field(casePanel, 'subject').fill('Payment capture follow-up');
  await preview(casePanel);
  assert.deepEqual(bodies(caseSession.fixture, 'exception.preview'), [{ op: 'exception.preview', exceptionId: caseSession.record.id,
    from: from(caseSession.record), note: '', newCase: { subject: 'Payment capture follow-up', priority: '', description: '', accountId: caseSession.record.accountId } }]);
  caseSession.assertHealthy();
});

test('A fulfillment-order status action uses the record endpoint and only sends the permitted status transition', browser, async (t) => {
  const session = await openRecord(t, 'record-fulfillment-status', { obj: 'FulfillmentOrder', id: 'DFO000000000002', kind: 'fostatus', op: 'fostatus' });
  const { page, fixture, record, recordPath } = session;
  const panel = page.getByRole('region', { name: 'Change status', exact: true });
  await panel.waitFor();
  await field(panel, 'status').selectOption('Pick Complete');
  await preview(panel);
  const request = { op: 'fostatus.preview', fulfillmentOrderId: record.id, from: from(record), status: 'Pick Complete' };
  assert.deepEqual(bodies(fixture, 'fostatus.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === recordPath && response.ok());
  await submitOnce(session, panel, 'fostatus');
  assert.deepEqual(bodies(fixture, 'fostatus.submit'), [{ ...request, op: 'fostatus.submit', confirm: true }]);
  assert.equal((await (await refreshed).json()).status, 'Pick Complete');
  session.assertHealthy();
});

test('A return-record action lowers expected items through preview, acknowledgement, and a refreshed return record', browser, async (t) => {
  const demo = createDemo({ now: T0, latency: false });
  const order = await demo.route('/api/cs/order/DOS000000000056');
  const item = order.lines.find((line) => line.returnable >= 2);
  assert.ok(item, 'the sample order has a line that can be returned twice');
  const made = await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'rma.submit', orderSummaryId: order.order.Id, reason: 'Defective', changeReason: 'Defective', lines: [{ id: item.id, quantity: 2 }], confirm: true }) });
  const session = await openRecord(t, 'record-return-expected', { obj: 'ReturnOrder', id: made.returnOrderId, kind: 'roexpected', op: 'roexpected', demo });
  const { page, fixture, record, recordPath } = session;
  const line = record.edit.lines[0];
  const panel = page.getByRole('region', { name: 'Change what’s expected back', exact: true });
  await panel.waitFor();
  await field(panel, `rq:${line.id}`).fill('1');
  await preview(panel);
  const request = { op: 'roexpected.preview', returnOrderId: record.id, orderSummaryId: order.order.Id,
    lines: [{ id: line.id, orderItemSummaryId: item.id, name: item.name, from: 2, quantity: 1 }] };
  assert.deepEqual(bodies(fixture, 'roexpected.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === recordPath && response.ok());
  await submitOnce(session, panel, 'roexpected');
  assert.deepEqual(bodies(fixture, 'roexpected.submit'), [{ ...request, op: 'roexpected.submit', confirm: true }]);
  assert.equal((await (await refreshed).json()).edit.lines[0].expected, 1);
  session.assertHealthy();
});

test('Return status, cancellation, and note panels map their different choices to one safe status action shape', browser, async (t) => {
  const statusSession = await openRecord(t, 'record-return-status', { obj: 'ReturnOrder', id: 'DRO000000000030', kind: 'rostatus', op: 'rostatus' });
  const statusPanel = statusSession.page.getByRole('region', { name: 'Change status', exact: true });
  await statusPanel.waitFor();
  await field(statusPanel, 'status').selectOption('Approved');
  await preview(statusPanel);
  assert.deepEqual(bodies(statusSession.fixture, 'rostatus.preview'), [{ op: 'rostatus.preview', returnOrderId: statusSession.record.id,
    from: from(statusSession.record), status: 'Approved', note: '' }]);
  statusSession.assertHealthy();

  const cancelSession = await openRecord(t, 'record-return-cancel', { obj: 'ReturnOrder', id: 'DRO000000000030', kind: 'rocancel', op: 'rostatus' });
  const cancelPanel = cancelSession.page.getByRole('region', { name: 'Cancel the return', exact: true });
  await cancelPanel.waitFor();
  await field(cancelPanel, 'note').fill('Customer is keeping the bottle');
  await preview(cancelPanel);
  assert.deepEqual(bodies(cancelSession.fixture, 'rostatus.preview'), [{ op: 'rostatus.preview', returnOrderId: cancelSession.record.id,
    from: from(cancelSession.record), status: 'Canceled', note: 'Customer is keeping the bottle' }]);
  cancelSession.assertHealthy();

  const noteSession = await openRecord(t, 'record-return-note', { obj: 'ReturnOrder', id: 'DRO000000000030', kind: 'ronote', op: 'rostatus' });
  const notePanel = noteSession.page.getByRole('region', { name: 'Add a note', exact: true });
  await notePanel.waitFor();
  await field(notePanel, 'note').fill('Carrier pickup is booked');
  await preview(notePanel);
  assert.deepEqual(bodies(noteSession.fixture, 'rostatus.preview'), [{ op: 'rostatus.preview', returnOrderId: noteSession.record.id,
    from: from(noteSession.record), note: 'Carrier pickup is booked' }]);
  noteSession.assertHealthy();
});

test('Refund it on a credit memo previews its balance once, submits once, and removes the available refund', browser, async (t) => {
  const session = await openRecord(t, 'record-credit-memo-refund', { obj: 'CreditMemo', id: 'DCM000000000070', kind: 'memorefund', op: 'memorefund' });
  const { page, fixture, record, recordPath } = session;
  const panel = page.getByRole('region', { name: 'Refund it', exact: true });
  await panel.waitFor();
  await preview(panel);
  const request = { op: 'memorefund.preview', orderSummaryId: record.order.id, creditMemoId: record.id, balance: 8.5 };
  assert.deepEqual(bodies(fixture, 'memorefund.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === recordPath && response.ok());
  await submitOnce(session, panel, 'memorefund');
  assert.deepEqual(bodies(fixture, 'memorefund.submit'), [{ ...request, op: 'memorefund.submit', confirm: true }]);
  assert.equal((await (await refreshed).json()).edit.values.Balance, 0, 'the record no longer offers the finished refund');
  session.assertHealthy();
});
