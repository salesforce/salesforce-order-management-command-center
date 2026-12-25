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
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { actionCalls, button, changeOps, chooseReason, field, openEdit, op, previewEdit } from './edit-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };

const undoOptions = {
  operations: [...changeOps, 'pay.preview', 'pay.submit'],
  pick: (order) => order.payments.length === 1 && order.payments[0].CapturedAmount === 0 && !!order.cards?.length,
};

async function submitChangedEdit(s, warehouseHasLine) {
  const { panel, line, fixture } = s;
  await chooseReason(s);
  await field(panel, `q:${line.id}`).fill(String(line.qty + 1));
  await (await previewEdit(s)).check();
  const refreshed = fixture.holdNext(s.orderPath);
  await button(panel, 'Submit changes').click();
  await refreshed.started;
  const current = await s.demo.route(s.orderPath);
  assert.equal(current.lines.find((item) => item.id === line.id).qty, line.qty + 1);
  if (!warehouseHasLine) return refreshed.release();
  const moved = current.lines.find((item) => item.id === line.id);
  Object.assign(moved, { editable: false, status: 'Allocated' });
  const warehouseSnapshot = { status: 200, json: current };
  fixture.respondAlways(s.orderPath, warehouseSnapshot);
  refreshed.release(warehouseSnapshot);
}

async function declinePayment(s) {
  const result = s.page.getByRole('region', { name: 'Edit order: done', exact: true });
  const payment = result.locator('.pay-after');
  await button(payment, 'Preview').click();
  const consent = payment.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true });
  await consent.check();
  s.fixture.respondNext(op('pay.submit'), { status: 402, json: { error: 'Sample payment declined', declined: true } });
  await payment.getByRole('button', { name: /^Take \$/ }).click();
  await payment.getByRole('alert').getByText('Sample payment declined', { exact: true }).waitFor();
  return { result, payment, consent };
}

function assertPaymentUsed(s) {
  assert.deepEqual(actionCalls(s, 'pay.submit').map((call) => call.use), [{ paymentSummaryId: s.data.cards[0].paymentSummaryId }]);
}

async function confirmUndo(s, { result, payment, consent }) {
  await button(payment, 'Undo the change').click();
  await button(payment, 'Preview').click();
  await consent.waitFor();
  assert.equal(await consent.isChecked(), false);
  assert.equal(await button(payment, 'Undo it').isDisabled(), true);
  const reverse = actionCalls(s, 'change.preview')[1];
  assert.deepEqual(reverse.lines, [{ id: s.line.id, quantity: s.line.qty, unitPrice: s.line.unitPrice, lineAmount: s.line.lineAmount }]);
  await consent.check();
  await button(payment, 'Undo it').click();
  await result.getByText(/The change was undone/).waitFor();
  assert.deepEqual(actionCalls(s, 'change.submit')[1], { ...reverse, op: 'change.submit', confirm: true });
  const restored = await s.demo.route(s.orderPath);
  assert.equal(restored.lines.find((item) => item.id === s.line.id).qty, s.line.qty);
  assert.equal(restored.order.GrandTotalAmount, s.data.order.GrandTotalAmount);
}

test('Service Edit previews and confirms Undo after a declined payment', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-undo-available', undoOptions);
  await submitChangedEdit(s, false);
  const declined = await declinePayment(s);
  assert.equal(await button(declined.payment, 'Undo the change').isDisabled(), false);
  await confirmUndo(s, declined);
  assertPaymentUsed(s);
  s.assertHealthy();
});

test('Service Edit refuses Undo after the changed line reaches a warehouse', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-undo-warehouse', undoOptions);
  await submitChangedEdit(s, true);
  const declined = await declinePayment(s);
  const undo = button(declined.payment, 'Undo the change');
  assert.equal(await undo.isDisabled(), true);
  await declined.payment.getByText(/already with a warehouse/).waitFor();
  assert.equal(actionCalls(s, 'change.preview').length, 1);
  assert.equal(actionCalls(s, 'change.submit').length, 1);
  assertPaymentUsed(s);
  s.assertHealthy();
});
