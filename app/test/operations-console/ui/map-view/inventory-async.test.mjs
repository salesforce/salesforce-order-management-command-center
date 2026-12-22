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
import { DEMO_PRODUCTS, demoFilters, demoInventory } from '../../../../public/operations-console/console-demo.js';
import { json } from '../../../support/operations-console/authentication.mjs';
import { commandDataTestOptions, openCommandData } from '../../../support/operations-console/data.mjs';

const pw = await loadPlaywright();
const options = commandDataTestOptions(pw);
const [first, second] = DEMO_PRODUCTS;
const products = (...list) => ({ available: true, list });

async function openInventory(t, name) {
  const s = await openCommandData(t, pw, name, { handle({ path, address }) {
    if (path !== '/api/products') return;
    const product = DEMO_PRODUCTS.find((p) => p.StockKeepingUnit === address.searchParams.get('q'));
    return json(products(...(product ? [product] : [])));
  } });
  const { page } = s;
  await page.getByRole('button', { name: 'Inventory', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search products' });
  const results = page.locator('#pres');
  const legend = page.locator('#legend');
  async function pick(product) {
    const read = s.next('/api/inventory');
    await search.fill(product.StockKeepingUnit);
    await results.getByRole('option', { name: new RegExp(product.Name) }).waitFor();
    await search.press('ArrowDown');
    await search.press('Enter');
    await read.expectQuery({ id: product.Id, range: '90d' });
    assert.match(await legend.innerText(), /Loading inventory/i);
    return read;
  }
  return { ...s, search, results, legend, pick };
}

test('Command product search ignores a slower older result after the latest results render', options, async (t) => {
  const s = await openInventory(t, 'command-product-search-race');
  const older = s.next('/api/products');
  await s.search.fill('Trail');
  await older.expectQuery({ q: 'Trail' });
  const latest = s.next('/api/products');
  await s.search.fill('Black');
  await latest.expectQuery({ q: 'Black' });
  await latest.reply(products(second));
  const names = await s.results.getByRole('option').allTextContents();
  assert.equal(names.length, 1);
  assert.ok(names[0].includes(second.Name));
  await older.reply(products(first));
  assert.deepEqual(await s.results.getByRole('option').allTextContents(), names);
  s.healthy();
});

test('Command product search clears old choices before a current reply and keeps keyboard selection current', options, async (t) => {
  const s = await openInventory(t, 'command-product-search-current-choice');
  const trail = s.next('/api/products');
  await s.search.fill('Trail');
  await trail.expectQuery({ q: 'Trail' });
  await trail.reply(products(first));
  await s.results.getByRole('option', { name: new RegExp(first.Name) }).waitFor();

  const black = s.next('/api/products');
  await s.search.fill('Black');
  await black.expectQuery({ q: 'Black' });
  assert.equal(await s.results.getByRole('option').count(), 0, 'typing a new query clears the old choices immediately');
  await s.search.press('Enter');
  assert.equal(await s.legend.getByRole('button', { name: 'Clear product' }).count(), 0, 'Enter cannot select an obsolete product');

  await black.reply(products(second));
  await s.results.getByRole('option', { name: new RegExp(second.Name) }).waitFor();
  const inventory = s.next('/api/inventory');
  await s.search.press('ArrowDown');
  await s.search.press('Enter');
  await inventory.expectQuery({ id: second.Id, range: '90d' });
  await inventory.reply(demoInventory(second, '90d'));
  assert.match(await s.legend.innerText(), new RegExp(second.Name));
  s.healthy();
});

test('Command product search discards held replies after clearing its query, Escape, or blur', options, async (t) => {
  const s = await openInventory(t, 'command-product-search-dismiss');
  for (const dismiss of [
    async () => s.search.fill(''),
    async () => { await s.search.press('Escape'); await s.page.waitForTimeout(150); },
    async () => { await s.search.press('Tab'); await s.page.waitForTimeout(150); },
  ]) {
    const held = s.next('/api/products');
    await s.search.fill('Trail');
    await held.expectQuery({ q: 'Trail' });
    await dismiss();
    await held.reply(products(first));
    assert.ok(await s.results.isHidden(), 'the dismissed list stays hidden after its reply');
    assert.equal(await s.results.getByRole('option').count(), 0, 'the dismissed query leaves no selectable choice');
  }
  s.healthy();
});

test('Command product search keeps its highlighted product when focus returns', options, async (t) => {
  const s = await openInventory(t, 'command-product-search-refocus-highlight');
  const trail = s.next('/api/products');
  await s.search.fill('Trail');
  await trail.expectQuery({ q: 'Trail' });
  await trail.reply(products(first, second));
  const choices = s.results.getByRole('option');
  await choices.nth(1).waitFor();
  await s.search.press('ArrowDown');
  await s.search.press('ArrowDown');
  assert.equal(await choices.nth(1).evaluate((choice) => choice.classList.contains('on')), true, 'the second product is highlighted');

  await s.search.press('Tab');
  await s.search.focus();
  assert.equal(await choices.nth(1).evaluate((choice) => choice.classList.contains('on')), true, 'refocus retains the visible second-product highlight');
  const inventory = s.next('/api/inventory');
  await s.search.press('Enter');
  await inventory.expectQuery({ id: second.Id, range: '90d' });
  await inventory.reply(demoInventory(second, '90d'));
  assert.match(await s.legend.innerText(), new RegExp(second.Name));
  s.healthy();
});

test('Command product search cannot reopen after Clear product dismisses a held reply', options, async (t) => {
  const s = await openInventory(t, 'command-product-search-clear');
  const original = await s.pick(first);
  await original.reply(demoInventory(first, '90d'));
  const held = s.next('/api/products');
  await s.search.fill('Trail');
  await held.expectQuery({ q: 'Trail' });
  await s.legend.getByRole('button', { name: 'Clear product' }).click();
  await held.reply(products(first));
  assert.equal(await s.search.inputValue(), '');
  assert.ok(await s.results.isHidden());
  assert.equal(await s.results.getByRole('option').count(), 0);
  assert.equal(await s.legend.getByRole('button', { name: 'Clear product' }).count(), 0);
  s.healthy();
});

test('Command Inventory reports search and stock failures and recovers to an empty stock result', options, async (t) => {
  const s = await openInventory(t, 'command-inventory-states');
  const failedSearch = s.next('/api/products');
  await s.search.fill('Unavailable');
  await failedSearch.expectQuery({ q: 'Unavailable' });
  await failedSearch.reply({ error: 'Product search unavailable' }, 503);
  await s.results.getByText('Product search unavailable', { exact: true }).waitFor();
  assert.equal(await s.results.getByRole('option').count(), 0);
  await s.search.fill('No such SKU');
  await s.results.getByText('No matching products', { exact: false }).waitFor();

  const failedStock = await s.pick(first);
  await failedStock.reply({ error: 'Stock lookup unavailable' }, 503);
  await s.legend.getByText('Stock lookup unavailable', { exact: true }).waitFor();
  const empty = await s.pick(second);
  const stock = demoInventory(second, '90d');
  await empty.reply({ ...stock, locations: [], states: [], groups: [] });
  await s.legend.getByText('No location quantities', { exact: false }).waitFor();
  assert.equal(await s.legend.getByRole('list', { name: 'Locations', exact: true }).count(), 0);
  assert.equal(await s.legend.getByText('Stock lookup unavailable').count(), 0);
  assert.ok((await s.legend.innerText()).includes(second.Name));
  s.healthy();
});

test('Command Inventory keeps the replacement product and discards replies after clearing or changing scope', options, async (t) => {
  const s = await openInventory(t, 'command-inventory-race');
  const original = await s.pick(first);
  const replacement = await s.pick(second);
  const stock = demoInventory(second, '90d');
  await replacement.reply(stock);
  const legend = await s.legend.innerText();
  assert.ok(legend.includes(second.Name));
  assert.ok(legend.includes(stock.locations[0].name));
  await original.reply(demoInventory(first, '90d'));
  assert.equal(await s.legend.innerText(), legend);

  const { stores: [store], channels: [channel] } = demoFilters();
  const oldScope = s.next('/api/inventory');
  await s.page.locator('#fStore').selectOption(store.id);
  await oldScope.expectQuery({ id: second.Id, range: '90d', store: store.id });
  const newScope = s.next('/api/inventory');
  await s.page.locator('#fChannel').selectOption(channel.id);
  await newScope.expectQuery({ id: second.Id, range: '90d', store: store.id, channel: channel.id });
  await oldScope.reply({ error: 'Old store inventory failed' }, 503);
  assert.match(await s.legend.innerText(), /Loading inventory/i);
  await s.legend.getByRole('button', { name: 'Clear product' }).click();
  await newScope.reply(stock);
  assert.equal(await s.search.inputValue(), '');
  assert.equal(await s.legend.getByRole('button', { name: 'Clear product' }).count(), 0);
  assert.match(await s.legend.innerText(), /Search a product/i);
  s.healthy();
});
