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
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { observeResponses, responseMarker, waitForResponseProcessed } from '../../../support/operations-console/data.mjs';
import { ACCOUNT, customerReady, customerPaths, healthy, openCustomerPage } from '../../../support/service-center/customers.mjs';

const pw = await loadPlaywright();
const options = { skip: UI.skip(pw), timeout: 60000 };
const paths = customerPaths();
const day = 864e5;
const at = (daysAgo) => new Date(T0 - daysAgo * day).toISOString();
const demo = () => createDemo({ now: T0, latency: false });
const card = (page, name) => page.locator('.tk-stat').filter({ has: page.getByRole('heading', { name, exact: true }) });

async function figure(page, label, value, caption) {
  const stat = card(page, label);
  await stat.waitFor();
  assert.equal(await stat.locator('.n').innerText(), value);
  await stat.getByText(caption, { exact: true }).waitFor();
}

test('Customer summary displays exact spending, loyalty tier and points, returns and badges', options, async () => {
  const acct = {
    value: { orders: 12, spend: 2400, aov: 200, first: '2022-02-10T12:00:00Z', last: at(3),
      last12: { n: 4, amount: 800 }, rank: { spend: { pos: 2, of: 90 } } },
    returns: { n: 3, amount: 480, rate: 0.2, reasons: [{ key: 'Wrong size', n: 2 }, { key: 'Damaged', n: 1 }] },
    loyalty: { members: [{ Program: { Name: 'Summit Rewards' },
      tiers: [{ LoyaltyTier: { Name: 'Platinum' } }], points: [{ PointsBalance: 735 }] }] },
    cases: { open: 2 },
  };
  const s = await openCustomerPage(pw, 'customer-summary-values', { theme: 'slds-dark', setup: ({ fixture }) => {
    fixture.respondNext(paths.account, { status: 200, json: acct });
  } });
  try {
    const { page } = s;
    await customerReady(s);
    await page.locator('#idbar').getByText('avery.chen@example.com · (512) 555-0110 · Austin, TX', { exact: true }).waitFor();
    await page.getByRole('heading', { name: 'About Avery', exact: true }).waitFor();
    for (const badge of ['Platinum', 'Top spender', 'Active', 'High returns']) {
      await page.locator('#idbar .badges').getByText(badge, { exact: true }).waitFor();
    }
    for (const badge of ['Customer since February 2022', 'Summit Rewards member, 735 points']) {
      await page.locator('.tk-who-hd').getByText(badge, { exact: true }).waitFor();
    }
    await figure(page, 'Lifetime value', '$2,400', '12 orders, $200 average');
    await figure(page, 'Last 12 months', '$800', '4 orders, the last 3d ago');
    await card(page, 'Last 12 months').getByText('One of the top 3 of 90 shoppers by spend', { exact: true }).waitFor();
    await figure(page, 'Returns', '20% of spend', '3 returns, most often “Wrong size”.');
    assert.deepEqual(await card(page, 'Returns').locator('.tk-why li').allTextContents(), ['Wrong size2', 'Damaged1']);
    await figure(page, 'Service', '2 open cases', 'See their cases');
    healthy(s);
  } finally { await s.close(); }
});

for (const mode of ['zero', 'missing', 'unavailable']) {
  test(`Business customer summary distinguishes ${mode} value data`, options, async () => {
    const account = { Id: ACCOUNT, Name: 'Cedar Office Supply', IsPersonAccount: false, CreatedDate: '2024-05-10T12:00:00Z' };
    const zero = { value: { spend: 0, orders: 0, last12: { n: 0, amount: 0 } }, returns: { n: 0 },
      loyalty: { members: [{ Program: { Name: 'Cedar Rewards' }, points: [{ PointsBalance: 0 }] }] } };
    const marker = 'account-summary';
    const s = await openCustomerPage(pw, `customer-summary-business-${mode}`, { setup: async ({ page, fixture }) => {
      if (mode === 'missing') await observeResponses(page);
      fixture.respondNext(paths.service, { status: 200, json: { account, orders: [], attention: { cases: [], exceptions: [] } } });
      fixture.respondNext(paths.account, mode === 'unavailable'
        ? { status: 503, json: { error: 'Account summary offline' } }
        : { status: 200, json: { account, ...(mode === 'zero' ? zero : {}) }, headers: { [responseMarker]: marker } });
    } });
    try {
      const { page } = s;
      await customerReady(s, ACCOUNT, account.Name);
      await page.getByRole('heading', { name: 'About Cedar Office Supply', exact: true }).waitFor();
      await page.getByText('Business customer since May 2024', { exact: true }).waitFor();
      await card(page, 'Service').waitFor();
      if (mode === 'zero') {
        await figure(page, 'Lifetime value', '$0', 'No orders yet.');
        await figure(page, 'Last 12 months', '$0', 'No orders.');
        await figure(page, 'Returns', 'None', 'Has never returned anything.');
        await page.getByText('Cedar Rewards member', { exact: true }).waitFor();
        await page.locator('#idbar .badges').getByText('Never returned', { exact: true }).waitFor();
      } else {
        if (mode === 'missing') await waitForResponseProcessed(page, marker);
        else await page.getByText('Lifetime value isn’t available: Account summary offline', { exact: true }).waitFor();
        for (const label of ['Lifetime value', 'Last 12 months', 'Returns']) assert.equal(await card(page, label).count(), 0, label);
        assert.doesNotMatch(await page.locator('.tk-who').innerText(), /\$0|never returned|member/i);
      }
      assert.doesNotMatch(await page.locator('#work').innerText(), /NaN|undefined/);
      healthy(s);
    } finally { await s.close(); }
  });
}

test('Customer tracker leads with an older exception over newer late, open-case and in-flight orders', options, async () => {
  const sample = demo();
  const svc = await sample.route(paths.service);
  const example = svc.orders[0];
  assert.ok(example, 'Missing demo order for tracker competition');
  const order = (id, number, daysAgo, status = 'Approved') => ({
    ...example, Id: id, OrderNumber: number, OrderedDate: at(daysAgo), Status: status,
    fulfillmentOrders: [], shipTo: null, exceptions: [],
  });
  const moving = order('DOS000000000001', 'MOVING-01', 1);
  const withCase = order('DOS000000000012', 'CASE-02', 2, 'Fulfilled');
  const late = { ...order('DOS000000002073', 'LATE-03', 3), shipTo: { latest: at(2) } };
  const problem = { ...order('DOS000000000007', 'PROBLEM-04', 4), exceptions: [{
    id: 'DPE000000000001', category: 'Inventory', count: 1, at: at(1), description: 'Warehouse stock mismatch',
  }] };
  const cases = { open: 1, cases: [{ Id: 'DCS000000000001', IsClosed: false, CaseNumber: '00001042',
    Subject: 'Case on fulfilled order', order: { id: withCase.Id, number: withCase.OrderNumber } }] };
  const s = await openCustomerPage(pw, 'customer-tracker-priority', { setup: ({ fixture }) => {
    fixture.respondNext(paths.service, { status: 200, json: { ...svc, orders: [moving, withCase, late, problem], attention: { cases: cases.cases, exceptions: [] } } });
    fixture.respondNext(paths.cases, { status: 200, json: cases });
  } });
  try {
    const { page } = s;
    await page.getByRole('heading', { name: /^Order PROBLEM-04/ }).waitFor();
    await page.locator('.tk-card').getByText('Needs action', { exact: true }).waitFor();
    await page.getByText(/Warehouse stock mismatch/).waitFor();
    for (const [number, status] of [['LATE-03', 'Late'], ['CASE-02', 'Case open'], ['MOVING-01', 'Being prepared']]) {
      const competing = page.locator('.tk-rail button').filter({ hasText: number });
      await competing.getByText(status, { exact: true }).waitFor();
    }
    healthy(s);
  } finally { await s.close(); }
});
