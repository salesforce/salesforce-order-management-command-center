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
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { createDemo } from '../../../../public/service-center/demo.js';
import { OPEN } from '../../../../public/service-center/routes.js';
import { openNavigationSession, goRecord, goOrder, followLink, assertReadOnly, CUSTOMER, ORDERS } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';
const options = { skip, timeout: 60000 };
// Real sample records cover each available family; two read-only response fixtures cover types with no initial sample record.
const targets = [
  ['OrderItemSummary', 'DOI000000000015'], ['FulfillmentOrder', 'DFO000000000002'], ['Shipment', 'DSH000000000003'],
  ['ReturnOrder', 'DRO000000000030'], ['Case', 'DCS000000000001'], ['ProcessException', 'DPE000000009101'],
  ['OrderPaymentSummary', 'DOP000000000001'], ['PaymentAuthorization', 'DPA000000000001'], ['Payment', 'DPY000000000003'],
  ['Invoice', 'DIN000000000003'], ['Refund', 'DRF000000000006'], ['CreditMemo', 'DCM000000000070'],
];

test('Service record navigation: every supported record type opens with its customer and breadcrumbs', options, async () => {
  const demo = createDemo({ now: T0, latency: false }), visited = new Set(['Account', 'OrderSummary']);
  const s = await openNavigationSession(pw, 'service-record-types');
  try {
    await goOrder(s);
    for (const [obj, id] of targets) {
      const data = await demo.route(`/api/cs/record/${obj}/${id}`);
      await goRecord(s, data);
      const current = s.page.locator('.crumbs [aria-current="page"]');
      assert.equal(await current.innerText(), `${data.label} ${data.title}`);
      assert.ok(await s.page.locator(`.crumbs a[href="#/c/${data.accountId}"]`).count());
      if (data.order) assert.ok(await s.page.locator(`.crumbs a[href$="/o/${data.order.id}"]`).count());
      visited.add(obj);
    }
    for (const [obj, label] of [['OrderItemSummaryChange', 'Order change'], ['PaymentCredit', 'Payment credit']]) {
      const data = { obj, id: 'DTST00000000001', accountId: CUSTOMER, label, title: 'READ-001', status: 'Processed', fields: [{ label: 'Amount', kind: 'money', value: 12.5 }], related: [], order: { id: ORDERS.delivered, number: '00035786' } };
      s.fixture.respondNext(`/api/cs/record/${obj}/${data.id}`, { status: 200, json: data });
      await goRecord(s, data); await s.page.locator('.rf').getByText('$12.50', { exact: true }).waitFor(); visited.add(obj);
    }
    const account = await demo.route(`/api/cs/record/Account/${CUSTOMER}`);
    await s.page.evaluate((hash) => { location.hash = hash; }, `#/c/${CUSTOMER}/r/Account/${CUSTOMER}`);
    await s.page.getByRole('heading', { name: 'All records for Avery Chen', exact: true }).waitFor();
    const orderLink = s.page.locator('.rl-list a').filter({ hasText: '00035800' }).first();
    await followLink(s.page, orderLink);
    await s.page.getByRole('heading', { name: 'Order 00035800', exact: true }).waitFor();
    assert.equal(account.obj, 'Account');
    assert.deepEqual([...visited].sort(), [...OPEN].sort(), 'new supported types must gain navigation coverage');
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service record navigation: related lists field links and breadcrumbs work with mouse and keyboard', options, async () => {
  const s = await openNavigationSession(pw, 'service-record-chain');
  try {
    const { page } = s;
    await goOrder(s);
    const shipments = page.locator('.ov-rel');
    await followLink(page, shipments.getByRole('link', { name: 'SH-00035786', exact: true }), { keyboard: true });
    await page.getByRole('heading', { name: 'Shipment SH-00035786', exact: true }).waitFor();
    assert.equal(await page.locator('#work').evaluate((el) => document.activeElement === el), true, 'new screens focus the work area');
    await followLink(page, page.locator('.rf').getByRole('link', { name: 'FO-00035786', exact: true }));
    await page.getByRole('heading', { name: 'Fulfillment order FO-00035786', exact: true }).waitFor();
    await followLink(page, page.locator('.rl-list a[href*="/r/OrderItemSummary/"]').first(), { keyboard: true });
    await page.locator('.rec-page h2').waitFor();
    await followLink(page, page.locator('.crumbs a[href$="/o/DOS000000000012"]'));
    await page.getByRole('heading', { name: 'Order 00035786', exact: true }).waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service record navigation: approved bundle item links open without a fulfillment order', options, async () => {
  const s = await openNavigationSession(pw, 'service-record-approved-bundle', { order: ORDERS.bundle });
  try {
    const { page } = s;
    await goOrder(s, { order: ORDERS.bundle, number: '00035772' });
    const hrefs = await page.locator(`a[href^="#/c/${CUSTOMER}/r/OrderItemSummary/"]`).evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    assert.deepEqual(hrefs.sort(), [
      '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002075', '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002076',
      '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002077', '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002078',
      '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002079', '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002080',
      '#/c/DACC00000000001/r/OrderItemSummary/DOI000000002081',
    ]);
    for (const href of hrefs) {
      await page.evaluate((hash) => { location.hash = hash; }, href);
      await page.waitForURL((url) => url.hash === href);
      await page.locator('.rec-page').waitFor();
      await page.locator('.rf').first().waitFor();
      await goOrder(s, { order: ORDERS.bundle, number: '00035772' });
    }
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service record navigation: absent and failed lists remain readable and unsafe content stays text', options, async () => {
  const demo = createDemo({ now: T0, latency: false });
  const data = await demo.route('/api/cs/record/Shipment/DSH000000000003');
  const unsafe = '<img src=x onerror="window.navigationInjected=true">';
  data.title = unsafe;
  data.fields = [{ label: 'Unsafe URL', kind: 'url', value: 'javascript:window.navigationInjected=true' },
    { label: 'Unrecognized carrier', kind: 'url', value: 'https://tracking.example.test/parcel' },
    { label: 'Tracking', kind: 'url', value: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400' }, { label: 'Note', kind: 'text', value: unsafe }];
  data.related = [{ key: 'missing', label: 'Unavailable optional list' }, { key: 'empty', label: 'Returns', rows: [] },
    { key: 'failed', label: 'Invoices', error: 'Not permitted' }, { key: 'items', label: 'Items', rows: [{ title: unsafe, sub: [unsafe], open: { obj: 'OrderItemSummary', id: 'DOI000000000015' }, qty: 1 }], more: true }];
  const orderPath = `/api/cs/order/${ORDERS.delivered}`;
  let heldOrder;
  const s = await openNavigationSession(pw, 'service-record-safe', { setup: ({ fixture }) => {
    heldOrder = fixture.holdNext(orderPath);
    fixture.respondNext('/api/cs/record/Shipment/DSH000000000003', { status: 200, json: data });
  } });
  try {
    const recordRequest = s.page.waitForRequest((r) => r.url().endsWith('/api/cs/record/Shipment/DSH000000000003'));
    await heldOrder.started;
    await goRecord(s, data);
    assert.equal((await recordRequest).headers()['x-om-source'], 'service');
    const { page } = s;
    const orderResponse = page.waitForResponse((r) => r.url().endsWith(orderPath));
    heldOrder.release({ status: 503, json: { error: 'Previous order read unavailable' } });
    await (await orderResponse).finished();
    await page.clock.runFor(30);
    await page.locator('.rl-none').getByText(/returns/i).waitFor();
    await page.locator('.rl .err').getByText(/Not permitted/).waitFor();
    assert.equal(await page.locator('.rf a[href^="javascript:"]').count(), 0);
    assert.equal(await page.locator('.rec-page img[src="x"]').count(), 0);
    assert.equal(await page.evaluate(() => window.navigationInjected), undefined);
    const tracking = page.getByRole('link', { name: 'Track it ↗', exact: true });
    assert.equal(await tracking.getAttribute('href'), 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400');
    assert.equal(await page.locator('.rf a[href="https://tracking.example.test/parcel"]').count(), 0);
    assert.equal(await tracking.getAttribute('target'), '_blank');
    assert.equal(await tracking.getAttribute('rel'), 'noopener');
    await page.locator('.rl-main a').getByText(unsafe, { exact: true }).waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service record navigation: delayed stale responses cannot replace the current record', options, async () => {
  let held;
  const s = await openNavigationSession(pw, 'service-record-stale', { setup: ({ fixture }) => { held = fixture.holdNext('/api/cs/record/Shipment/DSH000000000003'); } });
  try {
    const { page } = s;
    await goOrder(s);
    await page.evaluate(() => { location.hash = '#/c/DACC00000000001/r/Shipment/DSH000000000003'; });
    await held.started; await page.locator('.rec-page').waitFor({ state: 'detached' });
    await page.locator('#work .sk').first().waitFor();
    const demo = createDemo({ now: T0, latency: false });
    const fulfillment = await demo.route('/api/cs/record/FulfillmentOrder/DFO000000000002');
    await goRecord(s, fulfillment);
    const oldResponse = page.waitForResponse((r) => r.url().endsWith('/api/cs/record/Shipment/DSH000000000003'));
    held.release({ status: 503, json: { error: 'Old shipment outage' } });
    await (await oldResponse).finished(); await page.clock.runFor(30);
    await page.getByRole('heading', { name: 'Fulfillment order FO-00035793', exact: true }).waitFor();
    assert.equal(await page.locator('#work .err').count(), 0);
    assertReadOnly(s);
  } finally { await s.close(); }
});

test('Service record navigation: wrong-customer record links redirect to their owning customer', options, async () => {
  const s = await openNavigationSession(pw, 'service-record-owner');
  try {
    const { page } = s;
    await goOrder(s);
    await page.evaluate(() => { location.hash = '#/c/DACC00000000001/r/Refund/DRF000000000006'; });
    await page.waitForURL((url) => url.hash === '#/c/DACC00000000002/r/Refund/DRF000000000006');
    await page.getByRole('heading', { name: 'Refund RF-5753', exact: true }).waitFor();
    await page.locator('.crumbs a[href="#/c/DACC00000000002"]').waitFor();
    assertReadOnly(s);
  } finally { await s.close(); }
});

for (const [theme, language] of [['standard', 'en'], ['slds-light', 'es'], ['slds-dark', 'fr']]) {
  test(`Service record navigation: history-to-record journey in ${theme} with ${language}`, options, async () => {
    const s = await openNavigationSession(pw, `service-navigation-${theme}`, { theme,
      path: `/service/?lang=${language}#/c/${CUSTOMER}/o/${ORDERS.delivered}/timeline` });
    try {
      const { page } = s;
      await page.locator('.hx-box').filter({ hasText: 'Shipped with UPS' }).click();
      await followLink(page, page.locator('.hx-det a[href*="/r/Shipment/"]'), { keyboard: true });
      await page.getByRole('heading', { name: 'Shipment SH-00035786', exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme') || 'standard', theme);
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      assertReadOnly(s);
    } finally { await s.close(); }
  });
}

test('Service record navigation: failed record reads retain a way back and recover on revisit', options, async () => {
  const s = await openNavigationSession(pw, 'service-record-error', { setup: ({ fixture }) => fixture.respondNext('/api/cs/record/Shipment/DSH000000000003', { status: 503, json: { error: 'Shipment temporarily unavailable' } }) });
  try {
    const { page } = s;
    await goOrder(s);
    await followLink(page, page.locator('.ov-rel a[href$="/r/Shipment/DSH000000000003"]'));
    await page.locator('#work .err').getByText('Shipment temporarily unavailable', { exact: true }).waitFor();
    await page.getByRole('button', { name: /Back to Avery/ }).click();
    await page.waitForURL((url) => url.hash === `#/c/${CUSTOMER}`);
    await page.locator('.tk-who').waitFor();
    const data = await createDemo({ now: T0, latency: false }).route('/api/cs/record/Shipment/DSH000000000003');
    await goRecord(s, data);
    assert.equal(await page.locator('#work .err').count(), 0);
    assertReadOnly(s);
  } finally { await s.close(); }
});
