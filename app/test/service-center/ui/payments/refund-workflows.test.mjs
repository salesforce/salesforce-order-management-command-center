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
import { agreement, assertSingleSubmit, bodies, browser, isAction, openPayments, previewWithConsent, primary } from './fixture.mjs';

const credit = { account: 'DACC00000000001', id: 'DOS000000000012', number: '00035786' };
const refund = { account: 'DACC00000000002', id: 'DOS000000000032', number: '00035746', memo: 'DCM000000000070', amount: 8.5 };
const excess = { account: 'DACC00000000001', id: 'DOS000000000017', number: '00035779', amount: 15 };
const hash = (order, action) => `#/c/${order.account}/o/${order.id}/${action}`;
const orderPath = (order) => `/api/cs/order/${order.id}`;
const panelOf = (page, name) => page.getByRole('region', { name, exact: true });
const field = (panel, key) => panel.locator(`[data-key="${key}"]`);

function creditRequest() {
  return { op: 'credit.preview', orderSummaryId: credit.id, amount: 10, reason: 'Other', note: 'Late delivery',
    lines: [{ id: 'DOI000000000014', room: 119 }, { id: 'DOI000000000015', room: 72 }] };
}

test('Give a credit previews the shipped lines, needs consent, and refreshes the order after one exact submit', browser, async (t) => {
  const session = await openPayments(t, 'credit-complete', { path: hash(credit, 'credit'), ops: ['credit'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Give a credit');
  await panel.waitFor();
  await panel.getByLabel('Amount of the credit', { exact: true }).fill('10');
  await panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
  await panel.getByLabel('Note for the order (optional)', { exact: true }).fill('Late delivery');
  await primary(panel).click();
  const preview = creditRequest();
  await agreement(panel).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.preview'), [preview]);
  assert.equal(await primary(panel).isDisabled(), true, 'a preview is not customer consent');
  await agreement(panel).check();
  const refresh = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath(credit) && response.ok());
  await primary(panel).click();
  const done = panelOf(page, 'Give a credit: done');
  await done.getByText('The credit is on order 00035786.', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.submit'), [{ ...preview, op: 'credit.submit', confirm: true }]);
  await refresh;
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  const paid = page.locator('.ov-paid');
  await paid.getByText('$139.17', { exact: true }).waitFor();
  assert.match(await paid.innerText(), /Paid on Visa - 4242\s+\$139\.17/, 'the refreshed Visa balance is rendered after closing the result');
  session.assertHealthy();
});

test('Give a credit sends the selected split of store credit and capped refunds to the payment methods', browser, async (t) => {
  const session = await openPayments(t, 'credit-split-routing', { path: hash(credit, 'credit'), ops: ['credit'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Give a credit');
  await panel.waitFor();
  await panel.getByLabel('Amount of the credit', { exact: true }).fill('10');
  await panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
  await field(panel, 'where').selectOption('split');
  await field(panel, 'wtype').selectOption('Credit');
  await field(panel, 'wamt').fill('4');
  await primary(panel).click();
  const request = { ...creditRequest(), note: '', where: {
    credits: [{ paymentSummaryId: 'DOP000000000003', amount: 4, creditType: 'Credit' }],
    refunds: [{ paymentSummaryId: 'DOP000000000003', amount: 146, cap: 146 }, { paymentSummaryId: 'DOP000000000503', amount: 65.41, cap: 65.41 }],
  } };
  assert.deepEqual(bodies(fixture, 'credit.preview'), [request]);
  await agreement(panel).waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'the routed refund still needs fresh customer consent');
  await agreement(panel).check();
  await assertSingleSubmit(session, panel, 'credit', () => panelOf(page, 'Give a credit: done').waitFor());
  assert.deepEqual(bodies(fixture, 'credit.submit'), [{ ...request, op: 'credit.submit', confirm: true }]);
  session.assertHealthy();
});

test('Finish a refund uses the selected memo, sends once, and removes it after the refreshed order', browser, async (t) => {
  const session = await openPayments(t, 'settle-complete', { path: hash(refund, 'settle'), ops: ['settle'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Finish a refund');
  const preview = { op: 'settle.preview', orderSummaryId: refund.id, creditMemoId: refund.memo, amount: refund.amount, existingCredit: false };
  await panel.waitFor();
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'settle.preview'), [preview]);
  const refresh = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath(refund) && response.ok());
  await assertSingleSubmit(session, panel, 'settle', async () => panelOf(page, 'Finish a refund: done').getByText('$8.50 finished on order 00035746.', { exact: true }).waitFor());
  assert.deepEqual(bodies(fixture, 'settle.submit'), [{ ...preview, op: 'settle.submit', confirm: true }]);
  await refresh;
  await panelOf(page, 'Finish a refund: done').getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('.ov-paid').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Finish a refund', exact: true }).count(), 0, 'the completed memo is no longer actionable after closing the result');
  session.assertHealthy();
});

test('Finish a refund can put its entire credit memo balance onto a selected store-credit type', browser, async (t) => {
  const session = await openPayments(t, 'settle-all-credit', { path: hash(refund, 'settle'), ops: ['settle'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Finish a refund');
  await panel.waitFor();
  await field(panel, 'where').selectOption('credit');
  await field(panel, 'wtype').selectOption('Gift Card');
  await primary(panel).click();
  const request = { op: 'settle.preview', orderSummaryId: refund.id, creditMemoId: refund.memo, amount: refund.amount, existingCredit: false,
    where: { credits: [{ paymentSummaryId: 'DOP000000000007', amount: 256.54, creditType: 'Gift Card' }] } };
  assert.deepEqual(bodies(fixture, 'settle.preview'), [request]);
  await agreement(panel).check();
  await primary(panel).click();
  await panelOf(page, 'Finish a refund: done').waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [{ ...request, op: 'settle.submit', confirm: true }]);
  session.assertHealthy();
});

test('Finish a refund handles an overcharge without a credit memo as a direct excess refund', browser, async (t) => {
  const session = await openPayments(t, 'settle-excess', { path: hash(excess, 'settle'), ops: ['settle'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Finish a refund');
  await panel.waitFor();
  await previewWithConsent(panel);
  const request = { op: 'settle.preview', orderSummaryId: excess.id, excess: excess.amount, amount: excess.amount, existingCredit: true };
  assert.deepEqual(bodies(fixture, 'settle.preview'), [request]);
  await primary(panel).click();
  await panelOf(page, 'Finish a refund: done').getByText('$15.00 finished on order 00035779.', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [{ ...request, op: 'settle.submit', confirm: true }]);
  session.assertHealthy();
});

test('An uncertain Finish a refund submission is not replayed and requires a fresh preview', browser, async (t) => {
  const session = await openPayments(t, 'settle-uncertain', { path: hash(refund, 'settle'), ops: ['settle'] });
  const { page, fixture } = session;
  const panel = panelOf(page, 'Finish a refund');
  await panel.waitFor();
  await previewWithConsent(panel);
  fixture.respondNext(isAction('settle.submit'), { status: 504, json: { error: 'Refund provider timed out', unsure: true } });
  const refresh = page.waitForResponse((response) => new URL(response.url()).pathname === orderPath(refund) && response.ok());
  await primary(panel).click();
  await page.getByText(/may or may not have gone through/).waitFor();
  await refresh;
  assert.equal(await agreement(panel).count(), 0, 'the previous consent cannot submit again');
  assert.equal(await primary(panel).innerText(), 'Preview');
  assert.equal(bodies(fixture, 'settle.submit').length, 1, 'the uncertain refund was not retried');
  session.assertHealthy();
});
