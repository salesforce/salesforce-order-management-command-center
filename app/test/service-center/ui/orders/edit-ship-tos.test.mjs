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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, actionCalls, addHoodie, button, checkoutOps, chooseReason, DENVER, field, openEdit, op, PORTLAND, previewEdit } from './edit-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const addShip = (s) => button(s.panel, 'Add another ship-to');
const ship = (s, n) => s.panel.getByRole('region', { name: `Ship-to: New ship-to ${n}`, exact: true });
const method = (card) => card.getByRole('combobox', { name: /Delivery method for New ship-to/ });
const atAddress = (address) => (call) => op('checkout.update')(call) && call.body.address?.postalCode === address.postalCode;

async function enterAddress(card, address, ref = 'g1') {
  for (const [key, value] of Object.entries(address)) await field(card, `ns:${ref}:${key}`).fill(value);
}

async function assertDiscarded(s, cartId) {
  await s.fixture.waitForRequest((call) => op('cart.discard')(call) && call.body.cartId === cartId);
  await assert.rejects(s.demo.route(`/api/cs/cart/${cartId}`), { code: 404 });
}

test('Service Edit caps new ship-tos at five and returns keyboard focus after removing a card', options, async (t) => {
  let addresses;
  const s = await openEdit(t, pw, 'edit-ship-tos-limit', {
    theme: 'slds-dark',
    setup: ({ fixture }) => { addresses = fixture.holdNext(`/api/cs/addresses/${ACCOUNT}`); },
  });
  assert.equal(await s.page.locator('html').getAttribute('data-theme'), 'slds-dark');
  await s.panel.getByRole('combobox', { name: 'Reason', exact: true }).waitFor();
  await addShip(s).press('Enter');
  const saved = ship(s, 1).getByRole('combobox', { name: 'Use a saved address', exact: true });
  await addresses.started;
  await ship(s, 1).getByText('Reading saved addresses…', { exact: true }).waitFor();
  assert.equal(await field(ship(s, 1), 'ns:g1:name').evaluate((input) => input === document.activeElement), true);
  addresses.release();
  await saved.waitFor();
  const savedOption = saved.locator('option:not([value=""])').first();
  await savedOption.waitFor({ state: 'attached' });
  await saved.selectOption(await savedOption.getAttribute('value'));
  const selectedStreet = await field(ship(s, 1), 'ns:g1:street').inputValue();
  assert.ok(selectedStreet && (await savedOption.textContent()).endsWith(selectedStreet));
  await ship(s, 1).getByText('Nothing ships here yet.', { exact: true }).waitFor();

  for (let n = 2; n <= 5; n++) {
    await addShip(s).press('Enter');
    await ship(s, n).waitFor();
  }
  assert.equal(await addShip(s).count(), 0);
  assert.equal(await s.preview.isDisabled(), true);
  await button(ship(s, 3), 'Remove New ship-to 3').press('Enter');
  await ship(s, 5).waitFor({ state: 'detached' });
  assert.equal(await s.panel.locator('.shipcard.new').count(), 4);
  assert.equal(await addShip(s).evaluate((element) => element === document.activeElement), true);
  await addShip(s).press('Enter');
  await ship(s, 5).waitFor();
  assert.equal(await addShip(s).count(), 0);
  assert.deepEqual(actionCalls(s, 'cart.build'), []);
  s.assertHealthy();
});

test('Service Edit moves and adds items across new ship-tos with checkout fees, taxes and arrivals', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-ship-to-quote', { operations: [...checkoutOps, 'change.preview'] });
  await chooseReason(s);
  await addShip(s).click();
  const card = ship(s, 1);
  await enterAddress(card, DENVER);
  await button(card, 'Move items here').click();
  await card.getByRole('textbox', { name: `How many ${s.line.name} go to New ship-to 1`, exact: true }).fill('1');
  await addHoodie(card);

  await method(card).getByRole('option', { name: 'Ground · ships free' }).waitFor({ state: 'attached' });
  const express = method(card).getByRole('option', { name: '2-Day Express · $14.99' });
  const expressId = await express.getAttribute('value');
  await method(card).selectOption(expressId);
  await card.getByText(/^Arrives /).first().waitFor();
  await s.preview.and(s.page.locator('button:enabled')).waitFor();

  // A second destination can still be priced if its arrival estimate is missing.
  s.fixture.respondNext((call) => call.pathname === '/api/cs/estimates',
    { status: 200, json: { estimates: {}, note: 'Sample arrival dates unavailable' } });
  await addShip(s).click();
  const second = ship(s, 2);
  await enterAddress(second, PORTLAND, 'g2');
  await button(second, 'Move items here').click();
  await second.getByRole('textbox', { name: `How many ${s.line.name} go to New ship-to 2`, exact: true }).fill('1');
  await second.getByText(/Sample arrival dates unavailable/).waitFor();
  await previewEdit(s);

  const [request] = actionCalls(s, 'change.preview');
  const ground = s.data.deliveryMethods.find((m) => m.name === 'Ground');
  assert.deepEqual(request.newGroups, [
    { ref: 'g1', address: DENVER, methodId: expressId },
    { ref: 'g2', address: PORTLAND, methodId: ground.id },
  ]);
  assert.equal(request.lines.find((item) => item.id === s.line.id).quantity, s.line.qty - 2);
  const products = request.add.filter((item) => item.kind !== 'charge' && item.newGroup === 'g1');
  assert.deepEqual(request.add.filter((item) => item.newGroup === 'g2').map((item) => [item.name, item.quantity, item.unitPrice]),
    [[s.line.name, 1, s.line.unitPrice], [ground.productName, 1, 7.99]]);
  assert.deepEqual(products.map((item) => [item.name, item.quantity, item.newGroup]).sort(),
    [[s.line.name, 1, 'g1'], ['Sun hoodie', 1, 'g1']].sort());
  for (const item of products) assert.deepEqual(item.tax.map((tax) => tax.rate), [2.9, 4.81]);
  const charge = request.add.find((item) => item.kind === 'charge');
  assert.deepEqual([charge.productId, charge.newGroup, charge.unitPrice, charge.tax.map((tax) => tax.amount)],
    [s.data.deliveryMethods.find((m) => m.id === expressId).productId, 'g1', 14.99, [0.43, 0.72]]);
  const carts = actionCalls(s, 'checkout.start').map((call) => call.cartId);
  assert.ok(carts.length);
  for (const cartId of carts) await assertDiscarded(s, cartId);
  s.assertHealthy();
});

test('Service Edit ignores a superseded checkout, retries the current address and cleans up each cart', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-ship-to-retry', { operations: checkoutOps });
  await chooseReason(s);
  const stale = s.fixture.holdNext(atAddress(DENVER));
  await addShip(s).click();
  const card = ship(s, 1);
  await enterAddress(card, DENVER);
  await addHoodie(card);
  await stale.started;
  const [{ cartId: oldCart }] = actionCalls(s, 'checkout.start');
  assert.equal(await s.preview.isDisabled(), true);
  assert.equal(await method(card).count(), 0);
  const failed = s.fixture.holdNext(atAddress(PORTLAND));
  await enterAddress(card, PORTLAND);
  stale.release();
  await failed.started;
  await assertDiscarded(s, oldCart);
  assert.equal(await method(card).count(), 0, 'the older Denver quote never populates Portland’s method picker');
  assert.equal(await s.preview.isDisabled(), true);
  failed.release({ status: 503, json: { error: 'Sample checkout unavailable' } });
  await card.getByText(/checkout.+failed: Sample checkout unavailable/).waitFor();
  await assertDiscarded(s, actionCalls(s, 'checkout.start')[1].cartId);
  assert.equal(await s.preview.isDisabled(), true);

  await button(card, 'Ask again').click();
  await method(card).getByRole('option', { name: 'Ground · $7.99' }).waitFor({ state: 'attached' });
  await card.getByText(/The store gave no tax for this address/).waitFor();
  assert.equal(await s.preview.isEnabled(), true);
  const carts = actionCalls(s, 'checkout.start').map((call) => call.cartId);
  assert.equal(carts.length, 3);
  for (const cartId of carts) await assertDiscarded(s, cartId);
  const writes = s.fixture.calls.filter((call) => call.method === 'POST').map((call) => call.body.op);
  assert.deepEqual(writes.filter((name) => name === 'cart.build' || name === 'cart.discard'),
    ['cart.build', 'cart.discard', 'cart.build', 'cart.discard', 'cart.build', 'cart.discard']);
  s.assertHealthy();
});

for (const exit of ['close', 'navigate']) {
  test(`Service Edit discards a pending checkout when agents ${exit} the panel`, options, async (t) => {
    const s = await openEdit(t, pw, `edit-ship-to-pending-${exit}`, { operations: checkoutOps });
    const pending = s.fixture.holdNext(atAddress(DENVER));
    await addShip(s).click();
    const card = ship(s, 1);
    await enterAddress(card, DENVER);
    await addHoodie(card);
    const request = await pending.started;
    const [{ cartId }] = actionCalls(s, 'checkout.start');

    if (exit === 'close') await button(s.panel.locator('.panel-head'), 'Close').press('Enter');
    else await s.page.getByRole('button', { name: /Back to Avery/ }).first().click();
    await s.panel.waitFor({ state: 'detached' });
    await assertDiscarded(s, cartId);
    const discarded = [cartId];

    // Return to Edit and let the new quote finish before the original request answers.
    if (exit === 'navigate') {
      await s.page.waitForURL((url) => url.hash === `#/c/${ACCOUNT}`);
      await s.page.goBack();
      await chooseReason(s);
      await addShip(s).click();
      await enterAddress(card, PORTLAND);
      await addHoodie(card);
      await method(card).getByRole('option', { name: 'Ground · $7.99' }).waitFor({ state: 'attached' });
      const replacement = actionCalls(s, 'checkout.start')[1].cartId;
      await assertDiscarded(s, replacement);
      discarded.push(replacement);
    }

    const answered = s.page.waitForResponse((response) => response.request().postDataJSON()?.checkoutId === request.body.checkoutId);
    pending.release();
    assert.equal((await answered).status(), 404);
    if (exit === 'navigate') {
      await card.getByText(/The store gave no tax for this address/).waitFor();
      assert.equal(await s.preview.isEnabled(), true);
      assert.equal(await card.getByText(/checkout.+failed/).count(), 0);
    }
    assert.deepEqual(actionCalls(s, 'cart.discard').map((call) => call.cartId), discarded);
    assert.equal(actionCalls(s, 'cart.build').length, discarded.length);
    s.assertHealthy();
  });
}

test('Service Edit exposes localized ship-to validation and keyboard controls in Salesforce light', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-ship-to-french', {
    language: 'fr', panelLabel: 'Modifier la commande', previewLabel: 'Aperçu', theme: 'slds-light',
  });
  assert.equal(await s.page.locator('html').getAttribute('data-theme'), 'slds-light');
  const add = button(s.panel, 'Ajouter une autre adresse de livraison');
  await add.press('Enter');
  const card = s.panel.getByRole('region', { name: 'Adresse de livraison\u00a0: Nouvelle adresse de livraison 1', exact: true });
  await card.waitFor();
  await s.panel.getByText(/a besoin d’un nom, d’une rue, d’une ville, d’un code postal et d’un pays/).first().waitFor();
  assert.equal(await s.preview.isDisabled(), true);
  assert.equal(await card.evaluate((element) => element.contains(document.activeElement)), true);
  await button(card, 'Supprimer Nouvelle adresse de livraison 1').press('Enter');
  await card.waitFor({ state: 'detached' });
  assert.equal(await add.evaluate((element) => element === document.activeElement), true);
  s.assertHealthy();
});
