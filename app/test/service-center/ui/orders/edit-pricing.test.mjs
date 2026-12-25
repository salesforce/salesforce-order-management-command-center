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
import { actionCalls, addHoodie, button, changeOps, checkoutOps, chooseReason, field, openEdit, op, previewEdit } from './edit-fixture.mjs';

const pw = await loadPlaywright();
const options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const hasAlternateDeliveryMethod = (data) => data.deliveryMethods.some((method) => method.id !== data.groups[0].methodId);

async function addKeptPriceChanges(s) {
  const { panel, line, group, data } = s;
  const card = panel.locator('.shipcard').first();
  const reason = await chooseReason(s);
  assert.equal(await button(panel, 'Keep prices').getAttribute('aria-pressed'), 'true');
  assert.equal(await s.preview.isDisabled(), true);
  await field(card, `q:${line.id}`).fill(String(line.qty + 1));
  await addHoodie(card);
  const row = field(card, `q:${line.id}`).locator('xpath=ancestor::tr');
  await button(row, `Add a discount to ${line.name}`).click();
  await field(card, `dn:${line.id}`).fill('Goodwill');
  await field(card, `da:${line.id}`).fill('2');
  const addedTax = card.getByRole('textbox', { name: 'Tax on Sun hoodie', exact: true });
  await addedTax.fill('1.25');
  await button(card, 'Change address').click();
  await field(card, `ship:${group.id}:street`).fill('100 Edit Test Way');
  const method = data.deliveryMethods.find((m) => m.id !== group.methodId);
  assert.ok(method, 'the selected sample order has an alternate delivery method');
  await field(card, `method:${group.id}`).selectOption(method.id);
  return { addedTax, method, reason };
}

async function freshPreview(s, addedTax) {
  const agreement = await previewEdit(s);
  await agreement.check();
  await addedTax.fill('1.50');
  await agreement.waitFor({ state: 'detached' });
  assert.deepEqual(actionCalls(s, 'change.submit'), []);
  await (await previewEdit(s)).check();
}

function assertFreshPreview(s, { method, reason }) {
  const { line, group } = s;
  const [first, fresh] = actionCalls(s, 'change.preview');
  assert.equal(first.add[0].tax.amount, 1.25);
  assert.equal(fresh.reason, reason);
  assert.deepEqual(fresh.lines[0], { id: line.id, quantity: line.qty + 1, unitPrice: line.unitPrice,
    lineAmount: Math.round((line.qty + 1) * line.unitPrice * 100) / 100 });
  assert.deepEqual(fresh.newAdjustments, [{ lineId: line.id, name: 'Goodwill', amount: 2 }]);
  assert.deepEqual(fresh.add.map((item) => [item.name, item.quantity, item.groupId, item.tax.amount]), [['Sun hoodie', 1, group.id, 1.5]]);
  assert.deepEqual(fresh.groups.map((ship) => [ship.id, ship.address.street, ship.methodId]), [[group.id, '100 Edit Test Way', method.id]]);
  return fresh;
}

async function submitFreshPreview(s, fresh) {
  const { panel, fixture, line, data } = s;
  const refresh = fixture.holdNext(s.orderPath);
  await button(panel, 'Submit changes').click();
  await refresh.started;
  assert.deepEqual(actionCalls(s, 'change.submit'), [{ ...fresh, op: 'change.submit', confirm: true }]);
  assert.deepEqual(fixture.calls.filter((call) => call.method === 'POST').map((call) => call.body.op),
    ['change.preview', 'change.preview', 'change.submit']);
  const refreshed = s.page.waitForResponse((response) => new URL(response.url()).pathname === s.orderPath);
  refresh.release();
  const updated = await (await refreshed).json();
  assert.equal(updated.lines.find((item) => item.id === line.id).qty, line.qty + 1);
  assert.equal(updated.groups[0].street, '100 Edit Test Way');
  const result = s.page.getByRole('region', { name: 'Edit order: done', exact: true });
  await result.getByText(`Order ${data.order.OrderNumber} is updated.`, { exact: true }).waitFor();
  await button(result, 'Done').click();
  await s.page.waitForURL((url) => url.hash === s.orderHash);
  await s.page.getByText(/100 Edit Test Way/).first().waitFor();
}

test('Service Edit keeps line prices and submits quantity, product, discount, tax, address and method from a fresh preview', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-keep-prices', { operations: changeOps, pick: hasAlternateDeliveryMethod });
  const changes = await addKeptPriceChanges(s);
  await freshPreview(s, changes.addedTax);
  const fresh = assertFreshPreview(s, changes);
  await submitFreshPreview(s, fresh);
  s.assertHealthy();
});

test('Service Edit waits for store repricing and restores kept prices when switched back', options, async (t) => {
  const s = await openEdit(t, pw, 'edit-reprice', { operations: [...changeOps, ...checkoutOps, 'reprice.start', 'cart.update'] });
  const { panel, line, fixture } = s;
  await chooseReason(s);
  const quantity = field(panel, `q:${line.id}`), price = field(panel, `p:${line.id}`);
  await quantity.fill(String(line.qty + 1));
  const keptPrice = (line.unitPrice + 1).toFixed(2);
  await price.fill(keptPrice);
  await previewEdit(s);
  assert.equal(actionCalls(s, 'change.preview')[0].lines.find((item) => item.id === line.id).unitPrice, Number(keptPrice));

  const pricing = fixture.holdNext(op('reprice.start'));
  await button(panel, 'Reprice through cart').click();
  await pricing.started;
  assert.equal(await s.preview.isDisabled(), true);
  assert.equal(await panel.locator('.pv-agree').count(), 0);
  const updating = fixture.holdNext(op('cart.update'));
  pricing.release();
  const update = await updating.started;
  const pricedCart = fixture.holdNext((call) => call.pathname === `/api/cs/cart/${update.body.cartId}`);
  updating.release();
  const cartRead = await pricedCart.started;
  const storePrice = { unitPrice: 21.23, lineAmount: Math.round(21.23 * (line.qty + 1) * 100) / 100 };
  const storeCart = await s.demo.route(cartRead.path);
  const storeItem = storeCart.items.find((item) => item.Id === update.body.items[0].cartItemId);
  assert.ok(storeItem, 'the repriced cart includes the updated order line');
  Object.assign(storeItem, { ListPrice: storePrice.unitPrice, SalesPrice: storePrice.unitPrice,
    TotalPrice: storePrice.lineAmount, TotalPriceAfterAllAdjustments: storePrice.lineAmount,
    UnitAdjustedPrice: storePrice.unitPrice });
  const cartResponse = s.page.waitForResponse((response) => new URL(response.url()).pathname === cartRead.pathname);
  pricedCart.release({ status: 200, json: storeCart });
  await cartResponse;
  await previewEdit(s);
  const repriced = actionCalls(s, 'change.preview')[1].lines.find((item) => item.id === line.id);
  assert.equal(repriced.quantity, line.qty + 1);
  assert.deepEqual(repriced, { id: line.id, quantity: line.qty + 1, ...storePrice });
  assert.equal(await price.count(), 0);
  assert.ok(actionCalls(s, 'checkout.update').some((request) => request.address?.street === s.group.street));

  await button(panel, 'Keep prices').click();
  assert.equal(await price.inputValue(), keptPrice);
  await previewEdit(s);
  assert.equal(actionCalls(s, 'change.preview')[2].lines.find((item) => item.id === line.id).unitPrice, Number(keptPrice));
  assert.deepEqual(actionCalls(s, 'change.submit'), []);
  s.assertHealthy();
});
