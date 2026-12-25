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
import { actionBodies, allocated, assertPreviewInvalidated, browser, openFulfillment, previewWithConsent, rejectPreview, submitOnce, warehouse } from './fixture.mjs';

const request = (locationId, lines = [allocated.lines[0]]) => ({
  op: 'fomove.preview',
  fulfillmentOrderId: allocated.fulfillmentId,
  orderSummaryId: allocated.id,
  orderDeliveryGroupSummaryId: allocated.group,
  fromLocationId: warehouse.reno,
  locationId,
  locationType: 'Warehouse',
  lines: lines.map((line) => ({ ...line, locationId, locationType: 'Warehouse' })),
});

async function releaseUpdatedStock(stock) {
  const stockRequest = new URL((await stock.started).path, 'http://fixture.invalid');
  assert.equal(stockRequest.searchParams.get('store'), 'D0ZE00000000001');
  assert.deepEqual(new Set(stockRequest.searchParams.get('skus').split(',')), new Set(['NW-2210', 'NW-0711']));
  stock.release({
    status: 200,
    json: {
      available: true,
      dimension: 'availableToFulfill',
      unknown: ['D13100000000004'],
      byLocation: {
        [warehouse.dallas]: { 'NW-2210': { known: true, qty: 0 }, 'NW-0711': { known: true, qty: 2 } },
        [warehouse.columbus]: { 'NW-2210': { known: true, qty: 4 }, 'NW-0711': { known: true, qty: 3 } },
      },
    },
  });
}

function assertMovedAllocation(after) {
  assert.equal(after.fulfillment.length, 2);
  const [original, moved] = after.fulfillment;
  assert.equal(original.id, allocated.fulfillmentId);
  assert.equal(original.locationId, warehouse.reno);
  assert.deepEqual(original.lines.filter((line) => line.qty > 0).map((line) => [line.id, line.qty]), [[allocated.lines[1].id, 1]]);
  assert.equal(moved.status, 'Allocated');
  assert.equal(moved.locationId, warehouse.columbus);
  assert.deepEqual(moved.lines.map((line) => [line.orderItemSummaryId, line.qty]), [[allocated.lines[0].orderItemSummaryId, 1]]);
}

test('Move keeps a selected destination when a late stock response arrives and moves only what was approved', browser, async (t) => {
  let stock;
  const session = await openFulfillment(t, 'fulfillment-move', {
    order: allocated.id,
    op: 'fomove',
    setup: ({ fixture }) => { stock = fixture.holdNext((call) => call.pathname === '/api/cs/availability'); },
  });
  const { page, fixture } = session;
  const source = page.locator('.ov-fos').getByRole('listitem').filter({ hasText: allocated.number });
  await source.getByRole('button', { name: 'Move', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Move', exact: true });
  const destination = panel.getByRole('combobox', { name: 'Move to', exact: true });
  await panel.getByText('Checking stock…', { exact: true }).waitFor();
  assert.equal(await destination.getByRole('option', { name: /Reno DC/ }).count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Preview', exact: true }).isDisabled(), true);
  await destination.selectOption(warehouse.dallas);

  await releaseUpdatedStock(stock);
  const grid = panel.locator('.stockgrid');
  await grid.getByText('Short: Trail runner', { exact: true }).waitFor();
  await grid.getByText('Not in Omnichannel Inventory', { exact: true }).waitFor();
  assert.equal(await destination.inputValue(), warehouse.dallas, 'availability does not replace the destination');
  await grid.getByRole('row').filter({ hasText: 'Dallas DC' }).getByRole('button', { name: 'Chosen' }).waitFor();
  await rejectPreview(fixture, panel, 'fomove', 'Availability changed at Dallas DC. Check the destination.');
  assert.equal(await destination.inputValue(), warehouse.dallas);

  const columbus = grid.getByRole('row').filter({ hasText: 'Columbus DC' });
  await columbus.getByText('Yes', { exact: true }).waitFor();
  await columbus.getByRole('button', { name: 'Choose', exact: true }).click();
  await previewWithConsent(panel);
  await panel.getByRole('textbox', { name: 'Move how many Headlamp 400' }).fill('0');
  await assertPreviewInvalidated(fixture, panel, 'fomove');
  await previewWithConsent(panel);
  const expected = request(warehouse.columbus);
  assert.deepEqual(actionBodies(fixture, 'fomove.preview'), [
    request(warehouse.dallas, allocated.lines),
    request(warehouse.columbus, allocated.lines),
    expected,
  ]);

  const after = await submitOnce(session, panel, expected);
  assertMovedAllocation(after);

  await page.getByText('Moved.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await source.getByText(/Reno DC.*Headlamp 400/).waitFor();
  await page.locator('.ov-fos').getByRole('listitem').filter({ hasText: /Allocated.*Columbus DC.*Trail runner/ }).waitFor();
  session.assertHealthy();
});
