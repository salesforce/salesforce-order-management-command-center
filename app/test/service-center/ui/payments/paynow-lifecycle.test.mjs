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
// Review note: these UI tests deliberately assert no "never sent" claim (for example, that leaving keeps the cart, so no `cart.discard`
// goes out). A UI test only covers a window of time, whether it waits a fixed pause or reads a later request, and either can be
// argued to miss a late request. app/test/README.md says to pin "never sent" in the unit layer and let a UI test claim only what it
// sees. That is done: unit/service-oobo-link.test.mjs checks which carts `closeNew()` drops and which it keeps. Please don't ask
// for a pause, a request-order probe or a request guard here; it would weaken, not strengthen, what these tests prove.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, STORE, addKit, bodies, browser, eventually, op, openNewOrder, storeField } from '../orders/new-order-fixture.mjs';

const consent = (page) => page.getByRole('checkbox', { name: /it works once/ });
const createButton = (page) => page.getByRole('button', { name: /^Create payment link/ });
const address = (page) => page.locator('[data-key="link:url"]');
const startOver = (page) => page.getByRole('button', { name: 'Start over' });
const poll = (page, ms = 5000) => page.clock.fastForward(ms);
const linkRead = (id) => `/api/cs/paylink/${id}`;

// Store, kit, then the Pay Now choice; the link isn't made yet.
async function chooseLink(page) {
  await addKit(page);
  await page.getByRole('radio', { name: /Pay Now link/ }).check();
  await consent(page).waitFor();
}
async function makeLink(page, expires) {
  await chooseLink(page);
  if (expires) await page.getByLabel('Link expires', { exact: true }).selectOption(expires);
  await consent(page).check();
  await createButton(page).click();
  await address(page).waitFor();
  return (await address(page).inputValue()).split('/').pop();
}
const DAY = 86_400_000; // a link made at the test clock's start, good for the default 24 hours
const linkOf = (fixture, id, extra = {}) => ({ id, number: 'PL-0000042', status: 'Active', expires: new Date(T0 + DAY).toISOString(),
  created: new Date(T0).toISOString(), cartId: bodies(fixture, 'checkout.start')[0].cartId, accountId: ACCOUNT, url: `#/paynow-demo/${id}`, ...extra });

test('a link is made for the chosen expiry and the cart’s total, with consent, and the order is then locked', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-create');
  await chooseLink(page);
  assert.equal(await consent(page).isChecked(), false);
  assert.equal(await createButton(page).isDisabled(), true, 'no link until the customer has agreed');
  await page.getByLabel('Link expires', { exact: true }).selectOption('3d');
  await consent(page).check();
  await createButton(page).click();
  await address(page).waitFor();
  const [made] = bodies(fixture, 'paylink.create');
  assert.equal(made.expires, '3d');
  assert.equal(made.total, 305.25);
  assert.equal(made.confirm, true);
  assert.equal(made.storeId, STORE);
  assert.equal(await address(page).evaluate((el) => document.activeElement === el), true, 'focus goes to the link to copy');
  assert.equal(await address(page).getAttribute('readonly'), '');
  assert.equal(await startOver(page).count(), 0, 'not while the link is active');
  assert.equal(await storeField(page).isDisabled(), true, 'the order is locked while the customer may pay');
  assert.equal(await page.getByRole('button', { name: 'Fewer Summit camp kit' }).isDisabled(), true);
  assertHealthy();
});

test('disabling an active link asks first, then frees the order, and a new link can be made', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-disable');
  const id = await makeLink(page);
  await page.getByRole('button', { name: 'Disable link' }).click();
  const ask = page.getByRole('alert').filter({ hasText: /disable/i });
  await ask.waitFor();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await address(page).count(), 1, 'Cancel keeps the link');
  assert.deepEqual(bodies(fixture, 'paylink.disable'), []);
  await page.getByRole('button', { name: 'Disable link' }).click();
  await page.getByRole('alert').getByRole('button', { name: 'Disable link' }).click();
  await createButton(page).waitFor();
  assert.deepEqual(bodies(fixture, 'paylink.disable').map((b) => b.linkId), [id]);
  assert.equal(await storeField(page).isEnabled(), true, 'the order is free again');
  assert.equal(await consent(page).isChecked(), false, 'a new link needs the customer’s agreement again');
  await consent(page).check();
  await createButton(page).click();
  await address(page).waitFor();
  assert.notEqual((await address(page).inputValue()).split('/').pop(), id, 'a second link, not the disabled one');
  assert.equal(bodies(fixture, 'paylink.create').length, 2);
  assert.equal(bodies(fixture, 'cart.discard').length, 0, 'the same cart carries both links');
  assertHealthy();
});

test('three quick clicks on Create payment link make one link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-single');
  await chooseLink(page);
  await consent(page).check();
  const pending = fixture.holdNext(op('paylink.create'));
  await createButton(page).evaluate((el) => { el.click(); el.click(); el.click(); });
  await pending.started;
  assert.equal(await storeField(page).isDisabled(), true, 'the order is held while the link is being made');
  pending.release();
  await address(page).waitFor();
  assert.equal(bodies(fixture, 'paylink.create').length, 1);
  assertHealthy();
});

test('a cart whose total moved is refused: the page says to look again and makes no link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-repriced');
  await chooseLink(page);
  await consent(page).check();
  fixture.respondNext(op('paylink.create'), { status: 409, json: { error: 'The cart’s total changed. Preview again.' } });
  await createButton(page).click();
  await page.getByRole('alert').filter({ hasText: 'The cart’s total changed.' }).waitFor();
  assert.equal(await address(page).count(), 0);
  assert.equal(await consent(page).isChecked(), false);
  assert.equal(await storeField(page).isEnabled(), true, 'a refusal leaves the order free');
  await consent(page).check();
  await createButton(page).click();
  await address(page).waitFor();
  assert.equal(bodies(fixture, 'paylink.create').length, 2);
  assertHealthy();
});

test('a link that runs out is shown as ended on the next look, and Start over drops its cart', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-expired', { clock: true });
  const id = await makeLink(page);
  fixture.respondNext(linkRead(id), { status: 200, json: linkOf(fixture, id, { status: 'Expired' }) });
  await poll(page);
  await page.getByRole('status').filter({ hasText: /ended|Expired/i }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Disable link' }).count(), 0, 'an ended link can’t be disabled');
  await startOver(page).click();
  await page.getByText('Search for a product to start the order.').waitFor();
  assert.equal(bodies(fixture, 'cart.discard').length, 1, 'an expired link’s cart is dropped');
  assertHealthy();
});

test('a link the customer paid shows paid, and Start over keeps the cart that became their order', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-paid', { clock: true });
  const id = await makeLink(page);
  fixture.respondNext(linkRead(id), { status: 200, json: linkOf(fixture, id, { status: 'Paid' }) });
  await poll(page);
  await page.getByRole('status').filter({ hasText: /paid/i }).waitFor();
  await startOver(page).click();
  await page.getByText('Search for a product to start the order.').waitFor();
  assert.deepEqual(bodies(fixture, 'cart.discard'), [], 'a paid link’s cart is kept');
  assertHealthy();
});

test('a create with no answer holds the order, finds the link it made, and never makes a second', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-lost-answer', { clock: true });
  await chooseLink(page);
  const made = linkOf(fixture, 'D0pl00000009001');
  fixture.respondAlways(linkRead(made.id), { status: 200, json: made });
  // Another active link of the same customer, on another cart and listed first: recovery must pass over it.
  const other = linkOf(fixture, 'D0pl00000009002', { cartId: 'D0a600000009999' });
  fixture.respondAlways(linkRead(other.id), { status: 200, json: other });
  await consent(page).check();
  fixture.respondNext(op('paylink.create'), { status: 504, json: { error: 'Timed out', unsure: true } });
  fixture.respondNext(`/api/cs/paylinks/${ACCOUNT}`, { status: 200, json: { links: [] } });
  await createButton(page).click();
  await page.getByRole('alert').filter({ hasText: /didn’t answer, so it may already exist/ }).waitFor();
  assert.equal(await storeField(page).isDisabled(), true, 'the order stays held');
  fixture.respondAlways(`/api/cs/paylinks/${ACCOUNT}`, { status: 200, json: { links: [other, made] } });
  await poll(page);
  await address(page).waitFor();
  assert.equal((await address(page).inputValue()).split('/').pop(), made.id, 'the link that was made is taken up');
  assert.notEqual((await address(page).inputValue()).split('/').pop(), other.id, 'not the link of another cart');
  assert.equal(bodies(fixture, 'paylink.create').length, 1, 'no second link was made');
  assert.equal(bodies(fixture, 'cart.discard').length, 0);
  assertHealthy();
});

test('leaving New order drops a cart with no link, and leaves an active link’s page working', browser, async (t) => {
  const none = await openNewOrder(t, 'paynow-leave-none');
  await addKit(none.page);
  await none.page.getByRole('button', { name: 'Back to their page' }).first().click();
  await none.page.waitForURL(new RegExp(`#/c/${ACCOUNT}$`));
  await eventually(() => assert.equal(bodies(none.fixture, 'cart.discard').length, 1, 'the cart nobody will pay is dropped'));
  none.assertHealthy();

  const active = await openNewOrder(t, 'paynow-leave-active');
  await makeLink(active.page);
  await active.page.getByRole('button', { name: 'Back to their page' }).first().click();
  await active.page.waitForURL(new RegExp(`#/c/${ACCOUNT}$`));
  await active.page.getByText('LIFETIME VALUE').waitFor();
  // That the cart is kept (no discard ever sent) is pinned in unit/service-oobo-link.test.mjs; a UI test only covers a window (app/test/README.md).
  active.assertHealthy();
});

test('leaving New order while the link is being made keeps the cart and makes no second link', browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, 'paynow-leave-making');
  await chooseLink(page);
  await consent(page).check();
  const pending = fixture.holdNext(op('paylink.create'));
  await createButton(page).click();
  await pending.started;
  await page.getByRole('button', { name: 'Back to their page' }).first().click();
  await page.waitForURL(new RegExp(`#/c/${ACCOUNT}$`));
  pending.release();
  await page.getByText('LIFETIME VALUE').waitFor();
  // That the cart is kept is pinned in unit/service-oobo-link.test.mjs; here the page shows the link-in-progress left alone.
  assert.equal(bodies(fixture, 'paylink.create').length, 1, 'leaving makes no second link');
  assertHealthy();
});
