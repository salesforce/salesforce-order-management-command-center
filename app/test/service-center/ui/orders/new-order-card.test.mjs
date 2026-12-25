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
import { test } from 'node:test';
import { ACCOUNT, DECLINED_CARD, GOOD_CARD, addKit, bodies, browser, cardField, fillCard, op, openNewOrder } from './new-order-fixture.mjs';

const consent = (page) => page.getByRole('checkbox', { name: /The customer confirmed the items, address and/ });
const placeButton = (page) => page.getByRole('button', { name: /^Place order/ });
const ready = async (page, card = GOOD_CARD) => {
  await addKit(page);
  await fillCard(page, card);
};

test('a card order is placed only after the customer’s consent, and the card goes to the gateway call alone', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-card-place');
  await ready(page);
  assert.equal(await consent(page).isChecked(), false, 'the tick starts unticked');
  assert.equal(await placeButton(page).isDisabled(), true, 'so Place order stays off');
  await consent(page).check();
  assert.equal(await placeButton(page).isEnabled(), true);
  await placeButton(page).click();
  await page.getByRole('heading', { name: 'Order placed: $305.25' }).waitFor();

  const [pay] = bodies(fixture, 'checkout.pay'), [place] = bodies(fixture, 'checkout.place');
  assert.equal(pay.card.number, GOOD_CARD);
  assert.equal(place.confirm, true);
  const order = fixture.calls.map((c) => c.body?.op).filter((name) => name?.startsWith('checkout.p'));
  assert.deepEqual(order, ['checkout.pay', 'checkout.place'], 'the card is taken before the order is placed');
  const others = fixture.calls.filter((c) => c.body && !op('checkout.pay')(c));
  assert.ok(others.every((c) => !JSON.stringify(c.body).includes(GOOD_CARD)), 'no other call carries the card number');
  assert.equal(await cardField(page, 'number').count(), 0, 'the card form is gone once the order is placed');
  assertHealthy();
});

async function placed(t, name) {
  const session = await openNewOrder(t, name);
  await ready(session.page);
  await consent(session.page).check();
  await placeButton(session.page).click();
  await session.page.getByRole('heading', { name: 'Order placed: $305.25' }).waitFor();
  return session;
}

test('the placed order’s number opens that order', browser, async (t) => {
  const { page, fixture, assertHealthy } = await placed(t, 'new-order-card-open-order');
  const link = page.getByRole('link', { name: /\d{8}/ }).first();
  await link.waitFor();
  const href = await link.getAttribute('href'), number = (await link.innerText()).match(/\d{8}/)[0];
  const [, id] = href.match(new RegExp(`^#/c/${ACCOUNT}/o/([^/]+)$`));
  await link.click();
  await page.waitForURL((url) => url.hash === href);
  // The page it opens is that order: its Id was read, and the order's number is the one the card named.
  await fixture.waitForRequest((c) => c.pathname === `/api/cs/order/${id}`);
  await page.locator('#work').getByText(number).first().waitFor();
  assertHealthy();
});

test('Start another order opens an empty New order and makes no cart until a product is chosen', browser, async (t) => {
  const { page, fixture, assertHealthy } = await placed(t, 'new-order-card-start-another');
  const carts = bodies(fixture, 'cart.build').length;
  await page.getByRole('button', { name: 'Start another order' }).click();
  await page.getByText('Search for a product to start the order.').waitFor();
  assert.equal(await placeButton(page).isDisabled(), true);
  assert.equal(await cardField(page, 'number').inputValue(), '', 'nothing of the last card is left');
  assert.equal(bodies(fixture, 'cart.build').length, carts, 'no second cart yet');
  assertHealthy();
});

test('Back to their page returns to the customer', browser, async (t) => {
  const { page, assertHealthy } = await placed(t, 'new-order-card-back');
  await page.getByRole('region', { name: /Order placed/ }).getByRole('button', { name: 'Back to their page' }).click();
  await page.waitForURL(new RegExp(`#/c/${ACCOUNT}$`));
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  assertHealthy();
});

test('a declined card shows why, places nothing, clears the consent and takes another card', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-card-decline');
  await ready(page, DECLINED_CARD);
  await consent(page).check();
  fixture.respondNext(op('checkout.pay'), { status: 422, json: { error: 'The card was declined.', declined: true } });
  await placeButton(page).click();
  await page.getByRole('alert').filter({ hasText: 'The card was declined.' }).waitFor();
  assert.deepEqual(bodies(fixture, 'checkout.place'), [], 'a declined card places nothing');
  assert.equal(await consent(page).isChecked(), false, 'the customer agrees again after a refusal');
  assert.equal(await placeButton(page).isDisabled(), true);

  await fillCard(page, GOOD_CARD);
  await consent(page).check();
  await placeButton(page).click();
  await page.getByRole('heading', { name: 'Order placed: $305.25' }).waitFor();
  assert.deepEqual(bodies(fixture, 'checkout.pay').map((b) => b.card.number), [DECLINED_CARD, GOOD_CARD]);
  assert.equal(bodies(fixture, 'checkout.place').length, 1, 'one placement, after the second card');
  assertHealthy();
});

test('three quick clicks on Place order take the card and place the order once', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-card-single');
  await ready(page);
  await consent(page).check();
  const pending = fixture.holdNext(op('checkout.pay'));
  await placeButton(page).evaluate((el) => { el.click(); el.click(); el.click(); });
  await pending.started;
  assert.equal(await page.getByRole('button', { name: /^Placing/ }).isDisabled(), true, 'it is off while the call is out');
  pending.release();
  await page.getByRole('heading', { name: 'Order placed: $305.25' }).waitFor();
  assert.equal(bodies(fixture, 'checkout.pay').length, 1);
  assert.equal(bodies(fixture, 'checkout.place').length, 1);
  assertHealthy();
});

test('no answer from the card call is never offered again as it is', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-card-unsure');
  await ready(page);
  await consent(page).check();
  fixture.respondNext(op('checkout.pay'), { status: 504, json: { error: 'Timed out', unsure: true } });
  await placeButton(page).click();
  await page.getByRole('alert').filter({ hasText: 'Timed out' }).waitFor();
  assert.equal(await placeButton(page).isDisabled(), true, 'the same click is not offered again');
  assert.equal(await consent(page).isChecked(), false);
  assert.deepEqual(bodies(fixture, 'checkout.place'), []);
  // Consent alone doesn't bring the button back: only the agent saying they checked in Salesforce does.
  await consent(page).check();
  assert.equal(await placeButton(page).isDisabled(), true, 'renewed consent does not clear an unresolved payment');
  await page.getByRole('checkbox', { name: 'I checked, and it didn’t go through' }).click(); // the box leaves the page once ticked
  assert.equal(await placeButton(page).isEnabled(), true, 'checking in Salesforce is what offers it again');
  assert.equal(bodies(fixture, 'checkout.pay').length, 1, 'the card was sent once');
  assertHealthy();
});

test('a refused placement after the card was taken says so and does not take the card again', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-card-place-refused');
  await ready(page);
  await consent(page).check();
  fixture.respondNext(op('checkout.place'), { status: 422, json: { error: 'The store refused the order.' } });
  await placeButton(page).click();
  await page.getByRole('alert').filter({ hasText: 'The store refused the order.' }).waitFor();
  await consent(page).check();
  await placeButton(page).click();
  await page.getByRole('heading', { name: 'Order placed: $305.25' }).waitFor();
  assert.equal(bodies(fixture, 'checkout.pay').length, 1, 'the card was taken once');
  assert.equal(bodies(fixture, 'checkout.place').length, 2);
  assertHealthy();
});
