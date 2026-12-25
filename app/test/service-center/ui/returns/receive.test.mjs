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
import { assertLatePreviewIgnored, assertOnlyReturnWrites, assertPreviewDropped, bodies, browser, combo, dollars, doneOf, field, hoodies, kit, newDemo, openPanel, openReturns, previewWithConsent, primary, refundedTotal, refundOf, rejectPreview, roundMoney, seedReturnOrder, submitOnce, submitRefused, keyboardPreviewAndConsent, hint } from './fixture.mjs';

// Receive return: record what came back on a return order, refund what is accepted, and take what is rejected off the return order.
// Every test makes its return order through the sample backend before the page opens, so none depends on another having made one.
// What a rejection does here is recorded on the return line (`rejected`, `rejectReason`) and left out of `returned` and the refund.
// The sample backend has no separate "cancelled" record or response field for a rejected unit: Order Management's flow takes it
// off the return order line in a real org, which only an in-org test can see. So the tests check the line, the refund and credits
// (before and after, through `refundedTotal`) and that the order line itself is not cancelled.
const label = 'Receive return';
const hoodie = hoodies.hoodie;
const unit = hoodie.unit;

async function seeded(t, name, { order = hoodies, lines = [{ id: hoodie.id, quantity: 2 }], ...options } = {}) {
  const demo = newDemo();
  const returnOrderId = await seedReturnOrder(demo, order, lines);
  const ro = (await demo.route(`/api/cs/order/${order.id}`)).returns.find((r) => r.id === returnOrderId);
  const session = await openPanel(t, name, label, `/receive/${returnOrderId}`, { order, demo, ...options });
  return { ...session, demo, ro, returnOrderId, line: ro.lines[0] };
}
const came = (panel, line) => field(panel, `rv:${line.id}`);
const rejected = (panel, line) => field(panel, `rj:${line.id}`);
const why = (panel) => combo(panel, `Why ${hoodie.name} was rejected`);
const request = ({ returnOrderId, line }, got, rej = 0, rejectReason) => ({
  op: 'receive.preview', returnOrderId, orderSummaryId: hoodies.id, reason: 'Defective', deliveryCharges: [],
  lines: [{ id: line.id, orderItemSummaryId: hoodie.id, received: got, rejected: rej, ...(rej > 0 && { rejectReason }) }],
});

test('Receive return accepts everything that came back, refunds it, and refreshes the return order', browser, async (t) => {
  const s = await seeded(t, 'receive-all');
  const { page, panel, fixture } = s;
  await panel.getByRole('row').filter({ hasText: hoodie.name }).getByText('Defective').waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'nothing entered yet');
  await panel.getByRole('button', { name: 'Everything came back', exact: true }).click();
  assert.equal(await came(panel, s.line).inputValue(), '2');
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'receive.preview'), [request(s, 2)]);
  await panel.getByText('Preview from Order Management').waitFor();
  await panel.getByText(dollars(refundOf(2 * unit))).first().waitFor();

  const { sent, refreshed } = await submitOnce(s, panel, 'receive', hoodies.id);
  assert.deepEqual(sent, { ...request(s, 2), op: 'receive.submit', confirm: true });
  const ro = refreshed.returns.find((r) => r.id === s.returnOrderId);
  assert.equal(ro.status, 'Closed');
  assert.equal(ro.receivable, false);
  assert.deepEqual([ro.lines[0].received, ro.lines[0].rejected, ro.lines[0].returned, ro.lines[0].done], [2, 0, 2, true]);
  const done = doneOf(page, label);
  await done.getByText('The return order is received.', { exact: true }).waitFor();
  await done.getByText('Change order', { exact: true }).waitFor();
  await done.getByText('Credit memo', { exact: true }).waitFor();
  await done.getByText('Refund', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  // Count only once the order page is drawn again: a count of 0 on an empty page proves nothing.
  await page.getByText(s.ro.number).first().waitFor();
  assert.equal(await page.getByRole('button', { name: label, exact: true }).count(), 0, 'a received return order offers no Receive');
  assertOnlyReturnWrites(s);
});

test('Receive return refunds only what is accepted and sends the reason for what is rejected', browser, async (t) => {
  const s = await seeded(t, 'receive-partial');
  const { panel, fixture, demo } = s;
  const before = refundedTotal(await demo.route(`/api/cs/order/${hoodies.id}`));
  await came(panel, s.line).fill('2');
  await rejected(panel, s.line).fill('1');
  assert.deepEqual(await why(panel).locator('option').allInnerTexts(), ['Choose a reason…', 'Damaged Item', 'Missing Item or Part', 'Wrong Item', 'Expired Warranty']);
  await hint(panel).getByText(`Choose why ${hoodie.name} was rejected.`).waitFor();
  assert.equal(await primary(panel).isDisabled(), true, 'a rejection needs a reason');
  await why(panel).selectOption('Damaged Item');
  await previewWithConsent(panel);
  assert.deepEqual(bodies(fixture, 'receive.preview'), [request(s, 2, 1, 'Damaged Item')]);
  await panel.getByText(dollars(refundOf(unit))).first().waitFor();

  const { sent, refreshed } = await submitOnce(s, panel, 'receive', hoodies.id);
  assert.deepEqual(sent, { ...request(s, 2, 1, 'Damaged Item'), op: 'receive.submit', confirm: true });
  const [line] = refreshed.returns.find((r) => r.id === s.returnOrderId).lines;
  assert.deepEqual([line.received, line.rejected, line.returned, line.rejectReason], [2, 1, 1, 'Damaged Item']);
  assert.equal(refreshed.lines.find((l) => l.id === hoodie.id).returned, 1, 'only the accepted unit came back on the order');
  assert.equal(refreshed.lines.find((l) => l.id === hoodie.id).canceled, 0, 'a rejected unit is not cancelled on the order line');
  assert.equal(roundMoney(refundedTotal(refreshed) - before), refundOf(unit), 'the submit refunded one unit, the accepted one, not two');
  assert.equal(roundMoney(refundedTotal(await demo.route(`/api/cs/order/${hoodies.id}`)) - before), refundOf(unit), 'and the sample backend holds the same refund');
  assertOnlyReturnWrites(s);
});

test('Receive return refuses totals that do not add up and sends nothing', browser, async (t) => {
  const s = await seeded(t, 'receive-invalid');
  const { panel, fixture, assertHealthy } = s;
  const refused = async (text) => {
    await hint(panel).getByText(text, { exact: true }).waitFor();
    assert.equal(await primary(panel).isDisabled(), true, text);
  };
  await refused('Enter how many of each came back.');
  await came(panel, s.line).fill('3');
  await refused(`At most 2 of ${hoodie.name} were expected.`);
  await came(panel, s.line).fill('1');
  await rejected(panel, s.line).fill('2');
  await refused(`More of ${hoodie.name} rejected than came back.`);
  await rejected(panel, s.line).fill('1');
  await refused(`Choose why ${hoodie.name} was rejected.`);
  await why(panel).selectOption('Wrong Item');
  assert.equal(await primary(panel).isEnabled(), true, 'the same totals with a reason are accepted');
  await came(panel, s.line).fill('0');
  await refused('Enter how many of each came back.');
  assert.deepEqual(bodies(fixture, 'receive.preview'), []);
  assertHealthy();
});

test('Receive return with everything rejected refunds nothing and still closes it out', browser, async (t) => {
  const s = await seeded(t, 'receive-all-rejected');
  const { page, panel, fixture, demo } = s;
  const before = await demo.route(`/api/cs/order/${hoodies.id}`);
  await came(panel, s.line).fill('2');
  await rejected(panel, s.line).fill('2');
  await why(panel).selectOption('Missing Item or Part');
  await previewWithConsent(panel);
  await panel.getByText('None: everything that came back is rejected.', { exact: true }).waitFor();
  assert.equal(await panel.getByText('Preview from Order Management').count(), 0, 'there is no refund to preview');
  assert.deepEqual(bodies(fixture, 'receive.preview'), [request(s, 2, 2, 'Missing Item or Part')]);

  const { refreshed } = await submitOnce(s, panel, 'receive', hoodies.id);
  const ro = refreshed.returns.find((r) => r.id === s.returnOrderId);
  assert.deepEqual([ro.lines[0].returned, ro.lines[0].rejected, ro.status], [0, 2, 'Closed']);
  assert.equal(refreshed.lines.find((l) => l.id === hoodie.id).returned, 0, 'nothing came back onto the order');
  assert.equal(refreshed.lines.find((l) => l.id === hoodie.id).canceled, 0, 'a rejected unit is not cancelled on the order line');
  assert.equal(refundedTotal(refreshed), refundedTotal(before), 'nothing went back to the payment methods');
  assert.deepEqual(refreshed.credits.map((c) => c.id), before.credits.map((c) => c.id), 'and no store credit was issued');
  const done = doneOf(page, label);
  await done.getByText('The return order is received.', { exact: true }).waitFor();
  await done.getByText('None: nothing was accepted', { exact: true }).waitFor();
  assertOnlyReturnWrites(s);
});

test('Receive return ignores a preview answered after its inputs changed', browser, async (t) => {
  const s = await seeded(t, 'receive-late-preview');
  const { panel, fixture } = s;
  await came(panel, s.line).fill('2');
  await assertLatePreviewIgnored(fixture, panel, 'receive', () => came(panel, s.line).fill('1'));
  assert.deepEqual(bodies(fixture, 'receive.preview').map((b) => b.lines[0].received), [2, 1], 'the second preview carries the changed quantity');
});
test('Receive return drops its preview when a quantity or reason changes, and refused calls change nothing', browser, async (t) => {
  const s = await seeded(t, 'receive-stale-failure');
  const { page, panel, fixture } = s;
  await came(panel, s.line).fill('2');
  await previewWithConsent(panel);
  await rejected(panel, s.line).fill('1');
  await assertPreviewDropped(fixture, panel, 'receive');
  await why(panel).selectOption('Wrong Item');
  await previewWithConsent(panel);
  await why(panel).selectOption('Expired Warranty');
  await assertPreviewDropped(fixture, panel, 'receive');

  await rejectPreview(fixture, panel, 'receive', 'Order Management can’t preview this receive.');
  await previewWithConsent(panel);
  const refreshed = await submitRefused(s, panel, 'receive', hoodies.id);
  const ro = refreshed.returns.find((r) => r.id === s.returnOrderId);
  assert.equal(ro.receivable, true, 'a refused submit received nothing');
  assert.equal(ro.lines[0].done, false);

  await previewWithConsent(panel);
  await primary(panel).click();
  await doneOf(page, label).getByText('The return order is received.', { exact: true }).waitFor();
  assert.equal(bodies(fixture, 'receive.submit').length, 2, 'the refused submit, then the fresh one');
  assertOnlyReturnWrites(s);
});

test('Receive return sends one submit however often Submit is clicked while it is pending', browser, async (t) => {
  const s = await seeded(t, 'receive-pending');
  const { page, panel } = s;
  await came(panel, s.line).fill('1');
  await previewWithConsent(panel);
  const { refreshed } = await submitOnce(s, panel, 'receive', hoodies.id);
  assert.equal(refreshed.returns.find((r) => r.id === s.returnOrderId).lines[0].received, 1);
  await doneOf(page, label).waitFor();
  assertOnlyReturnWrites(s);
});

test('Receive return takes a bundle back whole, with every part in the request', browser, async (t) => {
  const quantities = Object.entries(kit.quantities);
  const s = await seeded(t, 'receive-bundle', { order: kit, lines: quantities.map(([id, quantity]) => ({ id, quantity })) });
  const { page, panel, fixture } = s;
  await panel.getByText(kit.main.name).first().waitFor();
  await panel.getByText('Comes back with it: 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Trail guide, 1 Camp chair.').waitFor();
  await panel.getByRole('button', { name: 'Everything came back', exact: true }).click();
  await previewWithConsent(panel);
  const [body] = bodies(fixture, 'receive.preview');
  assert.deepEqual(body.lines.map((l) => [l.orderItemSummaryId, l.received, l.rejected]).sort(), quantities.map(([id, n]) => [id, n, 0]).sort());
  const { refreshed } = await submitOnce(s, panel, 'receive', kit.id);
  assert.equal(refreshed.returns.find((r) => r.id === s.returnOrderId).status, 'Closed');
  for (const [id, n] of quantities) assert.equal(refreshed.lines.find((l) => l.id === id).returned, n, `${id} came back with the bundle`);
  await doneOf(page, label).getByText('The return order is received.', { exact: true }).waitFor();
  assertOnlyReturnWrites(s);
});

test('Receive return is not offered on a return order that is already received, and a direct link says why', browser, async (t) => {
  const session = await openReturns(t, 'receive-already', { order: hoodies, suffix: `/receive/${hoodies.closedReturnOrder}` });
  const { page, fixture } = session;
  await page.getByText('Everything on this return order has been received.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Receive return', exact: true }).count(), 0, 'the Shipping card does not offer it');
  assert.deepEqual(fixture.calls.filter((c) => c.body?.op), []);
  session.assertHealthy();
});

test('Receive return works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const demo = newDemo();
  const returnOrderId = await seedReturnOrder(demo, hoodies, [{ id: hoodie.id, quantity: 2 }]);
  const session = await openReturns(t, 'receive-spanish', { order: hoodies, demo, suffix: `/receive/${returnOrderId}`, query: '?lang=es', theme: 'slds-dark' });
  const { page } = session;
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const panel = page.locator('section.panel').first();
  const input = panel.locator('input[data-key^="rv:"]');
  await input.waitFor();
  await input.focus();
  await page.keyboard.type('2');
  await keyboardPreviewAndConsent(session, panel, 'receive');
  session.assertHealthy();
});
