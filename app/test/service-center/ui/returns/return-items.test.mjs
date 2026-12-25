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
import { LATE_DELIVERY, newDemo, agreement, assertLatePreviewIgnored, assertOnlyReturnWrites, assertPreviewDropped, bodies, browser, combo, doneOf, dollars, field, kit, lateReturnText, lineOf, openPanel, openReturns, orderRead, previewWithConsent, primary, refundedTotal, refundOf, rejectPreview, roundMoney, shipped, submitOnce, submitRefused, unshipped, variantOrder, keyboardPreviewAndConsent, hint } from './fixture.mjs';

// Return items: the order's items come back now, with no return order, and a credit memo and refund follow at once.
const label = 'Return items';
const open = (t, name, options) => openPanel(t, name, label, '/return', options);
const qty = (panel, line) => field(panel, `rt:${line.id}`);
const shippingBox = (panel) => panel.getByRole('checkbox', { name: 'Refund the delivery charge too', exact: true });
const request = (more = {}) => ({
  op: 'return.preview', orderSummaryId: shipped.id, reason: 'Damaged', shippingReduction: false,
  lines: [{ id: shipped.daypack.id, quantity: 1 }], ...more,
});

test('Return items offers only what can still go back, and holds each line to it', browser, async (t) => {
  const { panel, fixture, assertHealthy } = await open(t, 'return-eligible');
  // The daypack shipped once; of two bottles, one is already on a return order (RO-5786).
  const daypack = panel.getByRole('row').filter({ hasText: shipped.daypack.name });
  const bottle = panel.getByRole('row').filter({ hasText: shipped.bottle.name });
  await bottle.getByText('1 on a return order already').waitFor();
  assert.deepEqual((await daypack.getByRole('cell').allInnerTexts()).map((c) => c.trim()).slice(2, 5), ['1', '$119.00', '1']);
  assert.deepEqual((await bottle.getByRole('cell').allInnerTexts()).map((c) => c.trim()).slice(2, 5), ['2', '$36.00', '1']);
  assert.equal(await primary(panel).isDisabled(), true, 'nothing chosen yet');
  await hint(panel).getByText('Choose how many of each item to return.').waitFor();

  await combo(panel, 'Reason').selectOption('Damaged');
  await qty(panel, shipped.bottle).fill('2');
  await hint(panel).getByText('At most 1 of Insulated bottle 1L can be returned.').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'more than can go back cannot be previewed');
  await qty(panel, shipped.bottle).fill('1');
  assert.equal(await primary(panel).isEnabled(), true);
  await qty(panel, shipped.bottle).fill('0');
  await hint(panel).getByText('Choose how many of each item to return.').waitFor();
  assert.deepEqual(bodies(fixture, 'return.preview'), []);
  assertHealthy();
});

test('Return items needs a reason, and "Return everything that can be" fills each line to its limit', browser, async (t) => {
  const { panel, fixture, assertHealthy } = await open(t, 'return-reason');
  const reasons = await combo(panel, 'Reason').locator('option').allInnerTexts();
  assert.deepEqual(reasons, ['Choose a reason…', 'Damaged', 'Defective', 'Wrong Item', 'Wrong Quantity', 'Not Satisfied', 'Outdated', 'Other']);
  await panel.getByRole('button', { name: 'Return everything that can be', exact: true }).click();
  assert.equal(await qty(panel, shipped.daypack).inputValue(), '1');
  assert.equal(await qty(panel, shipped.bottle).inputValue(), '1', 'the bottle already on a return order is not counted');
  await hint(panel).getByText('Choose a reason.').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'a quantity with no reason cannot be previewed');
  await combo(panel, 'Reason').selectOption('Wrong Item');
  await primary(panel).click();
  await agreement(panel).waitFor();
  assert.deepEqual(bodies(fixture, 'return.preview'), [request({
    reason: 'Wrong Item', lines: [{ id: shipped.daypack.id, quantity: 1 }, { id: shipped.bottle.id, quantity: 1 }],
  })]);
  assertHealthy();
});

test('Return items refunds what was previewed, with the delivery charge only when chosen, and refreshes the order', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'return-submit', { demo });
  const { page, panel, fixture } = session;
  await combo(panel, 'Reason').selectOption('Damaged');
  await qty(panel, shipped.daypack).fill('1');
  await previewWithConsent(panel);
  const withoutShipping = refundOf(shipped.daypack.unit);
  await panel.getByText('Preview from Order Management').waitFor();
  await panel.getByText(new RegExp(`Refund to the customer\\s*${dollars(withoutShipping).replace('$', '\\$')}`)).waitFor();

  // Choosing the delivery charge changes the request, so the first preview is stale and its consent is gone.
  await shippingBox(panel).check();
  await assertPreviewDropped(fixture, panel, 'return');
  await previewWithConsent(panel);
  const withShipping = refundOf(shipped.daypack.unit + shipped.shipping);
  await panel.getByText(new RegExp(`Refund to the customer\\s*${dollars(withShipping).replace('$', '\\$')}`)).waitFor();
  assert.deepEqual(bodies(fixture, 'return.preview'), [request(), request({ shippingReduction: true })]);

  const before = refundedTotal(await demo.route(`/api/cs/order/${shipped.id}`));
  const { sent, refreshed } = await submitOnce(session, panel, 'return', shipped.id);
  assert.deepEqual(sent, { ...request({ shippingReduction: true }), op: 'return.submit', confirm: true });
  const daypack = lineOf(refreshed, shipped.daypack.id);
  assert.equal(daypack.returned, 1);
  assert.equal(daypack.returnable, 0);
  assert.equal(roundMoney(refundedTotal(refreshed) - before), withShipping, 'the payments were refunded the previewed amount, delivery charge included');
  const done = doneOf(page, label);
  await done.getByText(`Returned on order ${shipped.number}.`, { exact: true }).waitFor();
  await done.getByText('Change order', { exact: true }).waitFor();
  await done.getByText('Credit memo', { exact: true }).waitFor();
  await done.getByText(`${dollars(withShipping)} refund started`, { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Return items', exact: true }).click();
  const again = page.getByRole('region', { name: label, exact: true });
  await again.getByRole('row').filter({ hasText: shipped.bottle.name }).waitFor();
  assert.equal(await field(again, `rt:${shipped.daypack.id}`).count(), 0, 'what came back is not offered again');
  assertOnlyReturnWrites(session);
});

test('Return items sends where the money goes with the preview and the submit', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'return-where', { demo });
  const { panel, fixture } = session;
  await combo(panel, 'Reason').selectOption('Defective');
  await qty(panel, shipped.daypack).fill('1');
  await combo(panel, 'Where it goes').selectOption({ label: 'All as store credit' });
  await panel.getByText('Choose a credit type.').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'store credit needs a credit type');
  await combo(panel, 'Credit type').selectOption({ label: 'Gift Card' });
  await previewWithConsent(panel);
  const [previewed] = bodies(fixture, 'return.preview');
  assert.ok(previewed.where?.credits?.length, 'the credit choice is part of the preview');
  // "All as store credit" offers each card's refundable amount as the chosen credit type; the gate clips it to what the return moves.
  const { payments } = await newDemo().route(`/api/cs/order/${shipped.id}`);
  assert.deepEqual(previewed.where.credits, payments.map((p) => ({ paymentSummaryId: p.Id, amount: p.AvailableToRefundAmount, creditType: 'Gift Card' })), 'Gift Card, on each card, for what it can still give back');
  assert.equal(previewed.where.refunds?.length || 0, 0, 'and nothing is sent back to the cards');
  const sum = (list, key) => roundMoney(list.reduce((n, x) => n + x[key], 0));
  const before = await demo.route(`/api/cs/order/${shipped.id}`);
  const { refreshed } = await submitOnce(session, panel, 'return', shipped.id);
  assert.deepEqual(bodies(fixture, 'return.submit')[0].where, previewed.where, 'the submit carries the previewed choice');
  // What the return moves (one daypack and its tax) goes on as Gift Card credit, and none of it goes back to a card.
  const made = refreshed.credits.filter((c) => !before.credits.some((b) => b.id === c.id));
  assert.ok(made.length, 'the return issued store credit');
  assert.deepEqual([...new Set(made.map((c) => c.type))], ['Gift Card']);
  assert.equal(sum(made, 'amount'), refundOf(shipped.daypack.unit), 'the credit is what the return moves');
  assert.equal(sum(refreshed.payments, 'RefundedAmount'), sum(before.payments, 'RefundedAmount'), 'the original payment methods are not refunded');
  assertOnlyReturnWrites(session);
});

test('Return items ignores a preview answered after its inputs changed', browser, async (t) => {
  const { panel, fixture } = await open(t, 'return-late-preview');
  await combo(panel, 'Reason').selectOption('Damaged');
  await qty(panel, shipped.daypack).fill('1');
  await assertLatePreviewIgnored(fixture, panel, 'return', () => qty(panel, shipped.bottle).fill('1'));
  assert.deepEqual(bodies(fixture, 'return.preview').map((b) => b.lines.length), [1, 2], 'the second preview carries the changed quantity');
});
test('Return items drops its preview when any input changes, and a refused preview or submit leaves nothing to confirm', browser, async (t) => {
  const session = await open(t, 'return-stale-failure');
  const { page, panel, fixture } = session;
  await combo(panel, 'Reason').selectOption('Damaged');
  await qty(panel, shipped.daypack).fill('1');

  await previewWithConsent(panel);
  await combo(panel, 'Reason').selectOption('Other');
  await assertPreviewDropped(fixture, panel, 'return');
  await previewWithConsent(panel);
  await qty(panel, shipped.bottle).fill('1');
  await assertPreviewDropped(fixture, panel, 'return');

  await rejectPreview(fixture, panel, 'return', 'Order Management can’t preview this return.');
  await previewWithConsent(panel);
  const refreshed = await submitRefused(session, panel, 'return', shipped.id);
  assert.equal(lineOf(refreshed, shipped.daypack.id).returnable, 1, 'a refused submit changed nothing');
  assert.deepEqual(bodies(fixture, 'return.submit').map((b) => b.confirm), [true], 'only the refused submit was sent');

  // A fresh preview and consent can still be submitted afterwards.
  await previewWithConsent(panel);
  await primary(panel).click();
  await doneOf(page, label).getByText(`Returned on order ${shipped.number}.`, { exact: true }).waitFor();
  assert.equal(bodies(fixture, 'return.submit').length, 2);
  await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
  assertOnlyReturnWrites(session);
});

test('Return items sends one submit however often Submit is clicked while it is pending', browser, async (t) => {
  const session = await open(t, 'return-pending');
  const { page, panel } = session;
  await combo(panel, 'Reason').selectOption('Damaged');
  await qty(panel, shipped.daypack).fill('1');
  await previewWithConsent(panel);
  const { refreshed } = await submitOnce(session, panel, 'return', shipped.id);
  assert.equal(lineOf(refreshed, shipped.daypack.id).returned, 1);
  await doneOf(page, label).getByText(`Returned on order ${shipped.number}.`, { exact: true }).waitFor();
  assertOnlyReturnWrites(session);
});

test('Return items is held to the return policy window: Block stops the preview, Warn only says so', browser, async (t) => {
  // The sample's lines are moved to LATE_DELIVERY, past the days the order's policy allows.
  const late = (order) => { for (const line of order.lines) line.deliveredAt = LATE_DELIVERY; };
  for (const [enforce, blocks] of [['block', true], ['warn', false]]) {
    const json = await variantOrder(shipped.id, (order) => { late(order); order.policy.return.enforce = enforce; });
    const session = await openReturns(t, `return-policy-${enforce}`, {
      suffix: '/return',
      setup: ({ fixture }) => fixture.respondAlways(`/api/cs/order/${shipped.id}`, { status: 200, json }),
    });
    const lateText = lateReturnText();
    if (blocks) {
      const panel = session.page.locator('section.panel').filter({ hasText: lateText });
      await panel.waitFor();
      assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0, 'a Block policy offers no Preview');
      assert.equal(await field(panel, `rt:${shipped.daypack.id}`).count(), 0);
    } else {
      const panel = session.page.locator('section.panel').first();
      await combo(panel, 'Reason').selectOption('Damaged');
      await qty(panel, shipped.daypack).fill('1');
      await previewWithConsent(panel);
      await session.page.locator('section.panel').filter({ hasText: lateText }).waitFor();
      assert.equal(bodies(session.fixture, 'return.preview').length, 1, 'a Warn policy still previews');
    }
    assert.deepEqual(bodies(session.fixture, 'return.submit'), []);
    session.assertHealthy();
  }
});

test('Return items takes a bundle whole: one row, every part in the request, and no part alone', browser, async (t) => {
  const session = await open(t, 'return-bundle', { order: kit, query: '' });
  const { panel, fixture } = session;
  const main = panel.getByRole('row').filter({ hasText: kit.main.name });
  await main.getByText('Bundle', { exact: true }).waitFor();
  await panel.getByText('Returns with it: 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Trail guide, 1 Camp chair.').waitFor();
  assert.equal(await panel.getByRole('row').filter({ hasText: 'Fuel canister' }).getByRole('textbox').count(), 0, 'a part has no quantity of its own');
  await field(panel, `rt:${kit.main.id}`).fill('2');
  await hint(panel).getByText('At most 1 of Summit camp kit can be returned.').waitFor();
  await field(panel, `rt:${kit.main.id}`).fill('1');
  await combo(panel, 'Reason').selectOption('Defective');
  await previewWithConsent(panel);
  const [body] = bodies(fixture, 'return.preview');
  assert.deepEqual(body.lines.map((l) => l.id).sort(), [kit.main.id, ...kit.parts].sort());
  assert.deepEqual(Object.fromEntries(body.lines.map((l) => [l.id, l.quantity])), kit.quantities);
  const { refreshed } = await submitOnce(session, panel, 'return', kit.id);
  for (const id of [kit.main.id, ...kit.parts]) assert.equal(lineOf(refreshed, id).returnable, 0, `${id} went back with the bundle`);
  assertOnlyReturnWrites(session);
});

test('Return items is not offered when nothing has shipped, and a direct link says why', browser, async (t) => {
  const session = await openReturns(t, 'return-unshipped', { order: unshipped, suffix: '/return' });
  const { page, fixture } = session;
  await page.getByText('Nothing has shipped that hasn’t been returned already.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Return items', exact: true }).count(), 0, 'the bar does not offer it');
  assert.deepEqual(fixture.calls.filter((c) => c.body?.op), []);
  session.assertHealthy();
});

test('Return items shows a failed order read instead of an empty panel, and recovers on retry', browser, async (t) => {
  const session = await openReturns(t, 'return-read-failure', {
    suffix: '/return',
    setup: ({ fixture }) => fixture.respondNext((call) => call.pathname === `/api/cs/order/${shipped.id}`, { status: 503, json: { error: 'Order Management is unavailable' } }),
  });
  const { page } = session;
  await page.getByText('Order Management is unavailable').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  await Promise.all([orderRead(page, shipped.id), page.reload()]);
  await page.getByRole('region', { name: label, exact: true }).getByRole('button', { name: 'Preview', exact: true }).waitFor();
});

test('Return items works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await openReturns(t, 'return-spanish', { suffix: '/return', query: '?lang=es', theme: 'slds-dark' });
  const { page } = session;
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const panel = page.locator('section.panel').first();
  const input = qty(panel, shipped.daypack);
  await input.waitFor();
  await input.focus();
  await page.keyboard.type('1');
  const reason = field(panel, 'reason');
  await reason.press('d');
  assert.equal(await reason.inputValue(), 'Damaged');
  await keyboardPreviewAndConsent(session, panel, 'return');
  session.assertHealthy();
});
