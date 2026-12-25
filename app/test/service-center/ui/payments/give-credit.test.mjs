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
import { agreement, assertRefusedSubmit, assertRejectedPreview, assertSingleSubmit, assertUnsureSubmit, assertWaitsForRead, bodies, browser, cents, eventually, isAction, openPayments, previewWithConsent, primary, shipped, short, variant } from './fixture.mjs';

const hash = (order) => `#/c/${order.account}/o/${order.id}/credit`;
const credit = (t, name, options = {}) => openPayments(t, name, { path: hash(shipped), ops: ['credit'], ...options });
const orderPath = `/api/cs/order/${shipped.id}`;
const panelOf = (page) => page.getByRole('region', { name: 'Give a credit', exact: true });
const donePanel = (page) => page.getByRole('region', { name: 'Give a credit: done', exact: true });
const unsure = 'Salesforce didn\'t answer, so the change may or may not have gone through. The order has been reloaded: check it before trying again.';
const action = { op: 'credit', panelOf, donePanel, reloadPath: orderPath, prepare: fill };
const preview = { op: 'credit.preview', orderSummaryId: shipped.id, amount: 10, reason: 'Damaged', note: '', lines: shipped.lines };
const submitOf = (body = preview) => ({ ...body, op: 'credit.submit', confirm: true });
// $4 of the $10 as a gift card on the Visa, the rest back to the cards, the Visa first.
const split = { credits: [{ paymentSummaryId: shipped.visa, amount: 4, creditType: 'Gift Card' }],
  refunds: [{ paymentSummaryId: shipped.visa, amount: cents(shipped.visaRoom - 4), cap: cents(shipped.visaRoom - 4) }, { paymentSummaryId: shipped.mastercard, amount: shipped.mastercardRoom, cap: shipped.mastercardRoom }] };

async function fill(panel, { amount = '10', reason = 'Damaged', note } = {}) {
  await panel.getByLabel('Amount of the credit', { exact: true }).fill(amount);
  if (reason) await panel.getByLabel('Reason', { exact: true }).selectOption(reason);
  if (note) await panel.getByRole('textbox', { name: 'Note for the order (optional)' }).fill(note);
}
async function splitCredit(panel, { type = 'Gift Card', amount = '4' } = {}) {
  await panel.getByLabel('Where it goes', { exact: true }).selectOption('split');
  await panel.getByLabel('Credit type', { exact: true }).selectOption(type);
  await panel.getByLabel('Amount as store credit, before tax', { exact: true }).fill(amount);
}
const footer = (panel) => panel.locator('.pv-foot');
const row = (page, label) => page.locator('table tr, dl > div').filter({ has: page.getByText(label, { exact: true }) });

test('Give a credit lists what has shipped and how much each line can take, and sends nothing until previewed', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-offered');
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await page.locator('button.act[aria-pressed="true"]').innerText(), 'Give a credit');
  const lines = panel.locator('table.lines tbody tr');
  assert.equal(await lines.count(), 2);
  for (const [name, of, amount, room] of [['Ridge 28L daypack', '1 of 1', '$119.00', '$119.00'], ['Insulated bottle 1L', '2 of 2', '$72.00', '$72.00']]) {
    const cells = await lines.filter({ hasText: name }).locator('td').allInnerTexts();
    assert.deepEqual(cells.slice(1).map((c) => c.trim()), [of, amount, room]);
  }
  assert.equal(await panel.getByLabel('Where it goes', { exact: true }).inputValue(), 'back', 'back to the payment methods by default');
  assert.equal(await primary(panel).isDisabled(), true, 'Preview is off until there is an amount');
  await footer(panel).getByText('Enter the amount of the credit.', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.preview'), []);
  assertHealthy();
});

test('Give a credit is off on an order with nothing shipped, and says why', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openPayments(t, 'credit-unshipped', { path: hash(short), ops: ['credit'] });
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Nothing has shipped that hasn’t come back, so there’s nothing to give a credit on.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.locator('button.act', { hasText: 'Give a credit' }).count(), 0, 'it is listed as not available');
  assert.deepEqual(bodies(fixture, 'credit.preview'), []);
  assertHealthy();
});

test('Give a credit previews the exact spread over the shipped lines and needs the customer’s agreement before it sends', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-consent');
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel);
  assert.equal(await primary(panel).innerText(), 'Preview');
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'credit.preview'), [preview], 'the preview is exactly what was typed, with no destination chosen');
  assert.deepEqual(bodies(fixture, 'credit.submit'), [], 'a preview sends no credit');
  for (const [label, value] of [['Off Ridge 28L daypack', '$6.23'], ['Off Insulated bottle 1L', '$3.77']]) {
    assert.equal(await row(page, label).first().locator('td, dd').last().innerText(), value, 'the $10 is shared over the lines by what is left on them');
  }
  await panel.getByText('$10.83', { exact: false }).first().waitFor();
  await panel.getByText('incl. $0.83 tax', { exact: true }).waitFor();
  await panel.getByText('$10.83 back', { exact: true }).waitFor();
  assert.equal(await primary(panel).innerText(), 'Give the credit');
  assertHealthy();
});

test('Give a credit sends the confirmed request once and shows the credit memo, the refund and the order’s new money', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-submit');
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel, { note: 'Late delivery' });
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath && r.ok());
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText(`The credit is on order ${shipped.number}.`, { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.submit'), [submitOf({ ...preview, note: 'Late delivery' })]);
  const result = await done.locator('dl, table').first().innerText();
  assert.match(result, /Change order\s+D801\w+/);
  assert.match(result, /Credit memo\s+DCM\w+/);
  assert.match(result, /Refund\s+\$10\.83 refund started/);
  const after = await (await reload).json();
  assert.deepEqual(after.memos, [], 'the memo is made and its money placed: no memo is left open to finish');
  assert.equal(after.can.settle, false, 'so Finish a refund is not offered');
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByText('Price adjustment', { exact: true }).first().waitFor();
  await page.locator('.ov-paid tr').filter({ hasText: 'Paid on Visa - 4242' }).filter({ hasText: '$139.17' }).waitFor();
  await eventually(async () => assert.equal(await page.getByText('Refund needed', { exact: true }).count(), 0, 'no refund is flagged'));
  assertHealthy();
});

test('Give a credit part as store credit sends the credit and the refunds in the order shown, and the result names both', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-split');
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel);
  assert.deepEqual(await panel.getByLabel('Where it goes', { exact: true }).locator('option').allInnerTexts(),
    ['Back to the payment methods', 'All as store credit', 'Part as store credit, the rest back']);
  await splitCredit(panel);
  await previewWithConsent(panel);
  await panel.getByText('$4.33 as store credit (Gift Card)', { exact: true }).waitFor();
  await panel.getByText('$6.50 back to Visa - 4242', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.preview'), [{ ...preview, where: split }]);
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  assert.deepEqual(bodies(fixture, 'credit.submit'), [submitOf({ ...preview, where: split })]);
  await done.getByText('$4.33 as store credit (Gift Card) · the payment credit', { exact: true }).waitFor();
  await done.getByText('$6.50 refund started', { exact: true }).waitFor();
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('tr').filter({ hasText: 'Payment credit · Gift Card' }).filter({ hasText: '$4.33' }).waitFor();
  assertHealthy();
});

test('Give a credit all as store credit sends credits only, and the destination order follows Move up', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-all-credit');
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel);
  // Moving the Mastercard up puts the rest of the money, and the credit, on it first.
  await panel.getByRole('button', { name: 'Move Mastercard - 5454 up', exact: true }).click();
  await panel.getByLabel('Where it goes', { exact: true }).selectOption('credit');
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Credit');
  await previewWithConsent(panel);
  const movedUp = { credits: [
    { paymentSummaryId: shipped.mastercard, amount: shipped.mastercardRoom, creditType: 'Credit' }, { paymentSummaryId: shipped.visa, amount: shipped.visaRoom, creditType: 'Credit' }] };
  assert.deepEqual(bodies(fixture, 'credit.preview'), [{ ...preview, where: movedUp }],
    'credits go over the cards in the order shown, each up to what it can take; the gate holds them to what the memo moves');
  const where = await panel.locator('.pv-where').innerText();
  assert.match(where, /as store credit \(Credit\)/);
  assert.doesNotMatch(where, /back to/i, 'nothing is refunded to a card');
  await primary(panel).click();
  await donePanel(page).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.submit'), [submitOf({ ...preview, where: movedUp })],
    'the confirmed request keeps the Mastercard first and the Visa second, with their amounts and credit type');
  assertHealthy();
});

test('Give a credit holds the amount to the shipped lines, the policy, what was paid and the destinations before it previews', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-limits');
  const panel = panelOf(page);
  await panel.waitFor();
  const off = async (message) => {
    await footer(panel).getByText(message, { exact: true }).waitFor();
    assert.equal(await primary(panel).isDisabled(), true, `Preview is off: ${message}`);
  };
  await fill(panel, { amount: '500', reason: '' });
  await off('The credit can be at most $191.00, what’s left on the shipped lines.');
  await fill(panel, { amount: '60', reason: '' });
  await off('Choose a reason.');
  await fill(panel, { amount: '60' });
  await off('This takes $60.00 off, and an order can get at most $50.00.');
  await panel.getByRole('alert').filter({ hasText: 'Not allowed by the adjustment policy: This takes $60.00 off, and an order can get at most $50.00.' }).waitFor();
  await fill(panel, { amount: '45' });
  await off("This takes $45.00 off, 23.6% of the order's products, and an order can get at most 20%.");
  await fill(panel, { amount: '10' });
  await primary(panel).waitFor();
  assert.equal(await primary(panel).isEnabled(), true, 'inside every limit, Preview is on');
  await panel.getByLabel('Where it goes', { exact: true }).selectOption('credit');
  await off('Choose a credit type.');
  await panel.getByLabel('Where it goes', { exact: true }).selectOption('split');
  await off('Choose a credit type.');
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Gift Card');
  await off('Enter how much goes on as credit.');
  await splitCredit(panel, { amount: '11' });
  await off('At most $10.00, the credit before tax, can go on as store credit.');
  await splitCredit(panel, { amount: '4' });
  const visa = panel.getByLabel('Amount back to Visa - 4242', { exact: true });
  await visa.fill('500');
  await off(`Visa - 4242 can take at most $${cents(shipped.visaRoom - 4).toFixed(2)} back after $4.00 as store credit.`);
  await visa.fill('');
  assert.equal(await primary(panel).isEnabled(), true);
  assert.deepEqual(bodies(fixture, 'credit.preview'), [], 'nothing outside the limits was previewed');
  assertHealthy();
});

test('Give a credit asks for nothing on an order whose payments are all refunded', browser, async (t) => {
  const json = await variant(orderPath, (d) => { for (const p of d.payments) p.AvailableToRefundAmount = 0; });
  const { page, fixture, assertHealthy } = await credit(t, 'credit-nothing-paid', { setup: ({ fixture: f }) => f.respondAlways(orderPath, { status: 200, json }) });
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel, { amount: '5' });
  await footer(panel).getByText('Nothing the customer has paid is left to give back.', { exact: true }).waitFor();
  assert.equal(await primary(panel).isDisabled(), true);
  assert.deepEqual(bodies(fixture, 'credit.preview'), []);
  assertHealthy();
});

test('Changing any input after a preview takes the agreement away and needs a fresh preview before Submit', browser, async (t) => {
  const { page, fixture, assertHealthy } = await credit(t, 'credit-fresh-preview');
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel);
  await previewWithConsent(panel);
  await fill(panel, { amount: '12' });
  await eventually(async () => {
    assert.equal(await agreement(panel).count(), 0, 'the agreement is gone');
    assert.equal(await primary(panel).innerText(), 'Preview', 'and Submit with it');
  });
  await previewWithConsent(panel);
  await primary(panel).click();
  await donePanel(page).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.preview').map((b) => b.amount), [10, 12]);
  assert.deepEqual(bodies(fixture, 'credit.submit').map((b) => b.amount), [12], 'only the amount that was previewed last was sent');
  assertHealthy();
});

test('Give a credit sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await credit(t, 'credit-double-click');
  const panel = panelOf(session.page);
  await panel.waitFor();
  await fill(panel);
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'credit', () => donePanel(session.page).waitFor());
  session.assertHealthy();
});

test('A credit with no answer is unsure: it is not offered again as it is and the order is read before another try', browser, async (t) => {
  await assertUnsureSubmit(await credit(t, 'credit-unsure'), action, unsure);
});

test('A credit refused outright shows why, changes nothing and needs a new preview and consent', browser, async (t) => {
  await assertRefusedSubmit(await credit(t, 'credit-refused'), action, 'The order changed. Preview it again.');
});

test('A credit whose store credit failed says the credit was not finished and leaves the memo to finish', browser, async (t) => {
  const memoId = 'DCM000000000099', skipped = 'The store credit wasn’t made, so nothing was refunded';
  const failed = { submitted: true, changeOrderIds: { post: 'D801FAIL' }, creditMemo: { id: memoId }, credit: { started: false, error: 'The gift card could not be issued.' },
    refund: { started: false, skipped: true, creditMemoId: memoId, error: skipped }, balances: { refundable: 10.83 }, where: { credits: split.credits } };
  // The order as the page reads it after the submit: the memo is still open with its whole balance.
  const after = await variant(orderPath, (d) => { d.memos = [{ id: memoId, number: 'CM-9999', total: 10.83, balance: 10.83, credited: false }]; d.can.settle = true; });
  const session = await credit(t, 'credit-partial');
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await fill(panel);
  await splitCredit(panel);
  await previewWithConsent(panel);
  fixture.respondNext(isAction('credit.submit'), { status: 200, json: failed });
  fixture.respondNext(orderPath, { status: 200, json: after });
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath && r.ok());
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  const result = await done.locator('dl, table').first().innerText();
  assert.match(result, /Store credit\s+Not made: The gift card could not be issued\./);
  assert.match(result, new RegExp(`Refund\\s+Didn.t start: ${skipped}\\. Finish it with Finish a refund on this order\\.`));
  assert.doesNotMatch(result, /refund started/i, 'no refund is reported as started');
  assert.equal(bodies(fixture, 'credit.submit').length, 1);
  const read = await (await reload).json();
  assert.equal(read.memos.length, 1, 'the memo is still open after the reload');
  assert.equal(read.can.settle, true, 'so Finish a refund is offered for what is left');
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Finish a refund', exact: true }).waitFor();
  session.assertHealthy();
});
test('A rejected preview shows why and offers no consent', browser, async (t) => {
  await assertRejectedPreview(await credit(t, 'credit-preview-rejected'), action, 'A line has less left than that.');
});

test('Give a credit waits for the order, then offers the action', browser, async (t) => {
  await assertWaitsForRead((options) => credit(t, 'credit-loading', options), action);
});

test('Give a credit works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await credit(t, 'credit-spanish', { query: '?lang=es', theme: 'slds-dark', path: `#/c/${shipped.account}/o/${shipped.id}` });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = page.locator('button.act', { hasText: 'Dar un crédito' });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Dar un crédito', exact: true });
  const amount = panel.getByLabel('Importe del crédito', { exact: true });
  await amount.waitFor();
  await amount.focus();
  await page.keyboard.type('10');
  const reason = panel.getByRole('combobox', { name: 'Motivo', exact: true });
  await reason.focus();
  // Type-ahead picks the reason the same way on every platform; Arrow Down opens the list on macOS instead of stepping through it.
  await page.keyboard.type('Dam');
  assert.equal(await reason.inputValue(), 'Damaged', 'type-ahead picked the reason');
  const previewButton = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await previewButton.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  await primary(panel).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('region', { name: /^Dar un crédito: / }).waitFor();
  assert.deepEqual(bodies(fixture, 'credit.submit'), [submitOf()]);
  session.assertHealthy();
});
