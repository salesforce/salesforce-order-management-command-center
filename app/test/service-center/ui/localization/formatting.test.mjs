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
import { CUSTOMER, ORDERS, assertReadOnly } from '../../../support/service-center/navigation.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';

const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const item = 'DOI000000000009';
const customer = `#/c/${CUSTOMER}`;
const orderHash = `${customer}/o/${ORDERS.allocated}`;
const recordHash = `${customer}/r/OrderItemSummary/${item}`;
const customerPath = `/api/service/customer/${CUSTOMER}`;
const orderPath = `/api/cs/order/${ORDERS.allocated}`;
const recordPath = `/api/cs/record/OrderItemSummary/${item}`;
const date = '2026-10-07';
const total = 1234.56;

for (const sample of [
  { language: 'fr', locale: 'fr_FR', heading: 'Commande', newOrder: 'Nouvelle commande', breadcrumbs: 'Où vous êtes',
    date: '7 oct. 2026', quantity: '12\u202f345', trackerMoney: '1\u202f234,56\u00a0$US', money: '1\u202f234,56\u00a0€' },
  { language: 'es', locale: 'es_ES', heading: 'Pedido', newOrder: 'Nuevo pedido', breadcrumbs: 'Dónde está',
    date: '7 oct 2026', quantity: '12.345', trackerMoney: '1234,56\u00a0US$', money: '1234,56\u00a0€' },
]) test(`Service formatting: ${sample.locale} follows the user across customer, order and record screens`, options, async (t) => {
  const demo = createDemo({ now: T0, latency: false });
  const customerData = await demo.route(customerPath);
  const trackedOrder = customerData.orders.find(({ Id }) => Id === ORDERS.allocated);
  customerData.orders = [{ ...trackedOrder, GrandTotalAmount: total }];
  const order = await demo.route(orderPath);
  Object.assign(order.order, { OrderedDate: date, GrandTotalAmount: total, CurrencyIsoCode: 'EUR' });
  const record = await demo.route(recordPath);
  record.currency = 'EUR';
  record.fields.find((field) => field.label === 'Ordered').value = 12345;
  record.fields.find((field) => field.label === 'Total').value = total;

  const s = await openServiceSession(pw, `service-locale-${sample.locale}`, {
    path: `/service/${customer}`, demo, setup: ({ fixture }) => {
      fixture.respondNext('/api/cs/me?username=fixture%40example.com', { status: 200, json: sample });
      fixture.respondNext(customerPath, { status: 200, json: customerData });
      fixture.respondNext(orderPath, { status: 200, json: order });
      fixture.respondNext(recordPath, { status: 200, json: record });
    },
  });
  t.after(() => s.close());
  const { page } = s;
  page.setDefaultTimeout(10000);
  await page.getByRole('button', { name: sample.newOrder, exact: true }).waitFor();

  const tracker = page.locator('.tk-card[aria-labelledby="tk-order"]');
  assert.equal(await tracker.locator('h2 .amt').innerText(), ` · ${sample.trackerMoney}`);
  await tracker.locator(`h2 a[href="${orderHash}"]`).click();
  await page.getByRole('heading', { name: `${sample.heading} 00035793`, exact: true }).waitFor();
  assert.ok((await page.locator('.ws-title').innerText()).includes(sample.date));
  assert.equal(await page.locator('.ov-paid tr.total td').last().innerText(), sample.money);

  await page.locator(`a[href="${recordHash}"]`).first().click();
  await page.waitForURL((url) => url.hash === recordHash);
  await page.getByRole('navigation', { name: sample.breadcrumbs, exact: true }).waitFor();
  const value = (name) => page.locator('.rf > div').filter({ has: page.getByText(name, { exact: true }) }).locator('dd');
  assert.equal(await value('Ordered').innerText(), sample.quantity);
  assert.equal(await value('Total').innerText(), sample.money);
  assertReadOnly(s);
});

test('Service formatting: Spanish customer conversations progress from loading to a localized empty state', options, async (t) => {
  let held;
  const s = await openServiceSession(pw, 'service-locale-empty-conversations', { path: `/service/?lang=es${customer}/conversations`,
    setup: ({ fixture }) => { held = fixture.holdNext(`/api/cs/conversations/${CUSTOMER}`); } });
  t.after(() => s.close());
  s.page.setDefaultTimeout(10000);
  await held.started;
  const conversations = s.page.locator('#work section.card').filter({ has: s.page.getByRole('heading', { name: /^Conversaciones(?: 0)?$/ }) });
  await conversations.locator('.sk').first().waitFor();
  await s.page.getByRole('button', { name: 'Nuevo pedido', exact: true }).waitFor();
  held.release({ status: 200, json: { items: [] } });
  await conversations.getByText('No hay conversaciones registradas para este cliente.', { exact: true }).waitFor();
  assert.equal(await conversations.locator('.sk').count(), 0);
  assertReadOnly(s);
});
