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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

// Shared helpers for the Return items, Return order and Receive return browser suites. Each test builds its own sample org, and
// the fixture lets only the return operations below reach the sample backend, so nothing is written anywhere else.
const pw = await loadPlaywright();
export const browser = { skip: UI.skip(pw), timeout: 60_000 };
export const returnOps = ['return', 'rma', 'receive'].flatMap((op) => [`${op}.preview`, `${op}.submit`]);

export const account = 'DACC00000000001';
// Delivered, two lines: one daypack, and two bottles of which one is already on a return order (RO-5786), so one can still go back.
export const shipped = {
  id: 'DOS000000000012', number: '00035786', account,
  daypack: { id: 'DOI000000000014', name: 'Ridge 28L daypack', unit: 119 },
  bottle: { id: 'DOI000000000015', name: 'Insulated bottle 1L', unit: 36 },
  returnOrder: { id: 'DRO000000000030', number: 'RO-5786', line: 'DRL000000000300' },
  shipping: 7.99,
};
// A delivered order with a bundle (the Summit camp kit) and its five parts.
export const kit = {
  id: 'DOS000000002083', number: '00035765', account,
  main: { id: 'DOI000000002085', name: 'Summit camp kit' },
  parts: ['DOI000000002086', 'DOI000000002087', 'DOI000000002088', 'DOI000000002089', 'DOI000000002090'],
  // Units of each line (main and parts) the order holds, and so the quantities a whole-bundle return or receive carries.
  quantities: { DOI000000002085: 1, DOI000000002086: 1, DOI000000002087: 1, DOI000000002088: 2, DOI000000002089: 1, DOI000000002090: 1 },
};
// A delivered order with two units of one line (Sun hoodie) on a second account: the order the Receive tests seed return orders on.
export const hoodies = { id: 'DOS000000000026', number: '00035753', account: 'DACC00000000002', hoodie: { id: 'DOI000000000030', name: 'Sun hoodie', unit: 58 }, closedReturnOrder: 'DRO000000000060' };
// An order that has not shipped, and so has nothing to return.
export const unshipped = { id: 'DOS000000002092', number: '00035706', account: 'DACC00000000003' };

export const roundMoney = (n) => Math.round(n * 100) / 100;
// The sample store's sales tax (Austin, TX), as a fraction. sample-data.test.mjs checks the sample lines still carry it.
export const TAX_RATE = 0.0825;
// A return's refund as the sample backend works it out: the price (plus the delivery charge when asked) and the sales tax.
export const refundOf = (amount) => roundMoney(amount * (1 + TAX_RATE));
// The sample order's return policy allows returns this many days after delivery (sample-data.test.mjs checks the sample still says so).
export const RETURN_WINDOW_DAYS = 60;
// A delivery date past the return window, for the policy tests, and how many days before the sample clock it is.
export const LATE_DELIVERY = '2026-06-01T17:00:00.000Z';
export const DAY_MS = 86400000;
export const LATE_DAYS = Math.floor((T0 - Date.parse(LATE_DELIVERY)) / DAY_MS);
// What the page says about the daypack once it is past the window.
export const lateReturnText = () => new RegExp(`Ridge 28L daypack was delivered ${LATE_DAYS} days ago, and returns are allowed for ${RETURN_WINDOW_DAYS} days after delivery`);
// What an order read says has gone back to its payment methods, in total.
export const refundedTotal = (order) => roundMoney(order.payments.reduce((n, p) => n + p.RefundedAmount, 0));
export const dollars = (n) => `$${n.toFixed(2)}`;

export const newDemo = () => createDemo({ now: T0, latency: false });
// The order as the page reads it, changed by `edit`, for a state the sample data has no order in.
export async function variantOrder(id, edit, demo = newDemo()) {
  const json = structuredClone(await demo.route(`/api/cs/order/${id}`));
  edit(json);
  return json;
}
const act = (demo, body) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(body) });
// A return order made through the sample backend before the page opens, so a Receive test needs no other test to have made one.
export async function seedReturnOrder(demo, order, lines, { reason = 'Defective', shippingReduction = false } = {}) {
  const made = await act(demo, { op: 'rma.submit', confirm: true, orderSummaryId: order.id, reason, changeReason: reason, note: '', shippingReduction, lines });
  assert.ok(made.returnOrderId, 'the seeded return order exists');
  return made.returnOrderId;
}

export async function openReturns(t, name, { order = shipped, suffix = '', query = '', demo, setup, ...options } = {}) {
  const session = await openServiceSession(pw, name, {
    path: `/service/${query}#/c/${order.account}/o/${order.id}${suffix}`,
    operations: returnOps,
    demo,
    setup,
    ...options,
  });
  t.after(() => session.close());
  session.page.setDefaultTimeout(12_000);
  return session;
}
export const panelOf = (page, label) => page.getByRole('region', { name: label, exact: true });
// After a submit the panel is named for what it did, as `Return items: done`.
export const doneOf = (page, label) => page.getByRole('region', { name: `${label}: done`, exact: true });
export async function openPanel(t, name, label, suffix, options = {}) {
  const session = await openReturns(t, name, { suffix, ...options });
  const panel = panelOf(session.page, label);
  await panel.getByRole('button', { name: 'Preview', exact: true }).waitFor();
  return { ...session, panel };
}

export const isOp = (op) => (call) => call.body?.op === op;
export const bodies = (fixture, op) => fixture.calls.filter(isOp(op)).map((call) => call.body);
export const primary = (panel) => panel.locator('.pv-foot button.primary');
export const agreement = (panel) => panel.locator('.pv-agree').getByRole('checkbox');
export const field = (panel, key) => panel.locator(`[data-key="${key}"]`);
export const combo = (panel, label) => panel.getByRole('combobox', { name: label, exact: true });
export const orderRead = (page, id) => page.waitForResponse((r) => new URL(r.url()).pathname === `/api/cs/order/${id}` && r.ok());

// Preview, then tick the consent box: what a person does before Submit. Returns the box.
export async function previewWithConsent(panel) {
  await primary(panel).click();
  const box = agreement(panel);
  await box.waitFor();
  assert.equal(await box.isChecked(), false, 'a preview asks for new consent');
  assert.equal(await primary(panel).isDisabled(), true, 'a preview alone cannot submit');
  await box.check();
  assert.equal(await primary(panel).isEnabled(), true);
  return box;
}
// The end of a keyboard run in Spanish: the Preview button reads in Spanish, Enter on it previews, Space on the consent box ticks it,
// and neither sends a submit. The test fills the inputs itself, by keyboard.
export async function keyboardPreviewAndConsent({ page, fixture }, panel, op) {
  const preview = primary(panel);
  assert.equal((await preview.textContent()).trim(), 'Vista previa', '?lang=es shows the Spanish pack');
  await preview.focus();
  await page.keyboard.press('Enter');
  const consent = agreement(panel);
  await consent.waitFor();
  await consent.focus();
  await page.keyboard.press('Space');
  assert.equal(await consent.isChecked(), true);
  assert.equal(bodies(fixture, `${op}.preview`).length, 1);
  assert.deepEqual(bodies(fixture, `${op}.submit`), [], 'consent alone sends nothing');
}
// A change after Preview drops the preview and its consent, and sends nothing.
export async function assertPreviewDropped(fixture, panel, op) {
  await agreement(panel).waitFor({ state: 'detached' });
  assert.equal(await primary(panel).innerText(), 'Preview', 'the stale preview goes back to Preview');
  assert.deepEqual(bodies(fixture, `${op}.submit`), []);
}
// A preview answered after the inputs changed is ignored: `edit` changes an input while the first Preview is still in flight,
// and when its answer arrives it brings back no quote and no consent. Previewing the current inputs does.
// The guard is shared (`runPreview` and `isFresh`, which cancel-workflows.test.mjs also covers); this runs it through each panel.
// Preview stays disabled while its answer is pending (`busy`), whatever the edit: so the button enabled again means the late
// answer was handled, and the checks after it are not a race. The disabled check below keeps that true.
export async function assertLatePreviewIgnored(fixture, panel, op, edit) {
  const pending = fixture.holdNext(isOp(`${op}.preview`));
  await primary(panel).click();
  await pending.started;
  await edit();
  assert.equal(await primary(panel).isDisabled(), true, 'Preview waits for its answer');
  pending.release();
  await panel.locator('.pv-foot button.primary:not([disabled])').waitFor();
  assert.equal(await primary(panel).innerText(), 'Preview', 'the late answer is not kept');
  assert.equal(await agreement(panel).count(), 0, 'and offers no consent');
  assert.deepEqual(bodies(fixture, `${op}.submit`), []);
  await previewWithConsent(panel);
  assert.equal(bodies(fixture, `${op}.preview`).length, 2, 'the current inputs are previewed on their own');
}
// The gate answers Preview with a refusal: the panel says so and offers no consent.
export async function rejectPreview(fixture, panel, op, message) {
  fixture.respondNext(isOp(`${op}.preview`), { status: 422, json: { error: message } });
  await primary(panel).click();
  await panel.getByRole('alert').filter({ hasText: message }).waitFor();
  assert.equal(await agreement(panel).count(), 0);
  assert.deepEqual(bodies(fixture, `${op}.submit`), []);
}
// The gate refuses the submit (the order changed): the panel says so, reads the order again, and wants a new preview and consent.
export async function submitRefused({ page, fixture }, panel, op, orderId, message = 'The order changed. Preview it again.') {
  fixture.respondNext(isOp(`${op}.submit`), { status: 422, json: { error: message } });
  // The order read is awaited from the start, so a missing refresh fails here once, not as an unhandled rejection.
  const [reload] = await Promise.all([orderRead(page, orderId), primary(panel).click(), panel.getByRole('alert').filter({ hasText: message }).waitFor()]);
  const refreshed = await reload.json();
  assert.equal(await primary(panel).innerText(), 'Preview', 'a refused submit goes back to Preview');
  assert.equal(await agreement(panel).count(), 0, 'and needs new consent');
  return refreshed;
}
// Three quick clicks on Submit reach the gate once, and Submit is disabled while it is pending.
export async function submitOnce({ page, fixture }, panel, op, orderId) {
  const pending = fixture.holdNext(isOp(`${op}.submit`));
  const submit = primary(panel);
  await submit.evaluate((el) => { el.click(); el.click(); el.click(); });
  const sent = await pending.started;
  assert.equal(await submit.isDisabled(), true, 'Submit is disabled while the request is pending');
  const reload = orderRead(page, orderId);
  pending.release();
  const refreshed = await (await reload).json();
  assert.equal(bodies(fixture, `${op}.submit`).length, 1, 'one submit reached the gate');
  return { sent: sent.body, refreshed };
}

// The preview's estimate line under a panel's form.
export const hint = (panel) => panel.locator('.pv-est');
export const lineOf = (order, id) => order.lines.find((line) => line.id === id);
// Every write the page made went through a return operation: nothing else reached the sample backend.
export function assertOnlyReturnWrites(session) {
  session.assertHealthy();
  for (const call of session.fixture.calls.filter((c) => c.method !== 'GET')) {
    assert.equal(call.path, '/api/cs/action', `unexpected write ${call.method} ${call.path}`);
    assert.ok(returnOps.includes(call.body?.op), `unexpected operation ${call.body?.op}`);
  }
}
