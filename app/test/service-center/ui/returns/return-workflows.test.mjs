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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright();
const browser = { skip: pw ? false : 'Playwright is needed', timeout: 60_000 };
const order = { account: 'DACC00000000001', id: 'DOS000000000012', number: '00035786' };
const returnOrder = { id: 'DRO000000000030', line: 'DRL000000000300', item: 'DOI000000000015' };
const daypack = 'DOI000000000014';
const action = (name) => (call) => call.body?.op === name;
const bodies = (fixture, name) => fixture.calls.filter(action(name)).map((call) => call.body);
const field = (panel, key) => panel.locator(`[data-key="${key}"]`);
const primary = (panel) => panel.locator('.pv-foot button.primary');
const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');
const orderPath = `/api/cs/order/${order.id}`;

async function open(t, name, kind, operations, target = null) {
  const suffix = target ? `/${target}` : '';
  const session = await openServiceSession(pw, name, {
    path: `/service/#/c/${order.account}/o/${order.id}/${kind}${suffix}`,
    operations: operations.flatMap((op) => [`${op}.preview`, `${op}.submit`]),
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return session;
}

async function preview(panel) {
  await primary(panel).click();
  await agreement(panel).waitFor();
  assert.equal(await agreement(panel).isChecked(), false, 'a preview is not customer consent');
  assert.equal(await primary(panel).isDisabled(), true, 'Submit stays off until the customer agrees');
}

async function submitOnce(session, panel, op, done) {
  const pending = session.fixture.holdNext(action(`${op}.submit`));
  const submit = primary(panel);
  await submit.evaluate((element) => { element.click(); element.click(); element.click(); });
  await pending.started;
  assert.equal(await submit.isDisabled(), true, 'Submit is disabled while the request is pending');
  pending.release();
  await done();
  assert.equal(bodies(session.fixture, `${op}.submit`).length, 1, 'one confirmed write reaches the action gate');
}

function panelOf(page, name) {
  return page.getByRole('region', { name, exact: true });
}

test('Return items previews the chosen line and delivery refund, then submits once and refreshes the order', browser, async (t) => {
  const session = await open(t, 'return-items-lifecycle', 'return', ['return']);
  const { page, fixture } = session;
  const panel = panelOf(page, 'Return items');
  await panel.waitFor();
  await field(panel, `rt:${daypack}`).fill('1');
  await field(panel, 'reason').selectOption('Other');
  await panel.getByRole('checkbox', { name: 'Refund the delivery charge too', exact: true }).check();
  await preview(panel);
  const request = { op: 'return.preview', orderSummaryId: order.id, reason: 'Other', shippingReduction: true, lines: [{ id: daypack, quantity: 1 }] };
  assert.deepEqual(bodies(fixture, 'return.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath && response.ok());
  await submitOnce(session, panel, 'return', () => panelOf(page, 'Return items: done').getByText('Returned on order 00035786.', { exact: true }).waitFor());
  assert.deepEqual(bodies(fixture, 'return.submit'), [{ ...request, op: 'return.submit', confirm: true }]);
  const after = await (await refreshed).json();
  assert.equal(after.lines.find((line) => line.id === daypack).returnable, 0, 'the returned line is no longer offered');
  session.assertHealthy();
});

test('Create the return order keeps the RMA distinct from an immediate return and links to the new record', browser, async (t) => {
  const session = await open(t, 'rma-lifecycle', 'rma', ['rma']);
  const { page, fixture } = session;
  const panel = panelOf(page, 'Return order');
  await panel.waitFor();
  await field(panel, `rm:${daypack}`).fill('1');
  await field(panel, 'reason').selectOption('Defective');
  await field(panel, 'note').fill('Seal was broken');
  await preview(panel);
  const request = { op: 'rma.preview', orderSummaryId: order.id, reason: 'Defective', changeReason: 'Defective', note: 'Seal was broken', shippingReduction: false,
    lines: [{ id: daypack, quantity: 1 }] };
  assert.deepEqual(bodies(fixture, 'rma.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath && response.ok());
  const done = panelOf(page, 'Return order: done');
  await submitOnce(session, panel, 'rma', () => done.getByText('The return order is made. Receive it here when the items come back.', { exact: true }).waitFor());
  assert.deepEqual(bodies(fixture, 'rma.submit'), [{ ...request, op: 'rma.submit', confirm: true }]);
  const after = await (await refreshed).json();
  const made = after.returns.find((entry) => entry.lines.some((line) => line.orderItemSummaryId === daypack));
  assert.ok(made?.receivable, 'the refreshed order shows the newly created return order as receivable');
  assert.equal(await done.locator(`a[href="#/c/${order.account}/r/ReturnOrder/${made.id}"]`).count(), 1, 'the result links directly to the return record');
  session.assertHealthy();
});

test('Receive return turns a submitted return order into a confirmed refund and refreshes its state', browser, async (t) => {
  const session = await open(t, 'receive-return-lifecycle', 'receive', ['receive'], returnOrder.id);
  const { page, fixture } = session;
  const panel = panelOf(page, 'Receive return');
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Everything came back', exact: true }).click();
  await preview(panel);
  const request = { op: 'receive.preview', returnOrderId: returnOrder.id, orderSummaryId: order.id, reason: 'Other', deliveryCharges: [],
    lines: [{ id: returnOrder.line, orderItemSummaryId: returnOrder.item, received: 1, rejected: 0 }] };
  assert.deepEqual(bodies(fixture, 'receive.preview'), [request]);
  await agreement(panel).check();
  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath && response.ok());
  await submitOnce(session, panel, 'receive', () => panelOf(page, 'Receive return: done').getByText('The return order is received.', { exact: true }).waitFor());
  assert.deepEqual(bodies(fixture, 'receive.submit'), [{ ...request, op: 'receive.submit', confirm: true }]);
  const after = await (await refreshed).json();
  assert.deepEqual(after.returns.find((entry) => entry.id === returnOrder.id)?.status, 'Closed');
  session.assertHealthy();
});
