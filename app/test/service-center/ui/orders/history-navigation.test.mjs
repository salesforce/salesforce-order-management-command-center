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
import { openNavigationSession, goOrder, assertReadOnly, ORDERS } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';
const options = { skip, timeout: 60000 };
const historyPath = `/api/order/${ORDERS.delivered}/history`;
const event = (id, start, extra = {}) => ({ id, obj: null, lane: 'money', ref: id, title: id, status: 'Processed', tone: 'done', start, end: start, products: [], rel: [], amount: null, ...extra });
function board() {
  return { order: { Id: ORDERS.delivered }, products: [{ key: 'shell', name: 'Rain shell', qty: 1, price: 100 }, { key: 'bottle', name: 'Water bottle', qty: 1, price: 20 }], events: [
    event('Placed before midnight', '2026-10-25T23:59:00Z', { lane: 'order' }),
    event('Shell shipment', '2026-10-26T00:00:00Z', { lane: 'ship', obj: 'Shipment', id: 'DSH000000000003', products: [{ key: 'shell', qty: 1 }], rel: ['Bottle refund'] }),
    event('Bottle refund', '2026-10-26T12:00:00Z', { products: [{ key: 'bottle', qty: 1 }], amount: -20, rel: ['DSH000000000003'] }),
    event('Boundary at next midnight', '2026-10-27T00:00:00Z', { lane: 'change', products: [{ key: 'shell', qty: 1 }] }),
  ] };
}

test('Service history navigation: product filters keyboard selection related highlights and record links', options, async () => {
  const s = await openNavigationSession(pw, 'service-history-interaction', { view: 'activity', setup: ({ fixture }) => fixture.respondNext(historyPath, { status: 200, json: board() }) });
  try {
    const { page } = s;
    await page.locator('.hx-ev').first().waitFor();
    assert.equal(await page.locator('.hx-ev').count(), 4);
    const products = page.locator('.hx-pf');
    await products.getByRole('button', { name: /Rain shell/ }).click();
    assert.equal(await page.locator('.hx-ev').count(), 3, 'the order event remains visible with one product');
    assert.equal(await page.locator('.hx-ev').filter({ hasText: 'Bottle refund' }).count(), 0);
    const shipment = page.locator('.hx-ev').filter({ hasText: 'Shell shipment' });
    await shipment.focus(); await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'Timeline', selected: true }).waitFor();
    await page.locator('.hx-box.sel').waitFor();
    assert.equal(await page.locator('.hx-box.rel').count(), 1);
    assert.equal(await page.locator('.hx-box.dim').count(), 1);
    await page.locator('.hx-rel').getByRole('button', { name: /Bottle refund/ }).click();
    await page.locator('.hx-det').getByText('−$20.00', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Clear selection' }).click();
    assert.equal(await page.locator('.hx-det').count(), 0);
    await products.getByRole('button', { name: 'All products', exact: true }).click();
    assert.equal(await page.locator('.hx-box.dim').count(), 0);
    await page.locator('.hx-box').filter({ hasText: 'Shell shipment' }).click();
    await page.getByRole('link', { name: 'Open shipment', exact: true }).click();
    await page.getByRole('heading', { name: 'Shipment SH-00035786', exact: true }).waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service history navigation: daily zoom includes midnight boundaries and resets the whole order', options, async () => {
  const s = await openNavigationSession(pw, 'service-history-zoom', { view: 'timeline', setup: ({ fixture }) => fixture.respondNext(historyPath, { status: 200, json: board() }) });
  try {
    const { page } = s;
    const zoom = page.getByRole('group', { name: /Zoom/ });
    await zoom.waitFor();
    assert.equal(await page.locator('.hx-box').count(), 4);
    await zoom.getByRole('button', { name: 'Mon 26', exact: true }).click();
    assert.equal(await zoom.getByRole('button', { name: 'Mon 26', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.hx-box').filter({ hasText: 'Placed before midnight' }).count(), 0);
    await page.locator('.hx-box').filter({ hasText: 'Shell shipment' }).waitFor();
    for (const box of await page.locator('.hx-box').all()) {
      const style = await box.getAttribute('style'); assert.doesNotMatch(style, /NaN|Infinity/);
    }
    await zoom.getByRole('button', { name: 'Whole order', exact: true }).click();
    assert.equal(await page.locator('.hx-box').count(), 4);
    await page.getByRole('tab', { name: 'Activity', exact: true }).click();
    await page.locator('.hx-act').waitFor();
    assert.equal(await page.locator('.hx-day').count(), 3, 'events on either side of midnight belong to different dates');
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service history navigation: a failure stays local until the agent explicitly retries', options, async () => {
  let held;
  const s = await openNavigationSession(pw, 'service-history-failure', { view: 'activity', setup: ({ fixture }) => { held = fixture.holdNext(historyPath); } });
  try {
    const { page } = s;
    await held.started;
    await page.getByText('Putting the order history together…', { exact: true }).waitFor();
    held.release({ status: 503, json: { error: 'History temporarily unavailable' } });
    await page.locator('#work .err').filter({ hasText: 'History temporarily unavailable' }).waitFor();
    assert.equal(s.fixture.calls.filter((call) => call.path === historyPath).length, 1);
    s.fixture.respondNext(historyPath, { status: 200, json: { order: { Id: ORDERS.delivered }, products: [], events: [] } });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByText('No records on this order yet.').waitFor();
    assert.equal(s.fixture.calls.filter((call) => call.path === historyPath).length, 2);
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service history navigation: changing orders while history is pending keeps the newest screen', options, async () => {
  let held;
  const s = await openNavigationSession(pw, 'service-history-stale', { view: 'activity', setup: ({ fixture }) => { held = fixture.holdNext(historyPath); } });
  try {
    await held.started;
    await goOrder(s, { order: ORDERS.allocated, number: '00035793', view: 'activity' });
    await s.page.locator('.hx-act').waitFor();
    const oldResponse = s.page.waitForResponse((r) => r.url().endsWith(historyPath));
    held.release({ status: 200, json: board() });
    await (await oldResponse).finished();
    await s.page.clock.runFor(30);
    await s.page.getByRole('heading', { name: 'Order 00035793', exact: true }).waitFor();
    assert.equal(await s.page.locator('.hx-ev').filter({ hasText: 'Placed before midnight' }).count(), 0);
    assertReadOnly(s);
  } finally { await s.close(); }
});

// Submit only the existing sample cancellation flow to prove its history cache is invalidated.
test('Service history navigation: completing an order change refreshes cached Activity', options, async () => {
  const s = await openNavigationSession(pw, 'service-history-refresh', { order: ORDERS.allocated, view: 'activity', operations: ['cancel.preview', 'cancel.submit'] });
  try {
    const { page } = s;
    await page.locator('.hx-act').waitFor();
    assert.equal(await page.locator('.hx-ev').filter({ hasText: 'Items cancelled' }).count(), 0);
    await page.getByRole('tab', { name: /^Details/ }).click();
    await page.getByRole('toolbar', { name: 'Order actions' }).getByRole('button', { name: 'Cancel items', exact: true }).click();
    await page.locator('input[data-key^="c:"]').first().fill('1');
    await page.getByRole('combobox', { name: 'Reason', exact: true }).selectOption('Other');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.locator('.pv-agree input').check();
    await page.locator('.pv-foot button.primary').click();
    await page.getByRole('button', { name: 'Done', exact: true }).waitFor();
    await page.getByRole('tab', { name: 'Activity', exact: true }).click();
    await page.locator('.hx-ev').filter({ hasText: 'Items cancelled' }).waitFor();
    assert.equal(s.fixture.calls.filter((c) => c.body?.op === 'cancel.submit').length, 1);
    assert.equal(s.fixture.calls.filter((c) => c.pathname === `/api/order/${ORDERS.allocated}/history`).length, 2);
    s.assertHealthy();
  } finally { await s.close(); }
});
