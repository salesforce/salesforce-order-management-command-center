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
// Broader customer surface requested with Customers 1; Customers 2 overlap is documented in the PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from '../../../../public/service-center/demo.js';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';
import { customerReady, healthy, ACCOUNT } from '../../../support/service-center/customers.mjs';
const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
async function open(name, options = {}) {
  const s = await openServiceSession(pw, name, { path: `/service/#/c/${ACCOUNT}`, ...options });
  s.page.setDefaultTimeout(10000); return s;
}
async function tab(s, name) {
  await s.page.evaluate(({ id, name }) => { location.hash = `#/c/${id}/${name}`; }, { id: ACCOUNT, name });
  await s.page.getByRole('tab', { name: new RegExp(`^${name}`, 'i'), selected: true }).waitFor();
}
const demo = () => createDemo({ now: T0, latency: false });
const liveOrg = 'order-management-operations--integration.sandbox.my.salesforce.com';
const liveUser = 'order-management-integration-specialist@fulfillment-operations.example.com';

for (const theme of ['standard', 'slds-light', 'slds-dark']) test(`Customers Overview: ${theme} shows identity value loyalty returns service and tracker without horizontal overflow`, options, async () => {
  const s = await open(`customers-overview-${theme}`, { theme, setup: ({ fixture }) => {
    fixture.respondAlways('/api/status', { status: 200, json: { connected: true, username: liveUser, instanceUrl: `https://${liveOrg}` } });
  } });
  try {
    await customerReady(s);
    assert.equal(await s.page.locator('html').getAttribute('data-theme'), theme === 'standard' ? null : theme);
    await s.page.locator('.tk-stats .tk-stat').nth(3).waitFor();
    for (const title of ['Lifetime value', 'Last 12 months', 'Returns', 'Service']) await s.page.locator('.tk-stats').getByRole('heading', { name: title, exact: true }).waitFor();
    await s.page.locator('.tk-cols').waitFor(); await s.page.locator('#tk-order').waitFor();
    assert.ok(await s.page.locator('.tk-track[role=img]').getAttribute('aria-label'));
    assert.ok(await s.page.locator('.tk-pk li').count());
    assert.doesNotMatch(await s.page.locator('#work').innerText(), /NaN|undefined/);
    await s.page.locator('#mode').getByText(`LIVE · ${liveOrg}`, { exact: true }).waitFor();
    await s.page.locator('#liveActions').waitFor();
    for (const width of [1440, 1280]) {
      await s.page.setViewportSize({ width, height: 900 });
      assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `customer layout fits ${width}px`);
      for (const selector of ['#mode', '#liveActions', '#q']) {
        const box = await s.page.locator(selector).boundingBox();
        assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width, `${selector} fits ${width}px`);
      }
    }
    healthy(s);
  } finally { await s.close(); }
});

test('Customers Overview: choosing another order updates the tracker and keyboard reset restores attention order', options, async () => {
  const s = await open('customers-tracker-pick');
  try {
    await s.page.locator('#tk-order').waitFor(); const original = await s.page.locator('#tk-order').innerText();
    const pick = s.page.locator('button.tk-pick').first(); await pick.waitFor();
    const number = await pick.locator('b').innerText(); await pick.press('Enter');
    await s.page.locator('#tk-order').filter({ hasText: number }).waitFor();
    await s.page.locator('.tk-rail a[href="#"]').press('Enter');
    assert.equal(await s.page.locator('#tk-order').innerText(), original);
    const order = s.page.locator('#tk-order a'); const hash = await order.getAttribute('href'); await order.press('Enter');
    await s.page.waitForURL((u) => u.hash === hash); await s.page.getByRole('tab', { name: /^Details/, selected: true }).waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const kind of ['chat', 'messaging', 'email', 'case', 'call']) test(`Customers Conversations: ${kind} filtering expands and collapses the supported transcript`, options, async () => {
  const sample = demo(), items = (await sample.route(`/api/cs/conversations/${ACCOUNT}`)).items;
  const item = items.find((x) => x.kind === kind);
  const s = await open(`customers-conversation-${kind}`);
  try {
    await tab(s, 'conversations'); await s.page.locator('.conv .timeline').waitFor();
    const labels = { chat: 'Chats', messaging: 'Messaging', email: 'Email', case: 'Cases', call: 'Calls' };
    await s.page.locator('.conv .chips button').filter({ hasText: new RegExp(`^${labels[kind]}`) }).click();
    const expected = items.filter((x) => x.kind === kind);
    assert.equal(await s.page.locator('.conv .tl').count(), expected.length);
    const row = s.page.locator('.conv .tl').filter({ hasText: item.title }).first();
    await row.locator('.tl-head').press('Enter'); await row.locator('.tl-head[aria-expanded=true]').waitFor();
    if (kind === 'call') {
      await row.locator('.tl-body .muted').waitFor();
      assert.equal(s.fixture.calls.filter((c) => c.pathname.includes('/conversation/call/')).length, 0);
    } else {
      const response = await sample.route(`/api/cs/conversation/${kind}/${item.id}`);
      await row.locator('.transcript .msg, .transcript .sys').first().waitFor();
      assert.ok(response.entries.length); assert.match(await row.locator('.tl-body').innerText(), new RegExp(response.entries.find((x) => x.text)?.text.slice(0, 15).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || '.'));
    }
    await row.locator('.tl-head').click(); assert.equal(await row.locator('.tl-body').count(), 0);
    await s.page.locator('.conv .chips button').first().click(); assert.equal(await s.page.locator('.conv .tl').count(), items.length); healthy(s);
  } finally { await s.close(); }
});

for (const mode of ['empty', 'error', 'delayed']) test(`Customers Conversations: ${mode} list remains usable`, options, async () => {
  let held;
  const path = `/api/cs/conversations/${ACCOUNT}`;
  const s = await open(`customers-conversations-${mode}`, { setup: ({ fixture }) => {
    if (mode === 'delayed') held = fixture.holdNext(path);
    else fixture.respondNext(path, mode === 'empty' ? { status: 200, json: { items: [] } } : { status: 503, json: { error: 'Conversations unavailable' } });
  } });
  try {
    await tab(s, 'conversations');
    if (held) { await held.started; await s.page.locator('#work .sk').first().waitFor(); held.release({ status: 200, json: { items: [] } }); }
    await s.page.locator('#work').getByText(mode === 'error' ? 'Conversations unavailable' : 'No conversations on record for this customer.', { exact: false }).waitFor();
    assert.equal(await s.page.locator('.tl').count(), 0); await tab(s, 'orders'); await s.page.locator('.ocard').first().waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const mode of ['empty', 'error', 'unsafe']) test(`Customers Conversations: ${mode} transcript never becomes active markup`, options, async () => {
  const item = (await demo().route(`/api/cs/conversations/${ACCOUNT}`)).items.find((x) => x.kind === 'chat');
  const s = await open(`customers-transcript-${mode}`, { setup: ({ fixture }) => fixture.respondNext(`/api/cs/conversation/chat/${item.id}`, mode === 'error'
    ? { status: 503, json: { error: 'Transcript unavailable' } }
    : { status: 200, json: { entries: mode === 'empty' ? [] : [{ kind: 'message', who: '<b>Caller</b>', text: '<img src=x onerror="window.customerInjected=true">', buttons: ['<script>alert(1)</script>'], at: new Date(T0).toISOString() }] } }) });
  try {
    await tab(s, 'conversations'); const row = s.page.locator('.tl').filter({ hasText: item.title }).first();
    await row.locator('.tl-head').click();
    if (mode === 'error') await row.locator('.err').filter({ hasText: 'Transcript unavailable' }).waitFor();
    else if (mode === 'empty') await row.locator('.tl-body .muted').waitFor();
    else { await row.getByText('<img src=x onerror="window.customerInjected=true">', { exact: true }).waitFor(); assert.equal(await row.locator('.tl-body img, .tl-body script').count(), 0); }
    await row.locator('.tl-head').click(); assert.equal(await row.locator('.tl-body').count(), 0); healthy(s);
  } finally { await s.close(); }
});

for (const area of ['svc', 'acct']) test(`Customers Overview: ${area} load failure preserves independent data and navigation`, options, async () => {
  const path = area === 'svc' ? `/api/service/customer/${ACCOUNT}` : `/api/account/${ACCOUNT}`;
  const s = await open(`customers-partial-${area}`, { setup: ({ fixture }) => fixture.respondNext(path, { status: 503, json: { error: 'Customer data unavailable' } }) });
  try {
    await s.page.locator('#work').getByText(/Customer data unavailable/).first().waitFor();
    await s.page.locator('#idbar h1').filter({ hasText: 'Avery Chen' }).waitFor();
    if (area === 'acct') { await s.page.locator('#tk-order').waitFor(); assert.equal(await s.page.locator('.tk-cols').count(), 0); }
    await s.page.locator('#idbar .idchip').click(); await s.page.locator('#fq').waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const success of [true, false]) test(`Customers Overview: copy summary ${success ? 'copies readable customer details' : 'reports clipboard denial'}`, options, async () => {
  const s = await open(`customers-summary-copy-${success}`, { setup: async ({ page }) => {
    await page.addInitScript((ok) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { if (!ok) throw new Error('Denied'); window.copiedCustomer = text; } } }), success);
  } });
  try {
    await customerReady(s); await s.page.locator('.tk-stats .tk-stat').nth(3).waitFor();
    await s.page.getByRole('button', { name: 'Copy summary', exact: true }).click();
    await s.page.getByRole('button', { name: success ? 'Copied' : 'Copy failed', exact: true }).waitFor();
    if (success) { const text = await s.page.evaluate(() => window.copiedCustomer); assert.match(text, /Avery Chen/); assert.doesNotMatch(text, /undefined|NaN/); }
    healthy(s);
  } finally { await s.close(); }
});

test('Customers Overview: New order opens for the current customer without placing it', options, async () => {
  const s = await open('customers-new-order-entry');
  try {
    await customerReady(s); await s.page.locator('#idbar').getByRole('button', { name: 'New order', exact: true }).click();
    await s.page.waitForURL((u) => u.hash.includes(ACCOUNT) && u.hash.endsWith('/new'));
    await s.page.locator('#work').getByRole('heading', { name: 'New order', exact: true }).waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const name of ['orders', 'cases', 'exceptions']) for (const mode of ['empty', 'unsupported', 'error']) test(`Customers records: ${name} ${mode} remains readable and tabs stay accessible`, options, async () => {
  const path = name === 'orders' ? `/api/service/customer/${ACCOUNT}` : `/api/cs/${name}/${ACCOUNT}`;
  let json;
  if (name === 'orders') { json = await demo().route(path); json.orders = mode === 'unsupported' ? null : []; }
  else if (name === 'cases') json = { cases: mode === 'unsupported' ? null : [], open: 0 };
  else json = { groups: mode === 'unsupported' ? null : [], open: 0 };
  const s = await open(`customers-tab-${name}-${mode}`, { setup: ({ fixture }) => fixture.respondNext(path, mode === 'error' ? { status: 503, json: { error: 'Records unavailable' } } : { status: 200, json }) });
  try {
    await tab(s, name);
    if (mode === 'error') await s.page.locator('#work .err').filter({ hasText: 'Records unavailable' }).waitFor();
    else { await s.page.locator('#work .empty, #work .orders > p').first().waitFor(); assert.equal(await s.page.locator('.ocard, .recs').count(), 0); }
    assert.doesNotMatch(await s.page.locator('#work').innerText(), /undefined|NaN/);
    await tab(s, 'conversations'); await s.page.locator('.conv').waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const name of ['cases', 'exceptions']) test(`Customers records: ${name} expands with keyboard and links to the correct record`, options, async () => {
  const s = await open(`customers-records-${name}`);
  try {
    await tab(s, name); const row = s.page.locator('.recs .rec').first(); await row.waitFor();
    await row.locator('.rec-head').press('Enter'); await row.locator('.rec-head[aria-expanded=true]').waitFor();
    await row.locator('.rec-body').waitFor();
    if (name === 'cases') await row.locator('.rec-body .transcript, .rec-body .err, .rec-body > p.muted').first().waitFor();
    const link = row.locator('a[href*="/r/"]').first(); assert.ok(await link.getAttribute('href'));
    const hash = await link.getAttribute('href'); await link.press('Enter'); await s.page.waitForURL((u) => u.hash === hash);
    await s.page.locator('.rec-page').waitFor(); healthy(s);
  } finally { await s.close(); }
});

for (const mode of ['empty', 'unavailable', 'statuses']) test(`Customers Overview: Pay Now links ${mode} show only safe status metadata`, options, async () => {
  const json = { available: mode !== 'unavailable', links: mode !== 'statuses' ? [] : ['Active', 'Paid', 'Expired'].map((status, i) => ({ number: `PAY-${i}`, status, created: new Date(T0).toISOString(), expires: new Date(T0 + 86400000).toISOString(), url: 'https://secret.invalid/token' })) };
  const s = await open(`customers-paylinks-${mode}`, { setup: ({ fixture }) => fixture.respondNext(`/api/cs/paylinks/${ACCOUNT}`, { status: 200, json }) });
  try {
    await customerReady(s); await s.page.locator('.tk-stats .tk-stat').nth(3).waitFor();
    if (mode === 'statuses') {
      await s.page.locator('.paylinks').waitFor(); assert.equal(await s.page.locator('.paylinks li').count(), 3);
      for (const status of ['Active', 'Paid', 'Expired']) assert.match(await s.page.locator('.paylinks').innerText(), new RegExp(status));
    } else assert.equal(await s.page.locator('.paylinks').count(), 0);
    assert.equal(await s.page.locator('a[href*="secret.invalid"]').count(), 0); healthy(s);
  } finally { await s.close(); }
});

for (const delivered of [false, true]) test(`Customers Tracker: split shipment ${delivered ? 'fully delivered' : 'partly delivered'} progress and carrier links reflect controlled data`, options, async () => {
  const svc = await demo().route(`/api/service/customer/${ACCOUNT}`), order = svc.orders.find((o) => o.Id === 'DOS000000000012');
  const fo = order.fulfillmentOrders[0], first = fo.shipments[0], next = structuredClone(first);
  Object.assign(next, { Id: 'DSH000000000099', ShipmentNumber: 'SH-SPLIT-2', Status: delivered ? 'Delivered' : 'In Transit', ActualDeliveryDate: delivered ? first.ActualDeliveryDate : null, ExpectedDeliveryDate: new Date(T0 + 86400000).toISOString() });
  fo.shipments.push(next); svc.orders = [order]; svc.attention = { cases: [], exceptions: [] };
  const s = await open(`customers-tracker-split-${delivered}`, { setup: ({ fixture }) => { fixture.respondNext(`/api/service/customer/${ACCOUNT}`, { status: 200, json: svc }); fixture.respondNext(`/api/cs/cases/${ACCOUNT}`, { status: 200, json: { cases: [], open: 0 } }); fixture.respondNext(`/api/cs/exceptions/${ACCOUNT}`, { status: 200, json: { groups: [], open: 0 } }); } });
  try {
    await s.page.locator('.tk-split').waitFor(); assert.match(await s.page.locator('.tk-split').innerText(), delivered ? /2 of 2/ : /1 of 2/);
    assert.equal(await s.page.locator('.tk-pk li.done').count(), delivered ? 2 : 1);
    for (const a of await s.page.locator('.tk-pk a[target="_blank"]').all()) { assert.match(await a.getAttribute('href'), /^https:\/\//); assert.match(await a.getAttribute('rel'), /noopener/); }
    const link = s.page.locator('.tk-bg nav a[href$="/orders"]'); await link.press('Enter');
    await s.page.getByRole('tab', { name: /^Orders/, selected: true }).waitFor(); healthy(s);
  } finally { await s.close(); }
});
