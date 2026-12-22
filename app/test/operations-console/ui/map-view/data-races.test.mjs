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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { demoData, demoFilters } from '../../../../public/operations-console/console-demo.js';
import { commandDataTestOptions, consoleOrders, openCommandData } from '../../../support/operations-console/data.mjs';

const pw = await loadPlaywright();
const options = commandDataTestOptions(pw);

test('Command range reads keep the latest successful range and ignore older success and failure', options, async (t) => {
  const s = await openCommandData(t, pw, 'command-range-race');
  const { page } = s;
  const requests = [];
  for (const range of ['7d', '30d', '6m']) {
    const read = s.next('/api/console');
    await page.locator(`#range [data-v="${range}"]`).click();
    await read.expectQuery({ range, money: 'record' });
    requests.push(read);
  }
  await requests[2].reply({ ...demoData('6m'), at: '2026-01-02T15:04:05Z' });
  const orders = consoleOrders(page);
  assert.match(await orders.innerText(), /Last 6 months/i);
  const latest = await orders.innerText();
  const updated = await page.locator('#updated').innerText();
  await requests[1].reply({ error: 'Stale 30-day failure' }, 503);
  await requests[0].reply({ ...demoData('7d'), at: '2026-01-02T14:03:02Z' });
  assert.equal(await orders.innerText(), latest);
  assert.equal(await page.locator('#updated').innerText(), updated);
  assert.equal(await page.locator('#banner').isVisible(), false);
  assert.equal(await page.getByRole('status', { name: 'Refreshing' }).isVisible(), false);
  s.healthy();
});

test('Command filter reads keep the newest store and sales channel when an earlier store response arrives', options, async (t) => {
  const s = await openCommandData(t, pw, 'command-filter-race');
  const { page } = s;
  const { stores: [store], channels: [channel] } = demoFilters();
  const old = s.next('/api/console');
  await page.locator('#fStore').selectOption(store.id);
  await old.expectQuery({ range: '90d', store: store.id, money: 'record' });
  const current = s.next('/api/console');
  await page.locator('#fChannel').selectOption(channel.id);
  await current.expectQuery({ range: '90d', store: store.id, channel: channel.id, money: 'record' });
  const latest = demoData('90d', { store: store.id, channel: channel.id });
  await current.reply(latest);
  const stream = page.locator('#stream tbody');
  const channelLabel = stream.getByText(channel.name, { exact: true });
  assert.ok(await channelLabel.count() > 0);
  assert.equal(await channelLabel.count(), await stream.getByRole('row').count());
  assert.equal(await consoleOrders(page).locator('.v').innerText(), latest.kpis.data.orders.toLocaleString('en-US'));
  await old.reply(demoData('90d', { store: store.id }));
  assert.equal(await channelLabel.count(), await stream.getByRole('row').count());
  assert.equal(await page.locator('#fStore').inputValue(), store.id);
  assert.equal(await consoleOrders(page).locator('.v').innerText(), latest.kpis.data.orders.toLocaleString('en-US'));
  assert.equal(await page.locator('#fChannel').inputValue(), channel.id);
  s.healthy();
});
