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
import { actionBodies, agreement, allocated, assertPreviewInvalidated, browser, card, openActionPanel, openFulfillment, primary, submitCalls, previewWithConsent, rejectPreview, shipped, submitOnce, submitRefused, assertSingleSubmit, variantOrder } from './fixture.mjs';

const lines = [
  { id: allocated.lines[0].id, orderItemSummaryId: allocated.lines[0].orderItemSummaryId, productId: 'DP0020000000000', quantity: 1 },
  { id: allocated.lines[1].id, orderItemSummaryId: allocated.lines[1].orderItemSummaryId, productId: 'DP0090000000000', quantity: 1 },
];
const request = (shipment) => ({
  op: 'fofulfil.preview',
  fulfillmentOrderId: allocated.fulfillmentId,
  orderSummaryId: allocated.id,
  lines,
  shipment,
});
const trackingLink = 'https://www.ups.com/track?tracknum=1Z999AA';
const shipment = (trackingNumber = '1Z999AA', carrier = 'UPS', trackingUrl = trackingLink, expectedDelivery = '2026-12-20') =>
  ({ trackingNumber, carrier, trackingUrl, expectedDelivery });

const openPanel = (session) => openActionPanel(session, allocated.number, 'Mark fulfilled');
const trackingBox = (scope) => scope.getByRole('textbox', { name: 'Tracking number (optional)', exact: true });
const shipmentLink = (page) => page.getByRole('link', { name: 'Open the shipment', exact: true });
const markFulfilled = (scope) => scope.getByRole('button', { name: 'Mark fulfilled', exact: true });
const done = 'Marked fulfilled. The org’s invoicing charges the order’s payment for it.';
const reason = 'Only a fulfillment order a warehouse has, with items still on it, can be marked fulfilled here. A store pickup closes at the store.';

async function fillShipment(panel, { tracking, carrier, link, day }) {
  await trackingBox(panel).fill(tracking);
  await panel.getByRole('combobox', { name: 'Carrier', exact: true }).selectOption(carrier);
  await panel.getByRole('textbox', { name: 'Tracking link (optional)', exact: true }).fill(link);
  await panel.getByLabel('Expected delivery', { exact: true }).fill(day);
}

test('Mark fulfilled is offered on an allocated fulfillment order a warehouse has, with items left on it', browser, async (t) => {
  const open = await openFulfillment(t, 'fulfill-eligible', { order: allocated.id, op: 'fofulfil' });
  await card(open.page, allocated.number).getByText('Allocated', { exact: true }).waitFor();
  assert.equal(await markFulfilled(card(open.page, allocated.number)).isEnabled(), true, 'an allocated warehouse order can be marked fulfilled');
  open.assertHealthy();
});

test('Mark fulfilled leaves a closed fulfillment order to Reship and says why a direct link opens nothing', browser, async (t) => {
  const closed = await openFulfillment(t, 'fulfill-closed', { order: shipped.id, op: 'fofulfil', suffix: `/fofulfil/${shipped.fulfillmentId}` });
  await closed.page.getByText(reason, { exact: true }).waitFor();
  assert.equal(await markFulfilled(card(closed.page, shipped.number)).count(), 0);
  assert.equal(await card(closed.page, shipped.number).getByRole('button', { name: 'Reship', exact: true }).count(), 1);
  assert.equal(await closed.page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
  assert.equal(await trackingBox(closed.page).count(), 0);
  assert.deepEqual(actionBodies(closed.fixture, 'fofulfil.preview'), []);
  closed.assertHealthy();
});

for (const [index, [name, edit]] of [
  ['a store pickup, which closes at the store', (fo) => { fo.type = 'Store Pickup'; }],
  ['a draft fulfillment order no warehouse has', (fo) => { fo.category = 'DRAFT'; fo.status = 'Draft'; }],
  ['a fulfillment order with nothing left on it', (fo) => { for (const line of fo.lines) line.qty = 0; }],
].entries()) {
  test(`Mark fulfilled is refused for ${name}`, browser, async (t) => {
    const json = await variantOrder(allocated.id, (order) => edit(order.fulfillment[0]));
    const { page, fixture, assertHealthy } = await openFulfillment(t, `fulfill-refused-${index}`, {
      order: allocated.id, op: 'fofulfil', suffix: `/fofulfil/${allocated.fulfillmentId}`,
      setup: ({ fixture: f }) => f.respondAlways(`/api/cs/order/${allocated.id}`, { status: 200, json }),
    });
    await page.getByText(reason, { exact: true }).waitFor();
    const button = markFulfilled(card(page, allocated.number));
    assert.equal(await button.isDisabled(), true, 'the card keeps the button but turns it off');
    assert.equal(await button.getAttribute('title'), reason, 'and says why');
    assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).count(), 0);
    assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), []);
    assert.deepEqual(actionBodies(fixture, 'fofulfil.submit'), []);
    assertHealthy();
  });
}

// What a successful Mark fulfilled with a shipment leaves: the order read again, the result, and the card.
async function assertFulfilledWithShipment({ page }, after, { shipment: sent }) {
  const [fulfillment] = after.fulfillment;
  assert.equal(fulfillment.id, allocated.fulfillmentId);
  assert.equal(fulfillment.status, 'Fulfilled');
  assert.deepEqual([fulfillment.open, fulfillment.closed], [false, true]);
  assert.deepEqual(after.lines.map((line) => [line.id, line.status, line.fulfilled]), [
    [allocated.lines[0].orderItemSummaryId, 'FULFILLED', 1],
    [allocated.lines[1].orderItemSummaryId, 'FULFILLED', 1],
  ]);

  await page.getByText(done, { exact: true }).waitFor();
  assert.match(await shipmentLink(page).getAttribute('href'), /\/Shipment\/DSH\d+$/);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await card(page, allocated.number).getByText('Fulfilled', { exact: true }).waitFor();
  assert.equal(await markFulfilled(card(page, allocated.number)).count(), 0, 'a fulfilled order is closed, so the button is gone');
  await page.locator('.ov-boxes').getByText(`${sent.carrier} ${sent.trackingNumber}`).waitFor();
}

test('Mark fulfilled checks the tracking link, previews the exact shipment and closes the order with it', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-shipment', { order: allocated.id, op: 'fofulfil' });
  const { fixture } = session;
  const panel = await openPanel(session);
  const preview = panel.getByRole('button', { name: 'Preview', exact: true });
  const sends = panel.locator('tbody').getByRole('row');
  assert.equal(await sends.count(), 2, 'it sends everything on the fulfillment order');
  for (const name of ['Trail runner', 'Headlamp 400']) {
    assert.equal(await sends.filter({ hasText: name }).getByRole('cell', { name: '1', exact: true }).count(), 1);
  }
  assert.equal(await panel.getByRole('checkbox', { name: 'Record the shipment', exact: true }).isChecked(), true);

  const link = panel.getByRole('textbox', { name: 'Tracking link (optional)', exact: true });
  await link.fill('ftp://track.example/1Z999AA');
  await panel.getByText('Use an HTTPS tracking link from UPS, FedEx, or USPS', { exact: true }).waitFor();
  assert.equal(await preview.isDisabled(), true, 'a link that is not https:// cannot be previewed');
  await link.fill('https://tracking.example.test/parcel');
  await panel.getByText('Use an HTTPS tracking link from UPS, FedEx, or USPS', { exact: true }).waitFor();
  assert.equal(await preview.isDisabled(), true, 'an unsupported carrier link cannot be previewed');
  await fillShipment(panel, { tracking: '1Z999AA', carrier: 'UPS', link: trackingLink, day: '2026-12-20' });
  assert.equal(await panel.getByText('Use an HTTPS tracking link from UPS, FedEx, or USPS', { exact: true }).count(), 0);
  assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), [], 'nothing was previewed while the input was invalid');

  await rejectPreview(fixture, panel, 'fofulfil', 'Could not check the fulfillment order. Try again.');
  await previewWithConsent(panel);
  await trackingBox(panel).fill('1Z999BB');
  await assertPreviewInvalidated(fixture, panel, 'fofulfil');
  await previewWithConsent(panel);
  for (const text of ['Allocated → Fulfilled', '2 items from Reno DC', 'UPS 1Z999BB', 'Dec 20, 2026']) {
    await panel.getByText(text, { exact: true }).waitFor();
  }
  await panel.getByText(/^\$212\.16/).waitFor();
  const expected = request(shipment('1Z999BB'));
  assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), [request(shipment('1Z999AA')), request(shipment('1Z999AA')), expected]);

  await assertFulfilledWithShipment(session, await submitOnce(session, panel, expected), expected);
  session.assertHealthy();
});

test('Mark fulfilled without a shipment sends none and records none', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-no-shipment', { order: allocated.id, op: 'fofulfil' });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  await panel.getByRole('checkbox', { name: 'Record the shipment', exact: true }).uncheck();
  assert.equal(await trackingBox(panel).count(), 0, 'the shipment fields go with the tick');
  await previewWithConsent(panel);
  await panel.getByText('No shipment recorded', { exact: true }).waitFor();
  const expected = request(null);
  assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), [expected]);

  const after = await submitOnce(session, panel, expected);
  assert.equal(after.fulfillment[0].status, 'Fulfilled');
  await page.getByText(done, { exact: true }).waitFor();
  assert.equal(await shipmentLink(page).count(), 0, 'no shipment was made');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await card(page, allocated.number).getByText('Fulfilled', { exact: true }).waitFor();
  await page.getByText('No shipments on record, so no tracking.', { exact: true }).waitFor();
  assert.equal(await page.locator('.ov-boxes').count(), 0, 'the refreshed order lists no shipment');
  session.assertHealthy();
});

test('Mark fulfilled refused on submit changes nothing, refreshes the order and needs a new preview', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-submit-refused', { order: allocated.id, op: 'fofulfil' });
  const { page, fixture } = session;
  const panel = await openPanel(session);
  await previewWithConsent(panel);
  const refreshed = await submitRefused(session, panel, 'fofulfil', allocated.id);
  assert.equal(refreshed.fulfillment[0].status, 'Allocated', 'nothing was marked fulfilled');
  assert.equal(submitCalls(fixture, 'fofulfil').length, 1);
  assert.equal(await card(page, allocated.number).getByText('Allocated', { exact: true }).count(), 1);

  await previewWithConsent(panel);
  const [first, second] = actionBodies(fixture, 'fofulfil.preview');
  assert.deepEqual(second, first, 'the retry previews the same request');
  await primary(panel).click();
  await shipmentLink(page).waitFor();
  const [refused, retried] = actionBodies(fixture, 'fofulfil.submit');
  assert.deepEqual(retried, refused, 'the retry sends the same submit');
  assert.deepEqual(retried, { ...second, op: 'fofulfil.submit', confirm: true });
  await card(page, allocated.number).getByText('Fulfilled', { exact: true }).waitFor();
  session.assertHealthy();
});

test('Mark fulfilled sends one submit however often Submit is clicked', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-double-click', { order: allocated.id, op: 'fofulfil' });
  const panel = await openPanel(session);
  await previewWithConsent(panel);
  await assertSingleSubmit(session, panel, 'fofulfil', () => shipmentLink(session.page).waitFor());
  session.assertHealthy();
});

test('Mark fulfilled works from the keyboard, in Spanish and the dark theme', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-spanish', { order: allocated.id, op: 'fofulfil', query: '?lang=es', theme: 'slds-dark' });
  const { page, fixture } = session;
  assert.equal(await page.locator('html').getAttribute('lang'), 'es');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'slds-dark');
  const open = card(page, allocated.number).getByRole('button', { name: 'Marcar como preparada', exact: true });
  await open.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Marcar como preparada', exact: true });
  const preview = panel.getByRole('button', { name: 'Vista previa', exact: true });
  await preview.waitFor();
  await panel.getByRole('textbox', { name: 'Número de seguimiento (opcional)', exact: true }).fill('1Z999ES');
  await panel.getByRole('combobox', { name: 'Transportista', exact: true }).selectOption('FedEx');
  await preview.focus();
  await page.keyboard.press('Enter');
  const agree = agreement(panel);
  await agree.waitFor();
  await agree.focus();
  await page.keyboard.press('Space');
  assert.equal(await agree.isChecked(), true);
  assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), [request({ trackingNumber: '1Z999ES', carrier: 'FedEx', trackingUrl: '', expectedDelivery: '' })]);
  await panel.getByText('FedEx 1Z999ES', { exact: true }).waitFor();
  const submit = primary(panel);
  await submit.focus();
  await page.keyboard.press('Enter');
  await page.getByText('Marcada como preparada. La facturación de la organización la cobra con el pago del pedido.', { exact: true }).waitFor();
  assert.equal(submitCalls(fixture, 'fofulfil').length, 1);
  session.assertHealthy();
});

test('Mark fulfilled leaves a shipment that opens with its carrier, tracking, link and items', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfill-shipment-record', { order: allocated.id, op: 'fofulfil' });
  const { page } = session;
  const panel = await openPanel(session);
  await fillShipment(panel, { tracking: '1Z999AA', carrier: 'UPS', link: trackingLink, day: '2026-12-20' });
  await previewWithConsent(panel);
  await submitOnce(session, panel, request(shipment()));

  const open = shipmentLink(page);
  const href = await open.getAttribute('href');
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/cs/record/Shipment/${href.split('/').at(-1)}` && r.ok());
  await open.press('Enter');
  const record = await (await response).json();
  assert.equal(record.status, 'Shipped');
  assert.equal(record.fields.find((field) => field.label === 'Expected delivery').value, '2026-12-20');
  assert.deepEqual(record.related.find((list) => list.key === 'items').rows.map((item) => [item.title, item.qty]), [['Trail runner', 1], ['Headlamp 400', 1]]);
  await page.getByRole('heading', { name: `Shipment ${record.title}`, exact: true }).waitFor();
  await page.getByText('1Z999AA', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: /Track it/ }).getAttribute('href'), trackingLink);
  session.assertHealthy();
});

test('Mark fulfilled waits for the order, and without a carrier list offers no shipment fields', browser, async (t) => {
  const order = await variantOrder(allocated.id, (o) => { delete o.carriers; });
  let loading;
  const session = await openFulfillment(t, 'fulfill-no-carriers', {
    order: allocated.id, op: 'fofulfil',
    setup: ({ fixture }) => { loading = fixture.holdNext(`/api/cs/order/${allocated.id}`); },
  });
  const { page, fixture } = session;
  await loading.started;
  const skeleton = page.locator('#work .sk').first();
  await skeleton.waitFor();
  assert.equal(await card(page, allocated.number).count(), 0, 'the page shows its loading placeholder, not the fulfillment orders');
  assert.equal(await markFulfilled(page).count(), 0, 'nothing is offered while the order loads');
  loading.release({ status: 200, json: order });
  await skeleton.waitFor({ state: 'detached' });
  const panel = await openPanel(session);
  assert.equal(await panel.getByRole('checkbox').count(), 0);
  assert.equal(await panel.getByRole('textbox').count(), 0);
  await previewWithConsent(panel);
  await panel.getByText('No shipment recorded', { exact: true }).waitFor();
  const expected = request(null);
  assert.deepEqual(actionBodies(fixture, 'fofulfil.preview'), [expected]);
  await submitOnce(session, panel, expected);
  assert.equal(await shipmentLink(page).count(), 0);
  session.assertHealthy();
});
