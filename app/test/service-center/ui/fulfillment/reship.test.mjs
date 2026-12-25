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
import { createDemo } from '../../../../public/service-center/demo.js';
import { T0 } from '../../../../tools/browser-kit.mjs';
import { actionBodies, agreement, allocated, assertPreviewInvalidated, browser, card, kit, openActionPanel, openFulfillment, previewWithConsent, primary, rejectPreview, shipped, submitCalls, submitOnce, submitRefused, assertSingleSubmit, variantOrder, warehouse } from './fixture.mjs';

const ship = { name: 'Avery Chen', street: '1408 Barton Springs Rd', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' };
const account = 'DACC00000000001';
const line = (id, quantity, locationId, ordered = quantity) => ({ id, quantity, ordered, type: 'Order Product', typeCode: 'Product', locationId, locationType: 'Warehouse' });
const request = (lines, { street = ship.street } = {}) => ({
  op: 'reship.preview',
  orderSummaryId: shipped.id,
  accountId: account,
  deliveryMethodId: 'D2Dm00000000001',
  locationId: warehouse.dallas,
  locationType: 'Warehouse',
  address: { ...ship, street },
  email: 'avery.chen@example.com',
  phone: '(512) 555-0110',
  lines,
});
const [daypack, bottle] = [shipped.lines[0].orderItemSummaryId, shipped.lines[1].orderItemSummaryId];
const sent = 'The reship is on its way to the warehouse.';
const noQuantity = 'Choose how many of each item to reship.';
const stockDown = 'Warehouse stock is temporarily unavailable';
const why = 'Only items that shipped, and haven’t been returned or reshipped already, can be reshipped.';

const reshipButton = (scope) => scope.getByRole('button', { name: 'Reship', exact: true });
const openPanel = (session) => openActionPanel(session, shipped.number, 'Reship');
const howMany = (panel, name) => panel.getByRole('textbox', { name: `Reship how many ${name}`, exact: true });
const message = (panel, text) => panel.getByText(text, { exact: true });

async function fillShipping(panel) {
  await panel.getByRole('combobox', { name: 'Ship from', exact: true }).selectOption({ label: 'Dallas DC (Warehouse)' });
  await panel.getByRole('combobox', { name: 'Delivery method', exact: true }).selectOption({ label: 'Ground' });
  await panel.getByRole('combobox', { name: 'Where Insulated bottle 1L ships from', exact: true }).selectOption({ label: 'Reno DC (Warehouse)' });
}

test('Reship is offered on a closed fulfillment order with shipped items left to reship, beside no open-order action', browser, async (t) => {
  const open = await openFulfillment(t, 'reship-eligible', { order: shipped.id, op: 'reship' });
  assert.equal(await reshipButton(card(open.page, shipped.number)).isEnabled(), true, 'a fulfilled order that shipped can be reshipped');
  assert.equal(await open.page.getByRole('button', { name: 'Mark fulfilled', exact: true }).count(), 0, 'a closed order has no open-order actions');
  open.assertHealthy();
});

test('Reship is not offered on a fulfillment order that has not shipped, and a direct link says why', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-not-shipped', { order: allocated.id, op: 'reship', suffix: `/reship/${allocated.fulfillmentId}` });
  const { page, fixture } = session;
  await page.getByText(why, { exact: true }).waitFor();
  const button = reshipButton(card(page, allocated.number));
  assert.equal(await button.count(), 0, 'an open fulfillment order does not list Reship');
  assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), []);
  assert.deepEqual(actionBodies(fixture, 'reship.submit'), []);
  session.assertHealthy();
});

test('Reship cannot take an item that was already returned, and holds the rest to what is left', browser, async (t) => {
  // The daypack shipped once and came back; one of the two bottles came back too.
  const json = await variantOrder(shipped.id, (order) => {
    for (const [id, returned] of [[daypack, 1], [bottle, 1]]) {
      const l = order.lines.find((x) => x.id === id);
      Object.assign(l, { returned, toReship: l.fulfilled - returned });
    }
  });
  const session = await openFulfillment(t, 'reship-returned', {
    order: shipped.id, op: 'reship',
    setup: ({ fixture }) => fixture.respondAlways(`/api/cs/order/${shipped.id}`, { status: 200, json }),
  });
  const { fixture } = session;
  const panel = await openPanel(session);
  assert.equal(await howMany(panel, 'Ridge 28L daypack').count(), 0, 'a returned item is not offered');
  await howMany(panel, 'Insulated bottle 1L').fill('2');
  await message(panel, 'At most 1 of Insulated bottle 1L can be reshipped.').waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true, 'more than came back to reship is refused');
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), []);
  session.assertHealthy();
});

test('Reship holds the quantity, the location, the delivery method and the ship-to before Preview', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-validation', { order: shipped.id, op: 'reship' });
  const { fixture } = session;
  const panel = await openPanel(session);
  const preview = panel.getByRole('button', { name: 'Preview', exact: true });
  const refused = async (text) => { await message(panel, text).waitFor(); assert.equal(await preview.isDisabled(), true, text); };

  await refused(noQuantity);
  await howMany(panel, 'Insulated bottle 1L').fill('0');
  await refused(noQuantity);
  await howMany(panel, 'Insulated bottle 1L').fill('3');
  await refused('At most 2 of Insulated bottle 1L can be reshipped.');
  await howMany(panel, 'Ridge 28L daypack').fill('2');
  await refused('At most 1 of Ridge 28L daypack can be reshipped.');
  await howMany(panel, 'Ridge 28L daypack').fill('1');
  await howMany(panel, 'Insulated bottle 1L').fill('2');
  await panel.getByRole('combobox', { name: 'Ship from', exact: true }).selectOption({ label: 'Choose a location…' });
  await refused('Choose where it ships from.');
  await panel.getByRole('combobox', { name: 'Ship from', exact: true }).selectOption({ label: 'Dallas DC (Warehouse)' });
  await panel.getByRole('combobox', { name: 'Delivery method', exact: true }).selectOption({ label: 'Choose…' });
  await refused('Choose the delivery method.');
  await panel.getByRole('combobox', { name: 'Delivery method', exact: true }).selectOption({ label: 'Ground' });
  assert.equal(await preview.isEnabled(), true, 'everything is filled in');

  const street = panel.getByRole('textbox', { name: 'Street', exact: true });
  await street.fill('');
  await refused('The ship-to needs a name, street, city and country.');
  await street.fill(ship.street);
  assert.equal(await preview.isEnabled(), true);
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), [], 'nothing was previewed while the input was invalid');
  session.assertHealthy();
});

const reshipsOf = (order) => order.fulfillment.filter((fo) => fo.reship);
// The reship fulfillment orders the refreshed order lists; the first one appearing is the sign the card list was redrawn.
const reshipCards = (page) => page.locator('.ov-fos').first().getByRole('listitem').filter({ has: page.locator('.kind') });

test('Reship sends each item from its own location, previews the stock, and creates one reship per location', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-multi-location', { order: shipped.id, op: 'reship' });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  assert.equal(await panel.getByRole('combobox', { name: 'Ship from', exact: true }).inputValue(), warehouse.columbus, 'it starts at the location that shipped');
  await howMany(panel, 'Ridge 28L daypack').fill('1');
  await howMany(panel, 'Insulated bottle 1L').fill('2');
  await fillShipping(panel);

  await rejectPreview(fixture, panel, 'reship', 'Could not check the reship. Try again.');
  await previewWithConsent(panel);
  await panel.getByRole('textbox', { name: 'Street', exact: true }).fill('99 Congress Ave');
  await assertPreviewInvalidated(fixture, panel, 'reship');
  await previewWithConsent(panel);
  for (const text of ['1 item from Dallas DC to Avery Chen, Austin', '2 items from Reno DC to Avery Chen, Austin', '$0.00']) {
    await panel.getByText(text, { exact: true }).waitFor();
  }
  await panel.getByText(/^Not enough there: Insulated bottle 1L\./).waitFor();

  const lines = [line(daypack, 1, warehouse.dallas), line(bottle, 2, warehouse.reno)];
  const first = request(lines), expected = request(lines, { street: '99 Congress Ave' });
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), [first, first, expected]);

  const after = await submitOnce(session, panel, expected);
  assert.equal(reshipsOf(after).length, 2, 'one reship fulfillment order for each location');
  const byLocation = (rows) => rows.toSorted(([x], [y]) => x.localeCompare(y));
  assert.deepEqual(byLocation(reshipsOf(after).map((fo) => [fo.locationId, fo.lines.map((x) => [x.orderItemSummaryId, x.qty])])),
    byLocation([[warehouse.dallas, [[daypack, 1]]], [warehouse.reno, [[bottle, 2]]]]));
  assert.deepEqual(after.lines.filter((l) => [daypack, bottle].includes(l.id)).map((l) => l.toReship), [0, 0]);

  await page.getByText('2 reships are on their way to their warehouses.', { exact: true }).waitFor();
  assert.equal(await page.getByText('Reship fulfillment order', { exact: true }).count(), 2, 'the result names both new fulfillment orders');
  const targets = await page.getByRole('link', { name: 'Open it', exact: true }).evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  assert.deepEqual(targets.toSorted(), reshipsOf(after).map((fo) => `#/c/${account}/r/FulfillmentOrder/${fo.id}`).toSorted(), 'each link opens its own new fulfillment order');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const cards = reshipCards(page);
  await cards.nth(1).waitFor();
  assert.equal(await cards.count(), 2, 'both reships are listed');
  assert.equal(await cards.getByRole('button').count(), 0, 'a reship has no actions of its own');
  assert.equal(await reshipButton(card(page, shipped.number)).isDisabled(), true, 'everything that shipped is reshipped');
  for (const target of targets) {
    const replacement = reshipsOf(after).find((fo) => target.endsWith(`/${fo.id}`));
    await page.goto(new URL(target, page.url()).href);
    await page.getByRole('heading', { name: `Fulfillment order ${replacement.number}`, exact: true }).waitFor();
  }
  session.assertHealthy();
});

test('Partial reship sends the original order quantity and leaves the rest to reship', browser, async (t) => {
  const demo = createDemo({ now: T0, latency: false });
  // The third bottle is allocated to a second fulfillment. Keep the sample action handling
  // so the order refresh reflects the actual replacement and remaining reship quantity.
  const splitOrder = {
    async route(path, options) {
      const order = await demo.route(path, options);
      if (path !== `/api/cs/order/${shipped.id}`) return order;
      const bottleLine = order.lines.find((l) => l.id === bottle);
      Object.assign(bottleLine, { qty: 3, ordered: 3, allocated: 3, status: 'ALLOCATED', cancelable: 1 });
      const source = order.fulfillment.find((fo) => fo.id === shipped.fulfillmentId);
      const sourceLine = source.lines.find((l) => l.orderItemSummaryId === bottle);
      order.fulfillment.push({
        ...source, id: 'DFO000000000099', number: 'FO-00035999', status: 'Allocated', category: 'ACTIVATED',
        open: true, closed: false, locationId: warehouse.reno, location: 'Reno DC', total: bottleLine.unitPrice,
        lines: [{ ...sourceLine, id: 'DFL000000000990', qty: 1, original: 1 }],
      });
      return order;
    },
  };
  const session = await openFulfillment(t, 'reship-partial', { order: shipped.id, op: 'reship', demo: splitOrder });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  await howMany(panel, 'Insulated bottle 1L').fill('1');
  await fillShipping(panel);
  await previewWithConsent(panel);
  const expected = request([line(bottle, 1, warehouse.reno, 3)]);
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), [expected], 'one bottle requested, two shipped, three originally ordered');

  const after = await submitOnce(session, panel, expected);
  assert.deepEqual(reshipsOf(after).map((fo) => fo.lines.map((x) => [x.orderItemSummaryId, x.qty])), [[[bottle, 1]]]);
  assert.deepEqual(after.lines.filter((l) => [daypack, bottle].includes(l.id)).map((l) => [l.id, l.toReship]), [[daypack, 1], [bottle, 1]], 'one bottle and the daypack are still left to reship');
  await page.getByText(sent, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await reshipCards(page).first().waitFor();
  const refreshedPanel = await openPanel(session);
  await howMany(refreshedPanel, 'Insulated bottle 1L').fill('2');
  await message(refreshedPanel, 'At most 1 of Insulated bottle 1L can be reshipped.').waitFor();
  assert.equal(await primary(refreshedPanel).isDisabled(), true, 'only one of the shipped bottles can still be reshipped');
  session.assertHealthy();
});

test('Reship takes a bundle whole, with all its parts, at most as many as shipped', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-bundle', { order: kit.id, op: 'reship' });
  const { page, fixture } = session;
  const panel = await openActionPanel(session, kit.number, 'Reship');
  const quantity = howMany(panel, 'Summit camp kit');
  await quantity.waitFor();
  assert.equal(await panel.getByRole('textbox', { name: /Reship how many/ }).count(), 1, 'the parts have no quantity of their own');
  await panel.getByText('Reships with it: 1 Trailhead 2 tent, 1 Ember stove, 2 Fuel canister, 1 Trail guide, 1 Camp chair.', { exact: true }).waitFor();
  await quantity.fill('2');
  await message(panel, 'At most 1 of Summit camp kit can be reshipped.').waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true);
  await quantity.fill('1');
  await panel.getByRole('combobox', { name: 'Ship from', exact: true }).selectOption({ label: 'Columbus DC (Warehouse)' });
  await previewWithConsent(panel);
  await panel.getByText('7 items from Columbus DC to Avery Chen, Austin', { exact: true }).waitFor();
  await panel.getByText(/^Not enough there: Summit camp kit, Fuel canister\./).waitFor();

  const [preview] = actionBodies(fixture, 'reship.preview');
  assert.deepEqual(preview.lines.map((l) => [l.id, l.quantity, l.locationId]), kit.lines.map((l) => [l.orderItemSummaryId, l.quantity, warehouse.columbus]),
    'every line of the bundle goes, each with its own quantity');
  const after = await submitOnce(session, panel, { ...preview });
  assert.equal(reshipsOf(after).length, 1);
  assert.deepEqual(reshipsOf(after)[0].lines.map((x) => [x.orderItemSummaryId, x.qty]), kit.lines.map((l) => [l.orderItemSummaryId, l.quantity]));
  assert.equal(after.lines.filter((l) => kit.lines.some((k) => k.orderItemSummaryId === l.id)).every((l) => l.toReship === 0), true);
  await page.getByText(sent, { exact: true }).waitFor();
  const [replacement] = reshipsOf(after);
  assert.equal(await page.getByRole('link', { name: 'Open it', exact: true }).getAttribute('href'), `#/c/${account}/r/FulfillmentOrder/${replacement.id}`);
  session.assertHealthy();
});

test('Reship refused on submit changes nothing, refreshes the order and needs a new preview', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-submit-refused', { order: shipped.id, op: 'reship' });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  await howMany(panel, 'Ridge 28L daypack').fill('1');
  await previewWithConsent(panel);
  const refreshed = await submitRefused(session, panel, 'reship', shipped.id);
  assert.equal(reshipsOf(refreshed).length, 0, 'nothing was reshipped');
  assert.equal(refreshed.lines.find((l) => l.id === daypack).toReship, 1);

  await previewWithConsent(panel);
  await primary(panel).click();
  await page.getByText(sent, { exact: true }).waitFor();
  const [refused, retried] = actionBodies(fixture, 'reship.submit');
  assert.deepEqual(retried, refused, 'the retry sends the same submit');
  assert.deepEqual(retried, { ...actionBodies(fixture, 'reship.preview')[1], op: 'reship.submit', confirm: true });
  session.assertHealthy();
});

test('Reship sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-double-click', { order: shipped.id, op: 'reship' });
  const { page } = session;
  const panel = await openPanel(session);
  await howMany(panel, 'Ridge 28L daypack').fill('1');
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'reship', () => page.getByText(sent, { exact: true }).waitFor());
  session.assertHealthy();
});

test('Reship works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await openFulfillment(t, 'reship-spanish', { order: shipped.id, op: 'reship', query: '?lang=es', theme: 'slds-dark' });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = card(page, shipped.number).getByRole('button', { name: 'Reenviar', exact: true });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Reenviar', exact: true });
  const preview = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await preview.waitFor();
  const quantity = panel.getByRole('textbox', { name: /^Cuántas unidades de/ }).first();
  await quantity.focus();
  await page.keyboard.type('1');
  await preview.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  assert.deepEqual(actionBodies(fixture, 'reship.preview').map((b) => b.lines.map((l) => [l.id, l.quantity])), [[[daypack, 1]]]);
  await primary(panel).focus();
  await page.keyboard.press('Enter');
  await page.getByText(/^El reenvío va camino/).waitFor();
  assert.equal(submitCalls(fixture, 'reship').length, 1);
  session.assertHealthy();
});

test('Reship shows the stock check and a failed one without blocking the reship', browser, async (t) => {
  let stock;
  const session = await openFulfillment(t, 'reship-stock-failure', {
    order: shipped.id, op: 'reship',
    setup: ({ fixture }) => { stock = fixture.holdNext((call) => call.pathname === '/api/cs/availability'); },
  });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  await stock.started;
  await panel.getByText('Checking stock…', { exact: true }).first().waitFor();
  stock.release({ status: 503, json: { error: stockDown } });
  await panel.getByText(stockDown, { exact: true }).first().waitFor();
  await howMany(panel, 'Insulated bottle 1L').fill('1');
  await fillShipping(panel);
  await previewWithConsent(panel);
  const expected = request([line(bottle, 1, warehouse.reno, 2)]);
  assert.deepEqual(actionBodies(fixture, 'reship.preview'), [expected], 'a failed stock check does not stop the preview');

  const after = await submitOnce(session, panel, expected);
  assert.equal(submitCalls(fixture, 'reship').length, 1, 'nor the submit: one reship.submit reached the gate');
  assert.deepEqual(reshipsOf(after).map((fo) => fo.lines.map((x) => [x.orderItemSummaryId, x.qty])), [[[bottle, 1]]], 'the replacement fulfillment order is in the refreshed order');
  await page.getByText(sent, { exact: true }).waitFor();
  session.assertHealthy();
});
