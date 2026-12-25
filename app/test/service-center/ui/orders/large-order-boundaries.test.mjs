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
import { openNavigationSession, ORDERS } from '../../../support/service-center/navigation.mjs';
import { assertCancelOnly, cancelCalls, cancelMatch, openCancelSession, previewCancel, reason, sampleOrder } from '../../../support/service-center/cancel.mjs';
import { actionCalls, chooseReason, field, openEdit, op } from './edit-fixture.mjs';

const pw = await loadPlaywright();
const browser = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const ACCOUNT = 'DACC00000000005', LARGE = ORDERS.large;

const id = (prefix, index) => `${prefix}${String(index).padStart(12, '0')}`;

async function largeOrder() {
  return structuredClone(await sampleOrder(LARGE));
}

function cancellable(data) {
  for (const line of data.lines) Object.assign(line, { qty: 1, ordered: 1, fulfilled: 0, canceled: 0, cancelable: 1 });
  return data;
}

function cappedRead(data) {
  const [source] = data.lines;
  assert.ok(source, 'the large-order fixture has a line to model the capped read');
  data.lines = Array.from({ length: 10000 }, (_, index) => ({ ...source, id: id('DTK', index),
    name: `10K boundary item ${index + 1}`, sku: `TEN-K-${index + 1}`, code: `TEN-K-${index + 1}`,
    productId: null, adjustments: [], taxLines: [] }));
  // This test exercises the capped order read and its pager, not every related record or product image. Leaving the source
  // fulfillment rows in place makes the shipping card repeatedly resolve 2,000 unrelated items against 10,000 new ones.
  data.fulfillment = []; data.returns = []; data.charges = []; data.bundles = [];
  data.truncated = true;
  return data;
}

test('A 10,000-line order tells the agent that its visible rows are truncated', browser, async (_t) => {
  const data = cappedRead(await largeOrder());
  const s = await openNavigationSession(pw, 'large-order-ten-thousand', { account: ACCOUNT, order: LARGE,
    setup: ({ fixture }) => fixture.respondAlways(`/api/cs/order/${LARGE}`, { status: 200, json: data }) });
  try {
    const { page } = s;
    page.setDefaultTimeout(30000);
    await page.getByText('This order has more than 10,000 lines; only the first 10,000 are here.', { exact: true }).waitFor();
    assert.equal(await page.locator('.tablecard:not(.ov-rel) > table.lines tbody tr').count(), 100, 'the browser still pages the capped result');
    await page.getByRole('navigation', { name: 'Pages of lines', exact: true }).getByText(/1[–−-]100.*10,000/s).waitFor();
    s.assertHealthy();
  } finally { await s.close(); }
});

test('Cancel selects 2,000 eligible lines across two delivery groups in one request', browser, async (_t) => {
  const data = cancellable(await largeOrder()), first = data.groups[0], second = { ...first, id: 'DDG000000009999', name: 'Overflow delivery group', street: '2 Group Test Way' };
  data.groups = [first, second];
  for (const [index, line] of data.lines.entries()) line.groupId = data.groups[index % 2].id;
  const s = await openCancelSession(pw, 'cancel-two-group-two-thousand', { account: ACCOUNT, order: LARGE, orderData: data,
    setup: ({ fixture }) => fixture.respondNext(cancelMatch('preview'), { status: 200, json: { preview: { amount: 2000, tax: 0, grandTotal: 2000, excess: 0, refundable: 0 } } }) });
  try {
    await reason(s.page).selectOption('Other');
    await s.page.getByRole('button', { name: 'Cancel everything that can be', exact: true }).click();
    await previewCancel(s);
    const sent = cancelCalls(s, 'preview')[0].body.lines;
    assert.equal(sent.length, 2000);
    assert.equal(new Set(sent.map((line) => line.id)).size, 2000);
    for (const group of data.groups) assert.equal(data.lines.filter((line) => line.groupId === group.id && sent.some((item) => item.id === line.id)).length, 1000);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel blocks 2,001 eligible lines across two delivery groups before preview', browser, async (_t) => {
  const data = cancellable(await largeOrder());
  const overflow = { ...data.lines[0], id: id('DTK', 2001), name: 'One line over the cancel limit' };
  data.lines.push(overflow);
  const first = data.groups[0], second = { ...first, id: 'DDG000000009998', name: 'Overflow delivery group', street: '2 Group Test Way' };
  data.groups = [first, second];
  for (const [index, line] of data.lines.entries()) line.groupId = data.groups[index % 2].id;
  const s = await openCancelSession(pw, 'cancel-two-group-two-thousand-one', { account: ACCOUNT, order: LARGE, orderData: data });
  try {
    await reason(s.page).selectOption('Other');
    await s.page.getByRole('button', { name: 'Cancel everything that can be', exact: true }).click();
    await s.page.getByText('One cancel takes 2,000 lines at most, and 2,001 are selected.', { exact: true }).waitFor();
    assert.equal(await s.page.locator('.panel .pv-foot button.primary').isDisabled(), true, 'Preview stays disabled above the cancellation line limit');
    assert.deepEqual(cancelCalls(s, 'preview'), [], 'an over-limit cancellation never reaches Preview');
    assertCancelOnly(s);
  } finally { await s.close(); }
});

async function openEditBoundary(t, name) {
  const data = await largeOrder();
  data.lines = data.lines.slice(0, 50).map((line, index) => ({ ...line, qty: 1, ordered: 1, fulfilled: 0, canceled: 0, cancelable: 1, editable: true,
    unitPrice: 1, originalUnit: 1, listPrice: 1, lineAmount: 1, adjusted: 1, total: 1, tax: 0.1,
    taxLines: [{ id: id('DTX', index), name: 'Sales tax', type: 'Estimated', rate: 10, amount: 0.1 }] }));
  Object.assign(data.order, { GrandTotalAmount: 63.65, TotalAdjustedProductAmount: 50, TotalAdjustedDeliveryAmount: 7.99, TotalTaxAmount: 5.66 });
  const s = await openEdit(t, pw, name, { orderData: data, operations: ['change.preview'] });
  await chooseReason(s);
  for (const line of data.lines) await field(s.panel, `q:${line.id}`).fill('2');
  return { s, data };
}

test('Edit accepts exactly 100 non-cancel changes from 50 line-and-tax updates', browser, async (t) => {
  const { s, data } = await openEditBoundary(t, 'edit-one-hundred-parts');
  const held = s.fixture.holdNext(op('change.preview'));
  await s.preview.click();
  await held.started;
  const [request] = actionCalls(s, 'change.preview');
  assert.equal(request.lines.length, 50);
  assert.equal(request.taxes.length, 50);
  held.release({ status: 200, json: { preview: { amount: 0, tax: 0, grandTotal: data.order.GrandTotalAmount } } });
  await s.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).waitFor();
  s.assertHealthy();
});

test('Edit blocks 101 non-cancel changes before it calls the action gate', browser, async (t) => {
  const { s, data } = await openEditBoundary(t, 'edit-one-hundred-one-parts');
  const alternate = data.deliveryMethods.find((method) => method.id !== data.groups[0].methodId);
  assert.ok(alternate, 'the fixture includes an alternate delivery method');
  await field(s.panel, `method:${data.groups[0].id}`).selectOption(alternate.id);
  await s.panel.getByText('One edit makes 100 changes at most, and this one makes 101: each line, tax line, discount and ship-to it changes or adds counts. Change fewer lines, and the rest in another edit.', { exact: true }).waitFor();
  assert.equal(await s.preview.isDisabled(), true);
  assert.deepEqual(actionCalls(s, 'change.preview'), []);
  s.assertHealthy();
});

test('A failed 2,000-line cancellation is not replayed after the order reloads', browser, async (_t) => {
  const data = cancellable(await largeOrder());
  const s = await openCancelSession(pw, 'cancel-two-thousand-uncertain', { account: ACCOUNT, order: LARGE, orderData: data,
    setup: ({ fixture }) => {
      fixture.respondNext(cancelMatch('preview'), { status: 200, json: { preview: { amount: 2000, tax: 0, grandTotal: 2000, excess: 0, refundable: 0 } } });
      fixture.respondNext(cancelMatch('submit'), { status: 504, json: { error: 'Large cancellation timed out', unsure: true } });
    } });
  try {
    await reason(s.page).selectOption('Other');
    await s.page.getByRole('button', { name: 'Cancel everything that can be', exact: true }).click();
    await previewCancel(s);
    await s.page.locator('.pv-agree input').check();
    const refresh = s.page.waitForResponse((response) => new URL(response.url()).pathname === `/api/cs/order/${LARGE}` && response.ok());
    await s.page.locator('.pv-foot button.primary').click();
    await s.page.getByText(/may or may not have gone through/).waitFor();
    await refresh;
    assert.equal(cancelCalls(s, 'submit').length, 1, 'the 2,000-line request is never sent a second time');
    assert.equal(await s.page.locator('.pv-agree input').count(), 0, 'a fresh preview is required after an uncertain result');
    assertCancelOnly(s);
  } finally { await s.close(); }
});
