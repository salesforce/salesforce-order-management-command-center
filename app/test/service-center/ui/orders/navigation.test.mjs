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
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { openNavigationSession, goOrder, assertReadOnly, CUSTOMER, ORDERS } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';
const options = { skip, timeout: 60000 };

test('Service navigation: order list opens details with items ship-to money and eligible actions', options, async () => {
  const s = await openNavigationSession(pw, 'service-order-details', { order: ORDERS.allocated });
  try {
    const { page } = s;
    await goOrder(s, { order: ORDERS.allocated, number: '00035793' });
    const work = page.locator('#work');
    for (const text of ['Trail runner', 'Headlamp 400', '2-Day Express', 'Reno DC', '$212.16', '$14.99', '$16.18', 'Visa - 4242'])
      await work.getByText(text, { exact: false }).first().waitFor();
    const toolbar = page.getByRole('toolbar', { name: 'Order actions' });
    for (const name of ['Cancel items', 'Adjust price']) assert.equal(await toolbar.getByRole('button', { name, exact: true }).isEnabled(), true);
    assert.equal(await toolbar.getByRole('button', { name: 'Return items', exact: true }).count(), 0, 'unshipped items cannot be returned');
    await page.getByRole('button', { name: /Back to/ }).first().click();
    await page.waitForURL((url) => url.hash === `#/c/${CUSTOMER}`);
    // Follow the customer page's Orders tab and use a keyboard to open the order card.
    await page.locator(`a[href="#/c/${CUSTOMER}/orders"]`).click();
    const card = page.locator('.ocard').filter({ hasText: '00035793' });
    await card.waitFor(); await card.press('Enter');
    await page.getByRole('heading', { name: 'Order 00035793', exact: true }).waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service navigation: bundle details keep the parent parts quantities and included prices together', options, async () => {
  const s = await openNavigationSession(pw, 'service-order-bundle', { order: ORDERS.bundle });
  try {
    await goOrder(s, { order: ORDERS.bundle, number: '00035772' });
    const { page } = s;
    await page.locator('.ov-line.ov-part').first().waitFor();
    assert.ok(await page.locator('.ov-line.ov-part').count() >= 2);
    await page.getByText('Included', { exact: false }).first().waitFor();
    const item = page.locator('.ov-line').filter({ has: page.locator('a[href*="/r/OrderItemSummary/"]') }).first();
    const link = item.locator('a[href*="/r/OrderItemSummary/"]').first();
    assert.match(await link.getAttribute('href'), /^#\/c\/DACC00000000001\/r\/OrderItemSummary\/DOI/);
    await page.locator('.ov-kit').getByText(/total/i).waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service navigation: large orders page and search by name SKU and code without losing rows', options, async () => {
  const sample = await createDemo({ now: T0, latency: false }).route(`/api/cs/order/${ORDERS.large}`);
  Object.assign(sample.lines[0], { name: 'Navigation search item', sku: 'NAV-SKU-ALPHA', code: 'NAV-CODE-BETA' });
  const s = await openNavigationSession(pw, 'service-large-order', { account: 'DACC00000000005', order: ORDERS.large,
    setup: ({ fixture }) => fixture.respondNext(`/api/cs/order/${ORDERS.large}`, { status: 200, json: sample }) });
  try {
    const { page } = s;
    const search = page.getByRole('searchbox', { name: 'Find in this order' });
    await search.waitFor();
    const rows = page.locator('.tablecard:not(.ov-rel) > table.lines tbody tr'), pager = page.getByRole('navigation', { name: 'Pages of lines', exact: true });
    assert.equal(await rows.count(), 100);
    assert.match(await pager.innerText(), /1[–−-]100.*2,000/s);
    assert.equal(await pager.getByRole('button', { name: '« First', exact: true }).isDisabled(), true);
    const first = await rows.first().innerText();
    const firstLink = rows.first().locator('a');
    const product = await firstLink.innerText();
    assert.equal(product, 'Navigation search item');
    await pager.getByRole('button', { name: 'Next ›', exact: true }).click();
    assert.notEqual(await rows.first().innerText(), first);
    await pager.getByRole('button', { name: 'Last »', exact: true }).click();
    assert.equal(await pager.getByRole('button', { name: 'Next ›', exact: true }).isDisabled(), true);
    await pager.getByRole('button', { name: '« First', exact: true }).click();
    assert.equal(await rows.first().innerText(), first);
    for (const query of [product, 'NAV-SKU-ALPHA', 'NAV-CODE-BETA']) {
      await search.fill(query);
      await rows.getByRole('link', { name: product, exact: true }).waitFor();
      assert.equal(await rows.count(), 1);
    }
    await search.fill('definitely-no-matching-product');
    await rows.getByText(/No .*match/i).waitFor();
    assert.equal(await pager.count(), 0);
    await search.fill('');
    await pager.waitFor(); assert.equal(await rows.count(), 100);
    assert.equal(await rows.first().innerText(), first);
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service navigation: delayed order reads show loading and errors recover on a later visit', options, async () => {
  let held;
  const s = await openNavigationSession(pw, 'service-order-failure', { order: ORDERS.allocated, setup: ({ fixture }) => { held = fixture.holdNext(`/api/cs/order/${ORDERS.allocated}`); } });
  try {
    const { page } = s;
    await held.started; await page.locator('#work .sk').first().waitFor();
    held.release({ status: 503, json: { error: 'Order temporarily unavailable' } });
    await page.locator('#work .err').filter({ hasText: 'Order temporarily unavailable' }).waitFor();
    await goOrder(s);
    await goOrder(s, { order: ORDERS.allocated, number: '00035793' });
    assert.equal(await page.locator('#work .err').count(), 0);
    assertReadOnly(s);
  } finally { await s.close(); }
});
