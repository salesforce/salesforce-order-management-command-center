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
import { T0, loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, BUNDLE_MAIN, BUNDLE_ORDER, DAYPACK, ORDER, SOCKS, assertOnly, button, calls, chooseExchange, exchangeOps, field, op, openExchange, price, preview, pricingOps } from './exchange-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60_000 };
const submit = (session) => button(session.panel, 'Exchange');
const orderResponse = (session) => session.page.waitForResponse((response) => new URL(response.url()).pathname === session.orderPath && response.ok());
const discardResponse = (session, cartId = null) => session.page.waitForResponse((response) => {
  if (new URL(response.url()).pathname !== '/api/cs/action' || response.request().method() !== 'POST') return false;
  const body = response.request().postDataJSON();
  return body.op === 'cart.discard' && (cartId === null || body.cartId === cartId);
});
async function assertDiscarded(session, cartId) {
  const status = await session.page.evaluate(async (id) => (await fetch(`/api/cs/cart/${id}`)).status, cartId);
  assert.equal(status, 404, `temporary cart ${cartId} is deleted`);
}
const expectedPreview = (cartId, more = {}) => ({
  op: 'exchange.preview', orderSummaryId: ORDER, storeId: 'D0ZE00000000001', accountId: ACCOUNT,
  cartId, replacements: JSON.stringify([[SOCKS, 1]]), reason: 'Other', changeReason: 'Other', note: '',
  shippingReduction: false, lines: [{ id: DAYPACK, quantity: 1 }], cartTotal: 19.2,
  pay: { use: { paymentSummaryId: 'DOP000000000003' } }, ...more,
});

test('Service Exchange prices a replacement, refreshes consent, and submits its exact preview once', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-pricing-submit');
  await chooseExchange(session); await price(session);
  const built = calls(session, 'cart.build')[0], priced = calls(session, 'cart.price')[0];
  assert.deepEqual(built, {
    op: 'cart.build', storeId: 'D0ZE00000000001', accountId: ACCOUNT, exchangeOrderSummaryId: ORDER, currencyIsoCode: 'USD', guest: true,
    lines: [{ productId: SOCKS, quantity: 1 }],
  });
  assert.ok(priced.cartId, 'pricing uses the temporary cart the store built');
  assert.match(await session.panel.innerText(), /\$4\.80/, 'the store promotion is shown with the replacement');
  assert.equal(await field(session.panel, `xt:${SOCKS}`).inputValue(), '0.00', 'the store gave the replacement no tax');

  const firstAgreement = await preview(session);
  const first = calls(session, 'exchange.preview')[0];
  assert.deepEqual(first, expectedPreview(priced.cartId));
  await firstAgreement.check();
  await field(session.panel, 'note').fill('Customer confirmed the replacement');
  await firstAgreement.waitFor({ state: 'detached' });
  assert.equal(calls(session, 'exchange.submit').length, 0, 'changed inputs cannot reuse customer consent');

  await button(session.panel, 'Preview').click();
  const agreement = session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true });
  await agreement.waitFor();
  const fresh = calls(session, 'exchange.preview').at(-1);
  assert.deepEqual(fresh, expectedPreview(priced.cartId, { note: 'Customer confirmed the replacement' }));

  const pending = session.fixture.holdNext(op('exchange.submit'));
  await agreement.check(); await submit(session).dblclick();
  await pending.started;
  assert.deepEqual(calls(session, 'exchange.submit'), [{ ...fresh, op: 'exchange.submit', confirm: true }]);
  const refreshed = orderResponse(session); pending.release();
  const after = await (await refreshed).json();
  assert.equal(after.lines.find((line) => line.id === DAYPACK).returnable, 0);
  const result = session.page.getByRole('region', { name: 'Exchange: done', exact: true });
  await result.waitFor();
  assert.equal(calls(session, 'exchange.submit').length, 1, 'a held double-click reaches the write gate once');
  assertOnly(session);
});

test('Service Exchange sends the exact selected catalog variant to the replacement cart', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-variant-and-bundle');
  const replacement = await chooseExchange(session, { term: 'packable', result: /Packable down jacket/i });
  assert.equal(replacement, 'rq:DP0160000000000', 'the selectable catalog result is the orderable Small variant');
  await price(session);
  assert.deepEqual(calls(session, 'cart.build')[0].lines, [{ productId: 'DP0160000000000', quantity: 1 }]);
  assertOnly(session);
});

test('Service Exchange expands a returned bundle into every required part', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-return-bundle', { order: BUNDLE_ORDER });
  await chooseExchange(session, { line: BUNDLE_MAIN }); await price(session); await preview(session);
  const bundle = session.data.bundles.find((entry) => entry.id === BUNDLE_MAIN);
  const expected = bundle.lines.map((id) => {
    const line = session.data.lines.find((entry) => entry.id === id);
    return { id, quantity: line.qty };
  });
  assert.deepEqual(calls(session, 'exchange.preview')[0].lines, expected);
  assertOnly(session);
});

test('Service Exchange recovers from a pricing failure and drops a stale replacement cart after navigation', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-price-recovery', {
    setup: ({ fixture }) => fixture.respondNext(op('cart.price'), { status: 503, json: { error: 'Store pricing is unavailable' } }),
  });
  await chooseExchange(session);
  const failedCleanup = discardResponse(session);
  await button(session.panel, 'Price them in the store').click();
  await session.panel.getByText('Store pricing is unavailable', { exact: true }).waitFor();
  const failedCartId = calls(session, 'cart.price')[0].cartId;
  const failedDiscard = await failedCleanup;
  assert.equal(failedDiscard.request().postDataJSON().cartId, failedCartId);
  assert.equal(failedDiscard.status(), 200);
  await assertDiscarded(session, failedCartId);
  assert.equal(calls(session, 'cart.discard').length, 1, 'a failed quote does not leave a temporary cart');
  await price(session);

  const pending = session.fixture.holdNext(op('cart.price'));
  await button(session.panel, 'Price them again').click();
  const priceRequest = await pending.started;
  const staleCleanup = discardResponse(session, priceRequest.body.cartId);
  await session.page.evaluate((hash) => { location.hash = hash; }, session.orderHash);
  await session.page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
  pending.release();
  const staleDiscard = await staleCleanup;
  assert.equal(staleDiscard.status(), 200);
  await assertDiscarded(session, priceRequest.body.cartId);
  assert.equal(calls(session, 'cart.discard').length, 2, 'a late quote is discarded after the panel is gone');
  assert.equal(calls(session, 'exchange.preview').length, 0);
  assertOnly(session);
});

test('Service Exchange blocks a dearer replacement when no payment route exists', options, async (t) => {
  const data = await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${ORDER}`);
  data.cards = []; data.payGateway = false;
  const session = await openExchange(t, pw, 'exchange-blocked-payment', {
    setup: ({ fixture }) => fixture.respondNext(`/api/cs/order/${ORDER}`, { status: 200, json: data }),
  });
  await chooseExchange(session); await price(session);
  await field(session.panel, `rq:${SOCKS}`).fill('40'); await price(session);
  await button(session.panel, 'Preview').click();
  await session.panel.getByRole('alert').filter({ hasText: /can’t take a card/i }).waitFor();
  assert.equal(calls(session, 'exchange.preview').length, 1);
  assert.equal(await submit(session).isDisabled(), true, 'the policy warning cannot be approved into a paymentless submission');
  assert.equal(calls(session, 'exchange.submit').length, 0);
  assertOnly(session);
});

test('Service Exchange retains a cart after a declined card and permits an explicit fresh retry only', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-declined-retry', {
    setup: ({ fixture }) => fixture.respondNext(op('exchange.submit'), { status: 422, json: { error: 'The card was declined', declined: true } }),
  });
  await chooseExchange(session); await price(session);
  await field(session.panel, `rq:${SOCKS}`).fill('40'); await price(session);
  const agreement = await preview(session);
  await agreement.check(); await submit(session).click();
  await session.panel.getByRole('alert').filter({ hasText: /declined/i }).waitFor();
  assert.equal(calls(session, 'exchange.submit').length, 1);
  assert.equal(await button(session.panel, 'Price them again').count(), 1, 'the priced cart remains for another card');
  assert.equal(await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).count(), 0);

  await preview(session);
  await session.panel.getByRole('checkbox', { name: 'The customer has agreed to this', exact: true }).check();
  await submit(session).click();
  await session.page.getByRole('region', { name: 'Exchange: done', exact: true }).waitFor();
  assert.equal(calls(session, 'exchange.submit').length, 2, 'a new preview and agreement, never an automatic retry, send the second request');
  assertOnly(session);
});

test('Service Exchange keeps its product controls keyboard-accessible in Spanish dark theme', options, async (t) => {
  const session = await openExchange(t, pw, 'exchange-spanish-dark', { language: 'es', label: 'Cambio', theme: 'slds-dark' });
  assert.equal(await session.page.locator('html').getAttribute('data-theme'), 'slds-dark');
  await field(session.panel, `xq:${DAYPACK}`).fill('1');
  await field(session.panel, 'reason').selectOption('Other');
  await field(session.panel, 'pq').fill('socks');
  const hit = session.panel.locator('.presult').filter({ hasText: /Trek socks/i }).first();
  await hit.waitFor(); await hit.press('Enter');
  const remove = field(session.panel, `xr:${SOCKS}`);
  await remove.press('Enter');
  assert.equal(await field(session.panel, 'pq').evaluate((element) => document.activeElement === element), true);
  assertOnly(session, [...exchangeOps, ...pricingOps]);
});
