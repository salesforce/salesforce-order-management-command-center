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
import { ACCOUNT, STORE, addKit, bodies, browser, openNewOrder, storeField, totals, op } from './new-order-fixture.mjs';

test('New order offers only the stores that can take this customer’s order', browser, async (t) => {
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-stores');
  await storeField(page).waitFor();
  const options = await storeField(page).locator('option').allInnerTexts();
  // The B2B store (not a member), the one whose site is down and the EU store (no order in a year) are left out.
  assert.deepEqual(options, ['Northwind Store (B2C), buys here', 'Northwind on B2C Commerce (B2CE)']);
  assertHealthy();
});

test('a kit with a promotion prices exactly: products, promotion, shipping, tax, total', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-totals');
  await addKit(page);
  const shown = await totals(page);
  assert.deepEqual(shown, { products: 28400, promotion: -1000, shipping: 799, tax: 2326, total: 30525 });
  assert.equal(shown.products + shown.promotion + shown.shipping + shown.tax, shown.total, 'the rows add up to the total the customer pays');
  assert.match(await page.locator('#work').innerText(), /TRAIL10 \$10 off orders over \$100/);
  const [start] = bodies(fixture, 'checkout.start');
  assert.equal(start.storeId, STORE);
  assert.equal(start.accountId, ACCOUNT);
  assertHealthy();
});

test('choosing a delivery method re-prices the order, and says when a method has no date', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-delivery');
  await addKit(page);
  await page.getByRole('radio', { name: /2-Day Express/ }).check();
  await page.getByText('$312.83').first().waitFor();
  const shown = await totals(page);
  assert.deepEqual(shown, { products: 28400, promotion: -1000, shipping: 1499, tax: 2384, total: 31283 });
  assert.equal(shown.products + shown.promotion + shown.shipping + shown.tax, shown.total);
  assert.deepEqual(bodies(fixture, 'checkout.update').map((b) => b.deliveryMethodId).filter(Boolean), ['D2Dm00000000002']);
  // A method no location can serve is still listed, with the reason, and has a price.
  await page.getByText(/No delivery date: None of the setup/).waitFor();
  assertHealthy();
});

test('choosing another saved ship-to by keyboard re-prices its tax and keeps focus on it', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-address');
  await addKit(page);
  const other = page.getByRole('radio', { name: /Other/ });
  const key = await other.evaluate((el) => el.dataset.key);
  await other.focus();
  await page.keyboard.press('Space');
  await page.getByText('$295.13').first().waitFor();
  // Colorado's sample rates: Ground is free there, and the tax is on the products alone.
  assert.deepEqual(await totals(page), { products: 28400, promotion: -1000, shipping: 0, tax: 2113, total: 29513 });
  const updates = bodies(fixture, 'checkout.update').filter((b) => b.address);
  assert.deepEqual(updates.at(-1).address, { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' });
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), key);
  assertHealthy();
});

test('the delivery methods are operable from the keyboard', browser, async (t) => {
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-keyboard');
  await addKit(page);
  const express = page.getByRole('radio', { name: /2-Day Express/ });
  await express.focus();
  await page.keyboard.press('Space');
  assert.equal(await express.isChecked(), true);
  await page.getByText('$312.83').first().waitFor();
  assertHealthy();
});

test('after choosing a delivery method by keyboard, focus stays on it', browser, async (t) => {
  const { page, assertHealthy } = await openNewOrder(t, 'new-order-method-focus');
  await addKit(page);
  await page.getByRole('radio', { name: /2-Day Express/ }).focus();
  await page.keyboard.press('Space');
  await page.getByText('$312.83').first().waitFor();
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'method:D2Dm00000000002');
  assertHealthy();
});

test('when choosing a delivery method fails, focus goes to Retry, and after Retry to a method', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-method-focus-retry');
  await addKit(page);
  fixture.respondNext((call) => op('checkout.update')(call) && call.body.deliveryMethodId, { status: 503, json: { error: 'Delivery update unavailable' } });
  await page.getByRole('radio', { name: /2-Day Express/ }).focus();
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'co:retry');
  await page.keyboard.press('Enter');
  await page.getByRole('radio', { name: /2-Day Express/ }).waitFor();
  assert.match(await page.evaluate(() => document.activeElement.dataset.key || ''), /^method:/);
  assertHealthy();
});

test('when pricing the cart fails, pressing Retry does not drop focus to the page', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-cart-focus-retry');
  fixture.respondNext(op('cart.build'), { status: 503, json: { error: 'Cart unavailable' } });
  await storeField(page).waitFor();
  await storeField(page).selectOption(STORE);
  await page.locator('[data-key="oq"]').fill('kit');
  await page.locator('button.presult', { hasText: 'Summit camp kit' }).first().click();
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  await page.getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('input[name="method"]').first().waitFor();
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  assertHealthy();
});

test('before a product is chosen nothing is priced and nothing can be placed', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'new-order-empty');
  await storeField(page).waitFor();
  await storeField(page).selectOption(STORE);
  await page.getByText('Search for a product to start the order.').waitFor();
  await page.getByText(/Delivery options appear once the store has priced the cart/).waitFor();
  assert.equal(await page.getByRole('button', { name: /Place order/ }).isDisabled(), true);
  assert.deepEqual(fixture.calls.filter(op('cart.build')), [], 'no cart is made for an empty order');
  assertHealthy();
});
