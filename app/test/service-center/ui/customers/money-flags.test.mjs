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
import { moneyState } from '../../../../public/shared/data/om-rules.js';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { ACCOUNT, customerPaths, demoOrder, healthy, openCustomerPage } from '../../../support/service-center/customers.mjs';

const pw = await loadPlaywright();
const options = { skip: UI.skip(pw), timeout: 60000 };
const paths = customerPaths();
const billed = new Date(T0 - 3 * 864e5).toISOString();
const moneyFlags = (payment, other = {}) => ({
  flags: moneyState({ managed: true, total: 100, payments: [payment], ...other }, { now: T0 }).flags,
});

test('Customer order cards show only actionable money amounts and open the corresponding order', options, async () => {
  const svc = await createDemo({ now: T0, latency: false }).route(paths.service);
  const scenarios = [
    { id: 'DOS000000000001', money: moneyFlags({ toRefund: 60.25 }), labels: ['Money missing · $39.75'] },
    { id: 'DOS000000000007', money: moneyFlags({ toRefund: 60, captured: 60, toCapture: 40 }, {
      invoices: [{ id: 'DIN000000000001', balance: 87.25, at: billed }],
    }), labels: ['Money missing · $27.25'] },
    { id: 'DOS000000002073', money: moneyFlags({ toRefund: 134.5 }, { memos: [{ balance: 12.25 }] }), labels: ['Refund needed · $34.50'] },
    { id: 'DOS000000000012', money: moneyFlags({ toRefund: 82.5 }, { memos: [{ balance: 9.25 }] }),
      labels: ['Money missing · $17.50', 'Refund needed · $9.25'] },
    { id: 'DOS000000002083', money: moneyFlags({ toRefund: 125 }, { changedAt: new Date(T0).toISOString() }), labels: [] },
    { id: 'DOS000000000017', money: null, labels: [] },
  ];
  const cases = scenarios.map(({ id, money, labels }) => {
    const order = demoOrder(svc.orders, id);
    return { order: { ...order, GrandTotalAmount: 100, exceptions: [], money }, labels };
  });
  svc.orders = cases.map(({ order }) => order);
  const s = await openCustomerPage(pw, 'customer-order-money-flags', { view: 'orders', setup: ({ fixture }) => {
    fixture.respondNext(paths.service, { status: 200, json: svc });
  } });
  try {
    const { page } = s;
    const orders = page.getByRole('tab', { name: /^Orders/, selected: true });
    await orders.waitFor();
    for (const { order: { Id: id, OrderNumber: number }, labels } of cases) {
      const card = page.getByRole('button', { name: number });
      await card.waitFor();
      assert.deepEqual(await card.locator('.oc-flags .kind').allTextContents(), labels, number);
      assert.equal(await card.locator('.oc-flags').count(), labels.length ? 1 : 0, number);
      if (!labels.length) continue;
      await card.press('Enter');
      await page.waitForURL((url) => url.hash === `#/c/${ACCOUNT}/o/${id}`);
      await page.getByRole('heading', { name: `Order ${number}`, exact: true }).waitFor();
      await page.getByRole('tab', { name: /^Details/, selected: true }).waitFor();
      await page.goBack();
      await orders.waitFor();
    }
    healthy(s);
  } finally { await s.close(); }
});

test('Customer order money flags use Spanish labels and regional currency formatting', options, async () => {
  const svc = await createDemo({ now: T0, latency: false }).route(paths.service);
  const order = demoOrder(svc.orders, 'DOS000000000012');
  svc.orders = [{ ...order, GrandTotalAmount: 100, exceptions: [],
    money: moneyFlags({ toRefund: 82.5 }, { memos: [{ balance: 9.25 }] }) }];
  const s = await openCustomerPage(pw, 'customer-money-flags-es', { view: 'orders', query: '?lang=es&locale=es-ES',
    setup: ({ fixture }) => fixture.respondNext(paths.service, { status: 200, json: svc }) });
  try {
    const card = s.page.getByRole('button', { name: order.OrderNumber });
    await card.getByText(/Falta dinero/).waitFor();
    assert.deepEqual(await card.locator('.oc-flags .kind').allTextContents(),
      ['Falta dinero · 17,50\u00a0US$', 'Reembolso pendiente · 9,25\u00a0US$']);
    healthy(s);
  } finally { await s.close(); }
});
