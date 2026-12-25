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
// Shared helpers for the record-page action suites (exception, fulfillment order and return order).
// Each test opens its own isolated sample org, so no test depends on another test's writes.
import assert from 'node:assert/strict';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright();
export const browser = { skip: UI.skip(pw), timeout: 60_000 };

// Sample records. `exception` is New and untied; `tied` is already tied to a case; `resolved` is finished.
export const exception = { obj: 'ProcessException', id: 'DPE000000009101' };
export const tied = { obj: 'ProcessException', id: 'DPE000000009105', caseId: 'DCS000000000013' };
export const resolved = { obj: 'ProcessException', id: 'DPE000000009103' };
// Another customer's open case, and this customer's open cases.
export const otherCase = 'DCS000000000004';
export const ownCases = ['DCS000000000001', 'DCS000000000090', 'DCS000000000091', 'DCS000000000092'];
// Allocated, with a warehouse; and Fulfilled, which is final.
export const openFo = { obj: 'FulfillmentOrder', id: 'DFO000000000002' };
export const doneFo = { obj: 'FulfillmentOrder', id: 'DFO000000000003' };
// Submitted with one line expected back (nothing received yet); Received; Closed.
export const openReturn = { obj: 'ReturnOrder', id: 'DRO000000000030' };
export const receivedReturn = { obj: 'ReturnOrder', id: 'DRO000000000060' };
export const closedReturn = { obj: 'ReturnOrder', id: 'DRO000000000090' };

export const isAction = (op) => (call) => call.body?.op === op;
export const bodies = (fixture, op) => fixture.calls.filter(isAction(op)).map((call) => call.body);
export const field = (panel, key) => panel.locator(`[data-key="${key}"]`);
export const primary = (panel) => panel.locator('.pv-foot button.primary');
export const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');
export const recordPath = ({ obj, id }) => `/api/cs/record/${obj}/${id}`;
// The state an action's request names as the record's current one.
export const from = (record) => ({ status: record.status, description: record.edit?.values?.Description || '', caseId: record.edit?.values?.CaseId ?? null });

export const newDemo = () => createDemo({ now: T0, latency: false });

// The sample record as the page reads it, changed by `edit`, for a state the sample org has none in.
// Answer the page's reads of it with `fixture.respondAlways(recordPath(rec), { status: 200, json })`.
export async function variant(rec, edit) {
  const json = structuredClone(await newDemo().route(recordPath(rec)));
  edit(json);
  return json;
}

// Opens a record's action by its address (a deep link, on purpose: the action tests are about the action; action-reach.test.mjs
// covers that each is reachable from its record page). `op` names the gate operations the fixture lets through; `kind` is the action in the address.
export async function openAction(t, name, rec, { kind, op, demo = newDemo(), setup } = {}) {
  const record = await demo.route(recordPath(rec));
  const session = await openServiceSession(pw, name, {
    path: `/service/#/c/${record.accountId}/r/${rec.obj}/${rec.id}${kind ? `/${kind}` : ''}`,
    demo,
    operations: op ? [`${op}.preview`, `${op}.submit`] : [],
    setup,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return { ...session, record, path: recordPath(rec), panel: (label) => session.page.getByRole('region', { name: label, exact: true }) };
}

// Preview, which offers the acknowledgement unchecked and keeps Submit off until it's checked.
export async function preview(panel) {
  await primary(panel).click();
  await agreement(panel).waitFor();
  assert.equal(await agreement(panel).isChecked(), false, 'a preview does not check the acknowledgement');
  assert.equal(await primary(panel).isDisabled(), true, 'Submit stays disabled until the acknowledgement is checked');
}

// Check the acknowledgement and click Submit three times in one task; only one write may be sent.
export async function submitOnce(session, panel, op) {
  const before = bodies(session.fixture, `${op}.submit`).length;
  await agreement(panel).check();
  const pending = session.fixture.holdNext(isAction(`${op}.submit`));
  const submit = primary(panel);
  await submit.evaluate((element) => { element.click(); element.click(); element.click(); });
  await pending.started;
  assert.equal(await submit.isDisabled(), true, 'Submit is disabled while the action is in flight');
  pending.release();
  await session.page.getByRole('region', { name: /: done$/ }).waitFor();
  assert.equal(bodies(session.fixture, `${op}.submit`).length, before + 1, 'a rapid repeat click sends one record write');
}

// The page's own re-read of the record after a write, as the response the test can inspect.
export const nextRecordRead = (session) => {
  const read = session.page.waitForResponse((r) => new URL(r.url()).pathname === session.path && r.ok());
  // Started before the submit, so a test that fails first never awaits it: mark it handled so that does not add an unhandled rejection.
  // Awaiting the returned promise still rejects.
  read.catch(() => {});
  return read;
};

// Submits once into an answer that never came (504, unsure) and holds the record read that follows, so the page's state while the read
// is still pending can be checked as well as its state after: the same submit cannot be sent again while it is pending, and is not offered once it is read.
export async function unsureSubmit(session, panel, op) {
  const { fixture } = session;
  const held = fixture.holdNext((call) => call.method === 'GET' && call.pathname === session.path);
  const reload = nextRecordRead(session);
  fixture.respondNext(isAction(`${op}.submit`), { status: 504, json: { error: 'Timed out', unsure: true } });
  await agreement(panel).check();
  await primary(panel).click();
  await held.started;
  assert.equal(await primary(panel).isDisabled(), true, 'the same submit cannot be sent again while the record is being read');
  await primary(panel).evaluate((element) => element.click());
  assert.equal(bodies(fixture, `${op}.submit`).length, 1, 'nothing is sent again while the record is being read');
  held.release();
  await reload;
  await panel.getByRole('alert').waitFor();
  assert.equal(await agreement(panel).count(), 0, 'the same submit is not offered once the record is read');
  assert.equal(bodies(fixture, `${op}.submit`).length, 1, 'the unsure write was sent once');
}

// Submits once through a refusal: shows its words, sends nothing else, and asks for a new preview and acknowledgement.
export async function refusedSubmit(session, panel, op, response) {
  await agreement(panel).check();
  session.fixture.respondNext(isAction(`${op}.submit`), response);
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: response.json.error }).waitFor();
  assert.equal(await session.page.getByRole('region', { name: /: done$/ }).count(), 0, 'a refused write shows no done panel');
  assert.equal(await agreement(panel).count(), 0, 'the same preview is not offered again');
  assert.equal(await primary(panel).innerText(), 'Preview');
  assert.equal(bodies(session.fixture, `${op}.submit`).length, 1, 'the refused submit was sent once, with no automatic retry');
}

// The status pill in the record's heading.
export const headerStatus = (page) => page.locator('.ws-title .pill');
export const fieldValue = (page, label) => page.locator('dl.rf > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');

// A return order expecting two of one item back, made through the sample org's own return action (the sample's returns expect one).
export async function twoUnitReturn() {
  const demo = newDemo();
  const order = await demo.route('/api/cs/order/DOS000000000056');
  const item = order.lines.find((line) => line.returnable >= 2);
  assert.ok(item, 'the sample order has a line that can be returned twice');
  const made = await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op: 'rma.submit', orderSummaryId: order.order.Id, reason: 'Defective', changeReason: 'Defective', lines: [{ id: item.id, quantity: 2 }], confirm: true }) });
  assert.ok(made.returnOrderId, 'the sample return with two units expected could not be created');
  return { demo, order, item, rec: { obj: 'ReturnOrder', id: made.returnOrderId } };
}
