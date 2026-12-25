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
import { LATE_DELIVERY, agreement, assertLatePreviewIgnored, assertOnlyReturnWrites, assertPreviewDropped, bodies, browser, combo, doneOf, dollars, field, kit, lateReturnText, lineOf, openPanel, openReturns, previewWithConsent, newDemo, primary, refundedTotal, refundOf, rejectPreview, shipped, submitOnce, submitRefused, unshipped, variantOrder, keyboardPreviewAndConsent, hint } from './fixture.mjs';

// Return order: an RMA for what the customer will send back. Nothing is refunded until it is received.
const label = 'Return order';
const open = (t, name, options) => openPanel(t, name, label, '/rma', options);
const qty = (panel, line) => field(panel, `rm:${line.id}`);
const reasonBox = (panel) => combo(panel, 'Return reason');
const note = (panel) => panel.getByRole('textbox', { name: 'Note (optional)', exact: true });
const shippingBox = (panel) => panel.getByRole('checkbox', { name: 'Refund the delivery charge when it’s received', exact: true });
const request = (more = {}) => ({
  op: 'rma.preview', orderSummaryId: shipped.id, reason: 'Defective', changeReason: 'Defective', note: '', shippingReduction: false,
  lines: [{ id: shipped.daypack.id, quantity: 1 }], ...more,
});

test('Return order holds each line to what is left to expect back, and needs a quantity and a reason', browser, async (t) => {
  const { panel, fixture, assertHealthy } = await open(t, 'rma-quantities');
  await panel.getByRole('row').filter({ hasText: shipped.bottle.name }).getByText('1 on a return order already').waitFor();
  assert.equal(await primary(panel).isDisabled(), true);
  await hint(panel).getByText('Choose how many of each item they’ll send back.').waitFor();

  await qty(panel, shipped.bottle).fill('2');
  await hint(panel).getByText('At most 1 of Insulated bottle 1L can be returned.').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'more than is left cannot be previewed');
  await qty(panel, shipped.bottle).fill('1');
  await hint(panel).getByText('Choose a return reason.').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'a quantity with no reason cannot be previewed');
  assert.deepEqual(
    await reasonBox(panel).locator('option').allInnerTexts(),
    ['Choose a reason…', 'Damaged', 'Defective', 'Wrong Item', 'Wrong Quantity', 'Not Satisfied', 'Other'],
    'a return order takes the return order reasons',
  );
  await reasonBox(panel).selectOption('Wrong Quantity');
  assert.equal(await primary(panel).isEnabled(), true);
  assert.deepEqual(bodies(fixture, 'rma.preview'), []);
  assertHealthy();
});

test('Return order previews what is refunded once received, then makes the return order from exactly that preview', browser, async (t) => {
  const demo = newDemo();
  const session = await open(t, 'rma-submit', { demo });
  const { page, panel, fixture } = session;
  const before = await demo.route(`/api/cs/order/${shipped.id}`);
  await qty(panel, shipped.daypack).fill('1');
  await reasonBox(panel).selectOption('Defective');
  await note(panel).fill('  Sent the blue one, ordered black  ');
  await previewWithConsent(panel);
  const expected = request({ note: 'Sent the blue one, ordered black' });
  assert.deepEqual(bodies(fixture, 'rma.preview'), [expected], 'the note is trimmed and the reason is also the change reason');
  await panel.getByText('Once it’s received, the refund is').waitFor();
  await panel.getByText(dollars(refundOf(shipped.daypack.unit))).first().waitFor();
  assert.equal(bodies(fixture, 'rma.submit').length, 0, 'nothing is made by previewing');

  const { sent, refreshed } = await submitOnce(session, panel, 'rma', shipped.id);
  assert.deepEqual(sent, { ...expected, op: 'rma.submit', confirm: true });
  assert.equal(refreshed.returns.length, 2, 'the order now has a second return order');
  const made = refreshed.returns.find((ro) => ro.id !== shipped.returnOrder.id);
  assert.equal(made.status, 'Submitted');
  assert.deepEqual(made.lines.map((l) => [l.orderItemSummaryId, l.expected, l.reason]), [[shipped.daypack.id, 1, 'Defective']]);
  assert.equal(lineOf(refreshed, shipped.daypack.id).returned, 0, 'nothing is returned or refunded until it is received');
  assert.equal(refundedTotal(refreshed), refundedTotal(before), 'no refund is made when the return order is');
  assert.deepEqual(refreshed.credits.map((c) => c.id), before.credits.map((c) => c.id), 'and no store credit is issued');

  const done = doneOf(page, label);
  await done.getByText('The return order is made. Receive it here when the items come back.', { exact: true }).waitFor();
  assert.match(await done.getByRole('link', { name: 'Open it', exact: true }).getAttribute('href'), new RegExp(`/r/ReturnOrder/${made.id}$`));
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByText(made.number).first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Receive return', exact: true }).count(), 2, 'both return orders can be received');
  assertOnlyReturnWrites(session);
});

test('Return order sends the delivery-charge choice, and a changed choice needs a fresh preview', browser, async (t) => {
  const session = await open(t, 'rma-shipping');
  const { panel, fixture } = session;
  await qty(panel, shipped.daypack).fill('1');
  await reasonBox(panel).selectOption('Damaged');
  await previewWithConsent(panel);
  await shippingBox(panel).check();
  await assertPreviewDropped(fixture, panel, 'rma');
  await previewWithConsent(panel);
  await shippingBox(panel).uncheck();
  await assertPreviewDropped(fixture, panel, 'rma');
  // Back to a choice that was already previewed: that preview matches the inputs again, but its consent does not come back.
  // This is the rule, not a gap: a preview counts while it matches the inputs (`isFresh` in submit-rule.js), it is the latest one,
  // and the write gate checks the submit again (`submitRefused` covers a refused one).
  await shippingBox(panel).check();
  const box = agreement(panel);
  await box.waitFor();
  assert.equal(await box.isChecked(), false, 'consent is asked for again');
  assert.equal(await primary(panel).isDisabled(), true);
  assert.deepEqual(bodies(fixture, 'rma.preview').map((b) => b.shippingReduction), [false, true], 'no new call for a preview it already has');
  // The sample's rma() ignores shippingReduction: its preview quotes the same amount either way and the return order doesn't store the flag.
  // So this test checks the flag in the request and the consent rule; the delivery-charge amount is asserted in Return items.
  await box.check();
  await submitOnce(session, panel, 'rma', shipped.id);
  assert.equal(bodies(fixture, 'rma.submit')[0].shippingReduction, true);
  assertOnlyReturnWrites(session);
});

test('Return order ignores a preview answered after its inputs changed', browser, async (t) => {
  const { panel, fixture } = await open(t, 'rma-late-preview');
  await qty(panel, shipped.daypack).fill('1');
  await reasonBox(panel).selectOption('Damaged');
  await assertLatePreviewIgnored(fixture, panel, 'rma', () => qty(panel, shipped.bottle).fill('1'));
  assert.deepEqual(bodies(fixture, 'rma.preview').map((b) => b.lines.length), [1, 2], 'the second preview carries the changed quantity');
});

test('Return order drops its preview when the quantity, reason or note changes, and refused calls leave nothing made', browser, async (t) => {
  const session = await open(t, 'rma-stale-failure');
  const { page, panel, fixture } = session;
  await qty(panel, shipped.daypack).fill('1');
  await reasonBox(panel).selectOption('Damaged');

  await previewWithConsent(panel);
  await qty(panel, shipped.bottle).fill('1');
  await assertPreviewDropped(fixture, panel, 'rma');
  await previewWithConsent(panel);
  await reasonBox(panel).selectOption('Other');
  await assertPreviewDropped(fixture, panel, 'rma');
  await previewWithConsent(panel);
  await note(panel).fill('Customer called');
  await assertPreviewDropped(fixture, panel, 'rma');

  await rejectPreview(fixture, panel, 'rma', 'Order Management can’t preview this return order.');
  await previewWithConsent(panel);
  const refreshed = await submitRefused(session, panel, 'rma', shipped.id);
  assert.equal(refreshed.returns.length, 1, 'a refused submit made no return order');

  await previewWithConsent(panel);
  await primary(panel).click();
  await doneOf(page, label).getByText('The return order is made. Receive it here when the items come back.', { exact: true }).waitFor();
  assert.equal(bodies(fixture, 'rma.submit').length, 2, 'the refused submit, then the fresh one');
  assertOnlyReturnWrites(session);
});

test('Return order sends one submit however often Submit is clicked while it is pending', browser, async (t) => {
  const session = await open(t, 'rma-pending');
  const { page, panel } = session;
  await qty(panel, shipped.daypack).fill('1');
  await reasonBox(panel).selectOption('Damaged');
  await previewWithConsent(panel);
  const { refreshed } = await submitOnce(session, panel, 'rma', shipped.id);
  assert.equal(refreshed.returns.length, 2, 'exactly one return order was made');
  await doneOf(page, label).waitFor();
  assertOnlyReturnWrites(session);
});

test('Return order is held to the return policy window', browser, async (t) => {
  const json = await variantOrder(shipped.id, (order) => { for (const line of order.lines) line.deliveredAt = LATE_DELIVERY; });
  const session = await openReturns(t, 'rma-policy', {
    suffix: '/rma',
    setup: ({ fixture }) => fixture.respondAlways(`/api/cs/order/${shipped.id}`, { status: 200, json }),
  });
  const panel = session.page.locator('section.panel').first();
  await session.page.locator('section.panel').filter({ hasText: lateReturnText() }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).count(), 0, 'a Block policy offers no Preview');
  assert.deepEqual(session.fixture.calls.filter((c) => c.body?.op), []);
  session.assertHealthy();
});

test('Return order takes a bundle whole, with every part in the request', browser, async (t) => {
  const session = await open(t, 'rma-bundle', { order: kit });
  const { panel, fixture } = session;
  await panel.getByText('Comes back with it: 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Trail guide, 1 Camp chair.').waitFor();
  await qty(panel, kit.main).fill('1');
  await reasonBox(panel).selectOption('Damaged');
  await previewWithConsent(panel);
  const [body] = bodies(fixture, 'rma.preview');
  assert.deepEqual(body.lines.map((l) => l.id).sort(), [kit.main.id, ...kit.parts].sort());
  assert.deepEqual(Object.fromEntries(body.lines.map((l) => [l.id, l.quantity])), kit.quantities, 'every part is previewed at the units the bundle holds');
  const { refreshed } = await submitOnce(session, panel, 'rma', kit.id);
  const made = refreshed.returns.at(-1);
  assert.deepEqual(made.lines.map((l) => l.orderItemSummaryId).sort(), [kit.main.id, ...kit.parts].sort(), 'the return order holds the whole bundle');
  assert.deepEqual(Object.fromEntries(made.lines.map((l) => [l.orderItemSummaryId, l.expected])), kit.quantities, 'and expects every part at the units the bundle holds');
  assertOnlyReturnWrites(session);
});

test('Return order is not offered when nothing has shipped, and a direct link says why', browser, async (t) => {
  const session = await openReturns(t, 'rma-unshipped', { order: unshipped, suffix: '/rma' });
  const { page, fixture } = session;
  await page.getByText('Nothing has shipped that isn’t returned or on a return order already.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Return order', exact: true }).count(), 0, 'the bar does not offer it');
  assert.deepEqual(fixture.calls.filter((c) => c.body?.op), []);
  session.assertHealthy();
});

test('Return order works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await openReturns(t, 'rma-spanish', { suffix: '/rma', query: '?lang=es', theme: 'slds-dark' });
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
  await keyboardPreviewAndConsent(session, panel, 'rma');
  session.assertHealthy();
});
