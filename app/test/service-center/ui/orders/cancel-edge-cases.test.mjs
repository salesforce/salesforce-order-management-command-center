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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { openCancelSession, chooseCancel, previewCancel, approveCancel, quantity, reason, cancelCalls, cancelMatch, assertCancelOnly, ORDER, ACCOUNT } from '../../../support/service-center/cancel.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const FIRST = 'DOI000000000009', SECOND = 'DOI000000000010';
const orderPath = `/api/cs/order/${ORDER}`;
const orderResponse = (page) => page.waitForResponse((r) => r.url().endsWith(orderPath));
const done = (page) => page.getByRole('button', { name: 'Done', exact: true }).waitFor();
const alert = (page) => page.locator('.panel .pv .err');

// Model a second actor on the server. Its write changes sample state, not the browser's recorded requests.
test('Cancel edge browser: another actor cancels the previewed line before Submit', options, async () => {
  const base = createDemo({ now: T0, latency: false }); let changed = false;
  const demo = { route: async (path, opts) => {
    const body = opts?.body && JSON.parse(opts.body);
    if (body?.op === 'cancel.submit' && !changed) {
      changed = true;
      await base.route(path, { method: 'POST', body: JSON.stringify({ op: 'cancel.submit', orderSummaryId: ORDER, reason: 'Other', shippingReduction: false, lines: [{ id: FIRST, quantity: 1 }], confirm: true }) });
      throw Object.assign(new Error('These items were cancelled by another agent. Refresh and review remaining quantities.'), { status: 409 });
    }
    return base.route(path, opts);
  } };
  const s = await openCancelSession(pw, 'cancel-external-quantity-change', { demo });
  try {
    await chooseCancel(s); await previewCancel(s);
    const refresh = orderResponse(s.page); await approveCancel(s); const after = await (await refresh).json();
    await alert(s.page).filter({ hasText: 'another agent' }).waitFor();
    assert.equal(after.lines[0].cancelable, 0); assert.equal(await quantity(s.page, FIRST).count(), 0);
    assert.equal(await s.page.locator('.pv-agree input').count(), 0); assert.equal(cancelCalls(s, 'submit').length, 1);
    assert.equal(await s.page.locator('.panel .pv-foot button.primary').isDisabled(), true, 'the stale selection must be reviewed');
    await s.page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await chooseCancel(s, { id: SECOND }); await previewCancel(s);
    assert.deepEqual(cancelCalls(s, 'preview').at(-1).body.lines, [{ id: SECOND, quantity: 1 }]);
    assert.equal(cancelCalls(s, 'submit').length, 1, 'only remaining items can be approved again');
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel edge browser: a policy changed to Block after Preview prevents another submission', options, async () => {
  const base = createDemo({ now: T0, latency: false }); let blocked = false;
  const demo = { route: async (path, opts) => {
    const body = opts?.body && JSON.parse(opts.body);
    if (body?.op === 'cancel.submit') { blocked = true; throw Object.assign(new Error('Cancellation policy has changed'), { status: 409 }); }
    const data = await base.route(path, opts);
    if (path === orderPath && blocked) data.policy.cancel.enforce = 'block';
    return data;
  } };
  const s = await openCancelSession(pw, 'cancel-external-policy-change', { demo });
  try {
    await chooseCancel(s); await previewCancel(s);
    const refresh = orderResponse(s.page); await approveCancel(s); await (await refresh).finished();
    await reason(s.page).waitFor({ state: 'detached' });
    await s.page.locator('.pn-banner.warn').filter({ hasText: /24/ }).waitFor();
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(await s.page.getByRole('toolbar', { name: 'Order actions' }).getByRole('button', { name: 'Cancel items', exact: true }).count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 1); assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel edge browser: delivery refund submits shipping and tax and leaves zero order balance', options, async () => {
  const s = await openCancelSession(pw, 'cancel-delivery-refund-complete');
  try {
    await chooseCancel(s); await quantity(s.page, SECOND).fill('1');
    await s.page.getByRole('checkbox', { name: 'Refund the delivery charge too' }).check();
    await previewCancel(s);
    const submitted = s.page.waitForResponse((r) => r.request().postDataJSON()?.op === 'cancel.submit');
    const refresh = orderResponse(s.page); await approveCancel(s);
    const result = await (await submitted).json(), after = await (await refresh).json(); await done(s.page);
    assert.deepEqual([result.balances.amount, result.balances.tax, result.balances.grandTotal], [195.99, 16.17, 212.16]);
    assert.equal(cancelCalls(s, 'submit')[0].body.shippingReduction, true);
    assert.equal(after.order.GrandTotalAmount, 0); assert.equal(after.order.Status, 'Canceled');
    assert.equal(after.order.TotalAdjustedDeliveryAmount, 0);
    await s.page.locator('.ov-paid tr.total').getByText('$0.00', { exact: true }).waitFor();
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel edge browser: Make another starts with remaining quantities and fresh approval', options, async () => {
  const s = await openCancelSession(pw, 'cancel-make-another');
  try {
    await chooseCancel(s); await previewCancel(s); await approveCancel(s); await done(s.page);
    await s.page.getByRole('button', { name: 'Make another change', exact: true }).click();
    await reason(s.page).waitFor(); assert.equal(await quantity(s.page, FIRST).count(), 0);
    assert.equal(await quantity(s.page, SECOND).inputValue(), '');
    assert.equal(await s.page.locator('.panel .pv-foot button.primary').isDisabled(), true);
    assert.equal(cancelCalls(s, 'submit').length, 1);
    await chooseCancel(s, { id: SECOND }); await previewCancel(s); await approveCancel(s); await done(s.page);
    assert.deepEqual(cancelCalls(s, 'submit').map((c) => c.body.lines), [[{ id: FIRST, quantity: 1 }], [{ id: SECOND, quantity: 1 }]]);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const outcome of ['success', 'uncertain']) test(`Cancel edge browser: failed order reload after ${outcome} blocks unsafe retry and allows explicit recovery`, options, async () => {
  const s = await openCancelSession(pw, `cancel-reload-fails-${outcome}`);
  try {
    await chooseCancel(s); await previewCancel(s);
    if (outcome === 'uncertain') s.fixture.respondNext(cancelMatch('submit'), { status: 504, json: { error: 'Gateway timeout' } });
    s.fixture.respondNext(orderPath, { status: 503, json: { error: 'Order refresh unavailable. Reopen the order to check its current state.' } });
    await approveCancel(s);
    await s.page.locator('#work .err').getByText('Order refresh unavailable. Reopen the order to check its current state.', { exact: true }).waitFor();
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(await s.page.locator('.panel .pv-foot button.primary').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 1);
    await s.page.getByRole('button', { name: /Back to/ }).first().click();
    await s.page.locator('.tk-who').waitFor();
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/cancel`);
    await reason(s.page).waitFor();
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(await quantity(s.page, FIRST).count(), outcome === 'success' ? 0 : 1);
    assert.equal(cancelCalls(s, 'submit').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});


test('Cancel edge browser: a late preview after navigation cannot approve the destination order', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-preview-after-navigation', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('preview')); } });
  try {
    await chooseCancel(s); await s.page.locator('.panel .pv-foot button.primary').click(); await held.started;
    await s.page.evaluate(() => { location.hash = '#/c/DACC00000000001/o/DOS000000000012'; });
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    const response = s.page.waitForResponse((r) => r.request().postDataJSON()?.op === 'cancel.preview');
    held.release(); await (await response).finished();
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    assert.equal(await s.page.locator('.pv-agree input').count(), 0);
    assert.equal(cancelCalls(s, 'submit').length, 0); assertCancelOnly(s);
  } finally { await s.close(); }
});

const oldReads = (s) => s.fixture.calls.filter((call) => call.path === orderPath).length;
const submitResponse = (page) => page.waitForResponse((response) => response.request().postDataJSON()?.op === 'cancel.submit');
const historyReads = (s) => s.fixture.calls.filter((call) => call.path === `/api/order/${ORDER}/history`).length;
const actionCalls = (s, op) => s.fixture.calls.filter((call) => call.body?.op === op);
const destinations = [
  ['another order', '#/c/DACC00000000001/o/DOS000000000012', async (page) => page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor()],
  ['the same customer overview', '#/c/DACC00000000001', async (page) => page.locator('#work .tk-top').waitFor()],
  ['another customer overview', '#/c/DACC00000000002', async (page) => { await page.locator('#idbar').getByRole('heading', { name: 'Jordan Diaz', exact: true }).waitFor(); await page.locator('#work .tk-top').waitFor(); }],
];

for (const [destination, hash, ready] of destinations) test(`Cancel edge browser: late success preserves ${destination}`, options, async () => {
  let held;
  const s = await openCancelSession(pw, `cancel-late-success-${destination.replaceAll(' ', '-')}`, { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const response = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    await s.page.evaluate((value) => { location.hash = value; }, hash); await ready(s.page);
    assert.equal(oldReads(s), 1, 'the destination did not need to read the cancelled order');
    held.release(); await (await response).finished(); await s.page.waitForTimeout(100);
    await ready(s.page);
    assert.equal(new URL(s.page.url()).hash, hash);
    assert.equal(oldReads(s), 1, 'the completed action must not reload its stale order');
    assert.equal(cancelCalls(s, 'submit').length, 1, 'completion never resubmits the cancellation');
    assertCancelOnly(s);
  } finally { await s.close(); }
});

for (const [outcome, response] of [
  ['refusal', { status: 409, json: { error: 'Cancellation refused by fixture' } }],
  ['uncertain outcome', { status: 504, json: { error: 'Gateway timeout' } }],
]) test(`Cancel edge browser: late ${outcome} preserves the later order`, options, async () => {
  let held;
  const s = await openCancelSession(pw, `cancel-late-${outcome.replaceAll(' ', '-')}`, { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const submitted = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    const destination = '#/c/DACC00000000001/o/DOS000000000012';
    await s.page.evaluate((hash) => { location.hash = hash; }, destination);
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    held.release(response); await (await submitted).finished(); await s.page.waitForTimeout(100);
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    assert.equal(new URL(s.page.url()).hash, destination);
    assert.equal(oldReads(s), 1, 'a late error must not reload its stale order');
    assert.equal(cancelCalls(s, 'submit').length, 1, 'the failure never resubmits');
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel edge browser: a late completion leaves a later Swap price cart open', options, async () => {
  const pricingOps = ['reprice.start', 'cart.update', 'cart.build', 'cart.price', 'cart.discard', 'checkout.start', 'checkout.update', 'checkout.get'];
  const swapOrder = 'DOS000000000036', swapAccount = 'DACC00000000003';
  const swap = await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${swapOrder}`);
  let held;
  const s = await openCancelSession(pw, 'cancel-late-success-keeps-swap-cart', {
    operations: ['cancel.preview', 'cancel.submit', ...pricingOps],
    setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); },
  });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const submitted = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${swapAccount}/o/${swapOrder}/swap`);
    const panel = s.page.getByRole('region', { name: 'Swap an item', exact: true }); await panel.waitFor();
    await panel.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
    await panel.locator('[data-key="line"]').selectOption(swap.lines.find((line) => line.name === 'Merino tee').id);
    await panel.locator('[data-key="sq"]').fill('1'); await panel.locator('[data-key="pq"]').fill('socks');
    await panel.locator('.presult').filter({ hasText: /Trek socks/i }).first().click();
    await panel.getByRole('button', { name: 'The store’s price', exact: true }).click();
    await panel.getByRole('button', { name: 'Price it in the store', exact: true }).click();
    await panel.getByRole('button', { name: 'Price it again', exact: true }).waitFor();
    const cartId = actionCalls(s, 'cart.update').at(-1)?.body.cartId;
    assert.ok(cartId, 'the later Swap owns a priced store cart');
    held.release(); await (await submitted).finished(); await s.page.waitForTimeout(100);
    assert.equal(actionCalls(s, 'cart.discard').some((call) => call.body.cartId === cartId), false, 'the late Cancel completion must not discard the later Swap cart');
    await panel.getByRole('button', { name: 'Price it again', exact: true }).waitFor();
  } finally { await s.close(); }
});

test('Cancel edge browser: a late completion invalidates the submitted order Activity cache only', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-late-success-invalidates-source-activity', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/activity`);
    await s.page.locator('.hx').waitFor(); assert.equal(historyReads(s), 1, 'the source Activity cache is preloaded');
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/cancel`); await reason(s.page).waitFor();
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const submitted = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    await s.page.evaluate(() => { location.hash = '#/c/DACC00000000001/o/DOS000000000012'; });
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    held.release(); await (await submitted).finished();
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/activity`);
    await s.page.locator('.hx').waitFor(); assert.equal(historyReads(s), 2, 'returning to the submitted order reloads its invalidated Activity cache');
  } finally { await s.close(); }
});

test('Cancel edge browser: a late completion retires an in-flight submitted-order Activity read', options, async () => {
  let heldHistory, heldSubmit;
  const s = await openCancelSession(pw, 'cancel-late-success-retires-source-activity-read', { setup: ({ fixture }) => {
    heldHistory = fixture.holdNext(`/api/order/${ORDER}/history`);
    heldSubmit = fixture.holdNext(cancelMatch('submit'));
  } });
  try {
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/activity`);
    await heldHistory.started;
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/cancel`); await reason(s.page).waitFor();
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const submitted = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await heldSubmit.started;
    await s.page.evaluate(() => { location.hash = '#/c/DACC00000000001/o/DOS000000000012'; });
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    heldSubmit.release(); await (await submitted).finished();
    heldHistory.release(); await s.page.waitForTimeout(100);
    s.assertHealthy();
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}/activity`);
    await s.page.locator('.hx').waitFor();
    assert.equal(historyReads(s), 2, 'returning to the submitted order starts a fresh Activity read');
  } finally { await s.close(); }
});

test('Cancel edge browser: late success refreshes the original order without reopening its closed panel', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-late-success-panel-closed', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const response = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}`);
    await s.page.getByRole('heading', { name: 'Order 00035793', exact: true }).waitFor();
    assert.equal(await s.page.locator('.panel').count(), 0, 'the action panel is closed before its response returns');
    held.release(); await (await response).finished();
    await s.page.locator('.ov-paid tr.total').getByText('$61.69', { exact: true }).waitFor();
    assert.equal(new URL(s.page.url()).hash, `#/c/${ACCOUNT}/o/${ORDER}`);
    assert.equal(await s.page.locator('.panel').count(), 0, 'completion does not reopen a closed panel');
    assert.equal(oldReads(s), 2, 'the original order reads its actual cancelled state once');
    assert.equal(cancelCalls(s, 'submit').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});

test('Cancel edge browser: late success refreshes an original order reopened with new data', options, async () => {
  let held;
  const s = await openCancelSession(pw, 'cancel-late-success-order-reopened', { setup: ({ fixture }) => { held = fixture.holdNext(cancelMatch('submit')); } });
  try {
    await chooseCancel(s); await previewCancel(s); await s.page.locator('.pv-agree input').check();
    const response = submitResponse(s.page); await s.page.locator('.pv-foot button.primary').click(); await held.started;
    await s.page.evaluate(() => { location.hash = '#/c/DACC00000000001/o/DOS000000000012'; });
    await s.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${ACCOUNT}/o/${ORDER}`);
    await s.page.getByRole('heading', { name: 'Order 00035793', exact: true }).waitFor();
    assert.equal(await s.page.locator('.panel').count(), 0);
    assert.equal(oldReads(s), 2, 'returning to the source reads a new order object');
    held.release(); await (await response).finished();
    await s.page.locator('.ov-paid tr.total').getByText('$61.69', { exact: true }).waitFor();
    assert.equal(new URL(s.page.url()).hash, `#/c/${ACCOUNT}/o/${ORDER}`);
    assert.equal(oldReads(s), 3, 'completion refreshes the reopened source order exactly once');
    assert.equal(cancelCalls(s, 'submit').length, 1);
    assertCancelOnly(s);
  } finally { await s.close(); }
});
