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
import { T0 } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { agreement, assertRefusedSubmit, assertRejectedPreview, assertSingleSubmit, assertUnsureSubmit, assertWaitsForRead, bodies, browser, cents, eventually, excess, isAction, memo, openPayments, previewWithConsent, primary, shipped, variant } from './fixture.mjs';

const hash = (order, account = memo.account) => `#/c/${account}/o/${order}/settle`;
const finish = (t, name, options = {}) => openPayments(t, name, { path: hash(memo.order), ops: ['settle'], ...options });
const finishExcess = (t, name, options = {}) => openPayments(t, name, { path: hash(excess.id, excess.account), ops: ['settle'], ...options });
const orderPath = (id = memo.order) => `/api/cs/order/${id}`;
const panelOf = (page) => page.getByRole('region', { name: 'Finish a refund', exact: true });
const donePanel = (page) => page.getByRole('region', { name: 'Finish a refund: done', exact: true });
const unsure = 'Salesforce didn\'t answer, so the change may or may not have gone through. The order has been reloaded: check it before trying again.';
const action = { op: 'settle', panelOf, donePanel, get reloadPath() { return orderPath(); } };
const preview = { op: 'settle.preview', orderSummaryId: memo.order, creditMemoId: memo.id, amount: memo.balance, existingCredit: false };
const submitOf = (body = preview) => ({ ...body, op: 'settle.submit', confirm: true });
const previewExcess = { op: 'settle.preview', orderSummaryId: excess.id, excess: excess.amount, amount: excess.amount, existingCredit: true };
const where = (panel) => panel.getByLabel('Where it goes', { exact: true });
const footer = (panel) => panel.locator('.pv-foot');
const refundNeeded = (page) => page.getByText('Refund needed', { exact: true });

// A second open credit memo on the order the page reads, for a choice the sample org has only one of.
const second = { id: 'DCM000000000071', number: 'CM-5747', total: 5, balance: 5, credited: false };
const withMemos = (...memos) => variant(orderPath(), (d) => { d.memos = memos; });

test('Finish a refund lists the open credit memo with what is left on it and picks it', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-offered');
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await page.locator('button.act[aria-pressed="true"]').innerText(), 'Finish a refund');
  const memoRow = panel.locator('table.lines tbody tr').filter({ hasText: memo.title });
  assert.deepEqual((await memoRow.locator('td').allInnerTexts()).slice(1).map((c) => c.trim()), [memo.title, '$8.50', '$8.50', 'None yet']);
  assert.equal(await panel.getByRole('radio', { name: `Finish ${memo.title}`, exact: true }).isChecked(), true, 'the only open memo is already picked');
  assert.equal(await where(panel).inputValue(), 'back');
  await refundNeeded(page).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.preview'), [], 'opening the action sends nothing');
  assertHealthy();
});

test('Finish a refund previews the picked memo and needs the customer’s agreement before it sends', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-consent');
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'settle.preview'), [preview], 'no destination chosen: Order Management places it');
  assert.deepEqual(bodies(fixture, 'settle.submit'), [], 'a preview sends no refund');
  await panel.getByText('$8.50 back to Visa - 4242', { exact: true }).waitFor();
  await panel.getByText(memo.title, { exact: true }).first().waitFor();
  assert.equal(await primary(panel).innerText(), 'Finish it');
  assertHealthy();
});

test('Finish a refund sends the confirmed request once, finishes the memo and clears the order’s refund flag', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-submit');
  const panel = panelOf(page);
  await panel.waitFor();
  await refundNeeded(page).waitFor();
  await previewWithConsent(panel);
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath() && r.ok());
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText(`$8.50 finished on order ${memo.orderNumber}.`, { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf()]);
  assert.match(await done.locator('dl, table').first().innerText(), new RegExp(`Credit memo\\s+${memo.title}[\\s\\S]*Refund\\s+\\$8\\.50 refund started`));
  const after = await (await reload).json();
  assert.deepEqual(after.memos, [], 'the memo is read again and none is open');
  assert.equal(after.can.settle, false);
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await eventually(async () => {
    assert.equal(await refundNeeded(page).count(), 0, 'the flag is gone');
    assert.equal(await page.locator('button.act', { hasText: 'Finish a refund' }).count(), 0, 'it is not offered again');
  });
  assertHealthy();
});

test('Finish a refund all as store credit sends the credit to the card, the memo and its type, and the result names it', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-all-credit');
  const panel = panelOf(page);
  await panel.waitFor();
  assert.deepEqual(await where(panel).locator('option').allInnerTexts(), ['Back to Visa - 4242', 'All as store credit', 'Part as store credit, the rest back']);
  await where(panel).selectOption('credit');
  await footer(panel).getByText('Choose a credit type.', { exact: true }).waitFor();
  assert.equal(await primary(panel).isDisabled(), true);
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Gift Card');
  await previewWithConsent(panel);
  // The page sends each card's full room as credit, in order; the gate (not the page) clips it to the memo's $8.50.
  const where_ = { credits: [{ paymentSummaryId: memo.visa, amount: memo.visaRoom, creditType: 'Gift Card' }] };
  assert.deepEqual(bodies(fixture, 'settle.preview'), [{ ...preview, where: where_ }]);
  await panel.getByText('$8.50 as store credit (Gift Card)', { exact: true }).waitFor();
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf({ ...preview, where: where_ })]);
  await done.getByText('$8.50 as store credit (Gift Card) · the payment credit', { exact: true }).waitFor();
  assert.equal(await done.getByText('refund started', { exact: false }).count(), 0, 'all of it went on as credit: no refund');
  await done.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('tr').filter({ hasText: 'Payment credit · Gift Card' }).filter({ hasText: '$8.50' }).waitFor();
  assertHealthy();
});

test('Finish a refund part as store credit sends the credit and the refund to the card, each within what it can take', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-split');
  const panel = panelOf(page);
  await panel.waitFor();
  await where(panel).selectOption('split');
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Gift Card');
  const credit = panel.getByLabel('Amount as store credit', { exact: true });
  await credit.fill('3');
  await previewWithConsent(panel);
  const card = bodies(fixture, 'settle.preview')[0].where;
  assert.deepEqual(card.credits, [{ paymentSummaryId: memo.visa, amount: 3, creditType: 'Gift Card' }]);
  // The page sends the card's whole room after the credit; the gate (not the page) clips it to the memo's $8.50.
  const room = cents(memo.visaRoom - 3);
  assert.deepEqual(card.refunds, [{ paymentSummaryId: memo.visa, amount: room, cap: room }]);
  await panel.getByText('$3.00 as store credit (Gift Card)', { exact: true }).waitFor();
  await panel.getByText('$5.50 back to Visa - 4242', { exact: true }).waitFor();
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText('$3.00 as store credit (Gift Card) · the payment credit', { exact: true }).waitFor();
  await done.getByText('$5.50 refund started', { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf({ ...preview, where: { credits: card.credits, refunds: card.refunds } })], 'the confirmed submit carries the credit, the refund and its cap');
  assertHealthy();
});

test('Finish a refund keeps the destination within what each card can take and what the memo leaves', browser, async (t) => {
  // The sample's two-card order, with an open memo it doesn't have: the page's own limits, with the preview answered from the memo order's.
  const order = await variant(orderPath(shipped.id), (d) => { d.memos = [{ id: memo.id, number: memo.title, total: 8.5, balance: 8.5, credited: false }]; d.can.settle = true; });
  const answer = await createDemo({ now: T0, latency: false }).route('/api/cs/action', { method: 'POST', body: JSON.stringify(preview) });
  const { page, fixture, assertHealthy } = await openPayments(t, 'finish-capacity', { path: hash(shipped.id, shipped.account), ops: ['settle'], setup: ({ fixture: f }) => {
    f.respondAlways(orderPath(shipped.id), { status: 200, json: order });
    f.respondAlways(isAction('settle.preview'), { status: 200, json: answer });
  } });
  const panel = panelOf(page);
  await panel.waitFor();
  const off = async (message) => {
    await footer(panel).getByText(message, { exact: true }).waitFor();
    assert.equal(await primary(panel).isDisabled(), true, `Preview is off: ${message}`);
  };
  const to = (label) => panel.getByLabel(`Amount back to ${label}`, { exact: true });
  await to('Visa - 4242').fill('9999');
  await off(`Visa - 4242 can take at most $${shipped.visaRoom.toFixed(2)} back.`);
  await to('Visa - 4242').fill('');
  await panel.getByRole('button', { name: 'Move Mastercard - 5454 up', exact: true }).click();
  await to('Mastercard - 5454').fill('8.5');
  assert.equal(await primary(panel).isEnabled(), true);
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'settle.preview'), [{ ...preview, orderSummaryId: shipped.id, where: { refunds: [
    { paymentSummaryId: shipped.mastercard, amount: 8.5, cap: shipped.mastercardRoom }, { paymentSummaryId: shipped.visa, amount: shipped.visaRoom, cap: shipped.visaRoom }] } }], 'the refunds are in the order shown, each with its cap');
  await to('Visa - 4242').fill('9');
  await footer(panel).getByText('The amounts add up to $17.50; this change moves $8.50.', { exact: true }).waitFor();
  assert.equal(await primary(panel).isDisabled(), true);
  assert.equal(await agreement(panel).count(), 0, 'and the agreement is gone');
  await where(panel).selectOption('split');
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Gift Card');
  await off('Enter how much goes on as credit.');
  await panel.getByLabel('Amount as store credit', { exact: true }).fill('3');
  await to('Mastercard - 5454').fill('9999');
  await off(`Mastercard - 5454 can take at most $${cents(shipped.mastercardRoom - 3).toFixed(2)} back after $3.00 as store credit.`);
  assertHealthy();
});

test('Changing where the money goes after a preview takes the agreement away and needs a fresh preview', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finish(t, 'finish-fresh-preview');
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await where(panel).selectOption('credit');
  await eventually(async () => {
    assert.equal(await agreement(panel).count(), 0, 'the agreement is gone');
    assert.equal(await primary(panel).innerText(), 'Preview');
  });
  await panel.getByLabel('Credit type', { exact: true }).selectOption('Credit');
  await previewWithConsent(panel);
  await primary(panel).click();
  await donePanel(page).waitFor();
  assert.equal(bodies(fixture, 'settle.preview').length, 2);
  assert.deepEqual(bodies(fixture, 'settle.submit').map((b) => b.where?.credits?.[0]?.creditType), ['Credit'], 'only what was previewed last was sent');
  assertHealthy();
});

test('Finish a refund finishes what was charged more than the order costs, straight back to the card', browser, async (t) => {
  const { page, fixture, assertHealthy } = await finishExcess(t, 'finish-excess');
  const panel = panelOf(page);
  await panel.waitFor();
  const radio = panel.getByRole('radio', { name: 'Finish what was charged more than the order costs', exact: true });
  assert.equal(await radio.isChecked(), true, 'with no open memo, the excess is picked');
  await panel.getByText('Refund only', { exact: true }).waitFor();
  await panel.getByText('This goes straight back to the payment methods it was charged on. It can’t go on as store credit: that needs a credit memo.', { exact: true }).waitFor();
  assert.equal(await where(panel).count(), 0, 'no store credit is offered without a memo');
  await refundNeeded(page).waitFor();
  const reload = page.waitForResponse((r) => new URL(r.url()).pathname === orderPath(excess.id) && r.ok());
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'settle.preview'), [previewExcess]);
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText(`$15.00 finished on order ${excess.number}.`, { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf(previewExcess)]);
  await done.getByText('$15.00 refund started', { exact: true }).waitFor();
  const after = await (await reload).json();
  assert.equal(after.excess, 0, 'the order is read again and nothing is overcharged');
  await eventually(async () => assert.equal(await refundNeeded(page).count(), 0));
  assertHealthy();
});

test('A choice of memos previews, submits and finishes the one that is picked', browser, async (t) => {
  const json = await withMemos({ id: memo.id, number: memo.title, total: 8.5, balance: 8.5, credited: false }, second);
  // The sample org doesn't hold the second memo, so its submit is answered here, in the shape the sample gives for the first.
  const started = { op: 'settle.submit', submitted: true, amount: second.balance, credit: null, refund: { started: true, operationId: 'D0Ba00000002110', creditMemoId: second.id } };
  const { page, fixture, assertHealthy } = await finish(t, 'finish-two-memos', { setup: ({ fixture: f }) => {
    f.respondAlways(orderPath(), { status: 200, json });
    f.respondAlways(isAction('settle.submit'), { status: 200, json: started });
  } });
  const panel = panelOf(page);
  await panel.waitFor();
  assert.equal(await panel.getByRole('radio', { name: `Finish ${memo.title}`, exact: true }).isChecked(), true, 'the first is picked');
  await panel.getByRole('radio', { name: `Finish ${second.number}`, exact: true }).check();
  await previewWithConsent(panel);
  const picked = { ...preview, creditMemoId: second.id, amount: second.balance };
  assert.deepEqual(bodies(fixture, 'settle.preview'), [picked]);
  await panel.getByText(second.number, { exact: true }).first().waitFor();
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText(`$5.00 finished on order ${memo.orderNumber}.`, { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf(picked)], 'the confirmed submit carries the picked memo and its amount');
  assert.match(await done.locator('dl, table').first().innerText(), new RegExp(`Credit memo\\s+${second.number}[\\s\\S]*Refund\\s+\\$5\\.00 refund started`));
  assertHealthy();
});
test('A credit memo that already has a payment credit, or whose credits can’t be read, can only be refunded', async (t) => {
  for (const [credited, note] of [[true, 'It already has a payment credit, so only a refund can finish it.'],
    [null, 'Its payment credits couldn’t be read, so whether it already has one isn’t known: only a refund can finish it.']]) {
    // A subtest per case, so each browser session closes when its case ends.
    await t.test(`credited: ${credited}`, browser, async (st) => {
      const json = await withMemos({ id: memo.id, number: memo.title, total: 8.5, balance: 8.5, credited });
      const { page, assertHealthy } = await finish(st, `finish-credited-${credited}`, { setup: ({ fixture: f }) => f.respondAlways(orderPath(), { status: 200, json }) });
      const panel = panelOf(page);
      await panel.waitFor();
      await panel.getByText(note, { exact: true }).waitFor();
      assert.equal(await where(panel).count(), 0, 'no store credit is offered');
      await panel.getByText(credited ? 'Already made' : 'Not known', { exact: true }).waitFor();
      assertHealthy();
    });
  }
});

test('Finish a refund is off when there is nothing left to finish, and opens nothing from a direct link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openPayments(t, 'finish-nothing', { path: hash(shipped.id, shipped.account), ops: ['settle'] });
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Nothing on this order is left to refund: no credit memo has money left, and it wasn’t charged more than it costs.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.locator('button.act', { hasText: 'Finish a refund' }).count(), 0);
  assert.deepEqual(bodies(fixture, 'settle.preview'), []);
  assertHealthy();
});

test('A refund already on its way is shown as pending and cannot be finished again', browser, async (t) => {
  const json = await variant(orderPath(excess.id), (d) => {
    d.excess = 0; d.can.settle = false;
    d.money = { ...d.money, excess: 0, refunding: true, flags: [{ kind: 'refunding', amount: excess.amount }] };
  });
  const { page, fixture, assertHealthy } = await finishExcess(t, 'finish-pending', { setup: ({ fixture: f }) => f.respondAlways(orderPath(excess.id), { status: 200, json }) });
  const panel = panelOf(page);
  await panel.waitFor();
  await panel.getByText('Nothing on this order is left to refund', { exact: false }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await refundNeeded(page).count(), 0, 'it is not flagged as owed again');
  const moneyCard = page.getByRole('region', { name: 'Money', exact: true });
  await moneyCard.getByText('Refund in progress', { exact: true }).waitFor();
  await moneyCard.getByText(`$${excess.amount.toFixed(2)} is on its way back to the customer.`, { exact: true }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.preview'), []);
  assertHealthy();
});

test('Finish a refund sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await finish(t, 'finish-double-click');
  const panel = panelOf(session.page);
  await panel.waitFor();
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'settle', () => donePanel(session.page).waitFor());
  session.assertHealthy();
});

test('A refund with no answer is unsure: it is not offered again as it is and the order is read before another try', browser, async (t) => {
  await assertUnsureSubmit(await finish(t, 'finish-unsure'), action, unsure);
});

test('A refund refused outright shows why, changes nothing and needs a new preview and consent', browser, async (t) => {
  await assertRefusedSubmit(await finish(t, 'finish-refused'), action, 'The credit memo changed. Preview it again.');
});

test('A refund that did not start says it is not finished and leaves the memo to finish again', browser, async (t) => {
  const failed = { submitted: true, amount: memo.balance, credit: null, refund: { started: false, creditMemoId: memo.id, error: 'The gateway refused the refund.' } };
  const session = await finish(t, 'finish-refund-failed');
  const { page, fixture } = session;
  const panel = panelOf(page);
  await panel.waitFor();
  await previewWithConsent(panel);
  fixture.respondNext(isAction('settle.submit'), { status: 200, json: failed });
  await primary(panel).click();
  const done = donePanel(page);
  await done.waitFor();
  await done.getByText(`Not finished on order ${memo.orderNumber}: the refund didn’t start. Finish a refund again for what’s left.`, { exact: true }).waitFor();
  await done.getByText('The gateway refused the refund.', { exact: false }).first().waitFor();
  assert.equal(bodies(fixture, 'settle.submit').length, 1);
  session.assertHealthy();
});

test('A rejected preview shows why and offers no consent', browser, async (t) => {
  await assertRejectedPreview(await finish(t, 'finish-preview-rejected'), action, 'This credit memo has nothing left to refund.');
});

test('Finish a refund waits for the order, then offers the action', browser, async (t) => {
  await assertWaitsForRead((options) => finish(t, 'finish-loading', options), action);
});

test('Finish a refund works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await finish(t, 'finish-spanish', { query: '?lang=es', theme: 'slds-dark', path: `#/c/${memo.account}/o/${memo.order}` });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = page.locator('button.act', { hasText: 'Finalizar un reembolso' });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Finalizar un reembolso', exact: true });
  const radio = panel.getByRole('radio').first();
  await radio.waitFor();
  await radio.focus();
  await page.keyboard.press('Space');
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
  await page.getByRole('region', { name: /^Finalizar un reembolso: / }).waitFor();
  assert.deepEqual(bodies(fixture, 'settle.submit'), [submitOf()]);
  session.assertHealthy();
});
