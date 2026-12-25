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
import { actionBodies, assertPreviewInvalidated, browser, openFulfillment, previewWithConsent, rejectPreview, submitOnce, warehouse } from './fixture.mjs';

const order = 'DOS000000002073';
const kit = 'Summit camp kit';
const kitLines = [
  ['DOI000000002075', 1],
  ['DOI000000002076', 1],
  ['DOI000000002077', 1],
  ['DOI000000002078', 2],
  ['DOI000000002080', 1],
];
const request = (locationId) => ({
  op: 'focreate.preview',
  orderSummaryId: order,
  orderDeliveryGroupSummaryId: 'DDG000000002074',
  locationId,
  locationType: 'Warehouse',
  lines: kitLines.map(([id, quantity]) => ({ id, quantity, locationId, locationType: 'Warehouse' })),
});

function seedKitStock({ fixture }) {
  const stock = { 'NW-KIT1': 5, 'NW-3720': 5, 'NW-0730': 5, 'NW-0735': 10, 'NW-0100': 5, 'NW-0840': 5, 'NW-1180': 5 };
  const knownStock = Object.fromEntries(Object.entries(stock).map(([sku, qty]) => [sku, { known: true, qty }]));
  fixture.respondNext((call) => call.pathname === '/api/cs/availability', {
    status: 200,
    json: {
      available: true,
      dimension: 'availableToFulfill',
      byLocation: { [warehouse.dallas]: knownStock, [warehouse.columbus]: knownStock },
    },
  });
}

function assertKitAllocation(after) {
  assert.equal(after.fulfillment.length, 1);
  const [created] = after.fulfillment;
  assert.equal(created.status, 'Allocated');
  assert.equal(created.locationId, warehouse.columbus);
  assert.deepEqual(created.lines.map((line) => [line.orderItemSummaryId, line.qty]), kitLines);
  assert.equal(after.lines.find((line) => line.name === 'Trail guide').toFulfill, 1);
}

test('Fulfil allocates one whole kit from a chosen warehouse and refreshes the order', browser, async (t) => {
  const session = await openFulfillment(t, 'fulfillment-create', {
    order,
    op: 'focreate',
    setup: seedKitStock,
  });
  const { page, fixture } = session;
  await page.getByText('Not sent to a warehouse yet.', { exact: true }).waitFor();
  const fulfil = page.getByRole('toolbar', { name: 'Order actions' }).getByRole('button', { name: 'Fulfil', exact: true });
  await fulfil.click();
  const panel = page.getByRole('region', { name: 'Fulfil', exact: true });
  const quantity = panel.getByRole('textbox', { name: `Fulfil how many ${kit}` });
  const shipFrom = panel.getByRole('combobox', { name: 'Ship from', exact: true });
  await quantity.waitFor();
  assert.equal(await quantity.inputValue(), '2', 'only two full kits are eligible');
  assert.equal(await panel.getByRole('textbox', { name: /Fulfil how many/ }).count(), 2, 'only the kit and standalone tee are selectable');
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true);
  await quantity.fill('3');
  await panel.getByText('At most 2 of Summit camp kit can be sent to a warehouse.', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true);
  await quantity.fill('1');
  await panel.getByRole('textbox', { name: 'Fulfil how many Merino tee' }).fill('0');
  await panel.getByText(/Ships with it.*2 Fuel canister/).waitFor();
  await panel.getByText(/The Trail guide stays until the last Summit camp kit goes/).waitFor();

  const dallas = panel.locator('.stockgrid').getByRole('row').filter({ hasText: 'Dallas DC' });
  await dallas.getByText('Yes', { exact: true }).waitFor();
  const pick = dallas.getByRole('button', { name: 'Choose', exact: true });
  await pick.focus();
  await pick.press('Enter');
  assert.equal(await shipFrom.inputValue(), warehouse.dallas);
  assert.equal(await dallas.getByRole('button', { name: 'Chosen' }).evaluate((button) => button === document.activeElement), true);
  await rejectPreview(fixture, panel, 'focreate', 'Could not check allocation. Try again.');
  await previewWithConsent(panel);

  await shipFrom.selectOption(warehouse.columbus);
  await assertPreviewInvalidated(fixture, panel, 'focreate');
  await previewWithConsent(panel);
  const expected = request(warehouse.columbus);
  assert.deepEqual(actionBodies(fixture, 'focreate.preview'), [request(warehouse.dallas), request(warehouse.dallas), expected]);
  const after = await submitOnce(session, panel, expected);
  assertKitAllocation(after);

  await page.getByText('The fulfillment order is made.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('.ov-fos').getByRole('listitem').filter({ hasText: /Allocated.*Columbus DC/ }).waitFor();
  await fulfil.click();
  assert.equal(await quantity.inputValue(), '1', 'the already allocated kit no longer counts toward the eligible quantity');
  session.assertHealthy();
});
