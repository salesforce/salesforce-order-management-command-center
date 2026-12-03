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
// Regression scenarios from the November 17 international validation screenshots. Controlled demo reads keep
// these checks independent of changing org records; the real map rendering and interactions run unchanged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UI, WIDE, loadPlaywright, openSession, until } from '../../../../tools/browser-kit.mjs';

const pw = await loadPlaywright();
// 700 placed delivery groups: Oaxaca's 21 therefore represents 3%, matching the supplied tooltip.
const destinations = [
  ['US', 'CA', 300], ['US', 'WA', 290], ['MX', 'OAX', 21], ['CA', 'ON', 20],
  ['DE', 'NW', 10], ['DE', 'BB', 9], ['GB', null, 8], ['LV', null, 7],
  ['ES', null, 6], ['AU', 'WA', 11], ['AU', 'NSW', 10], ['NZ', null, 8],
];
const keys = ['US-CA', 'US-WA', 'MX-OAX', 'CA-ON', 'DE-NW', 'DE-BB', 'GB', 'LV', 'ES', 'AU-WA', 'AU-NSW', 'NZ'];
const view = (page) => page.locator('#map').getAttribute('viewBox');
const tooltip = (page) => page.locator('#tip .r').evaluateAll((rows) => Object.fromEntries(rows.map((row) => [...row.children].map((el) => el.textContent.trim()))));

function worldTest(name, run) {
  test(`World map evidence: ${name}`, { skip: UI.skip(pw), timeout: 30000 }, async () => {
    const s = await openSession(pw, `world-map-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`, {
      viewport: WIDE,
      setup: (page) => page.route(/\/console-demo\.js(?:\?.*)?$/, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: await response.text() + `
const evidenceDemoData = demoData;
demoData = (...args) => {
  const data = evidenceDemoData(...args);
  data.orgCountry = null;
  const destinations = ${JSON.stringify(destinations)};
  data.network = { ok: true, data: [] };
  data.demand = { ok: true, data: destinations.map(([country, key, n]) => ({ country, key, n })) };
  data.flows = { ok: true, data: destinations.map(([country, state, n]) => ({ country, state, n, loc: 'NO_COORDINATES' })) };
  data.customers = { ok: true, data: { cities: [], states: [
    { country: 'MX', key: 'OAX', n: 1, orders: 21, spend: 1234 },
    { country: 'US', key: 'WA', n: 2, orders: 10, spend: 500 },
    { country: 'AU', key: 'WA', n: 3, orders: 11, spend: 600 }
  ] } };
  data.exByState = { ok: true, data: [] };
  data.cases = { ok: true, data: { list: [], paths: [], via: {}, newest: null } };
  return data;
};` });
      }),
    });
    try {
      s.page.setDefaultTimeout(5000);
      // Let the initial responsive layout/recluster settle before testing pointer targets.
      await s.step(async () => {
        assert.ok(await until(s.page, '#app:not(.hide) #map [data-state="CA-ON"]', 15000), 'international map loaded');
      });
      await run(s);
      assert.deepEqual(s.problems, [], 'no browser errors, API calls or writes');
    } finally { await s.close(); }
  });
}

worldTest('plots Canada Europe and Oceania with no geocoded locations', async ({ page }) => {
  const readKeys = () => page.locator('#map [data-state]').evaluateAll((els) => els.map((el) => el.dataset.state).sort());
  assert.deepEqual(await readKeys(), [...keys].sort());
  assert.equal(await page.locator('#map [data-node]').count(), 0);
  assert.match(await page.locator('#netSub').textContent(), /^0 locations · 0 FOs routed/);
  for (const theme of ['Standard', 'Salesforce Light', 'Salesforce Dark']) {
    await page.locator('#theme .theme-btn').click();
    await page.locator(`#theme .theme-menu button:text-is("${theme}")`).click();
    assert.deepEqual(await readKeys(), [...keys].sort(), theme);
    await page.locator('#legend [data-state="AU-NSW"]').focus();
    assert.equal(await page.locator('#tip > b').textContent(), 'New South Wales, AU', `${theme}: mainland NSW label`);
    for (const key of keys) {
      const coordinates = await page.locator(`#map [data-state="${key}"] circle`).evaluate((el) => ['cx', 'cy', 'r'].map((attr) => Number(el.getAttribute(attr))));
      assert.ok(coordinates.every(Number.isFinite) && coordinates[2] > 0, `${theme}: ${key} has finite geometry`);
    }
  }
});

worldTest('Oaxaca tooltip agrees for mouse and keyboard and separates WA countries', async ({ page }) => {
  await page.locator('#map [data-state="MX-OAX"] circle').hover();
  await page.locator('#tip:not(.hide)').waitFor();
  assert.equal(await page.locator('#tip > b').textContent(), 'Oaxaca, MX');
  const expected = { 'Delivery groups': '21 · 3%', 'Fulfillment orders': '21', Customers: '1 · $1,234.00', 'Open exceptions': '0', Cases: '0' };
  assert.deepEqual(await tooltip(page), expected);
  await page.locator('#layers').getByRole('button', { name: 'Demand', exact: true }).focus();
  await page.locator('#legend [data-state="MX-OAX"]').focus();
  assert.deepEqual(await tooltip(page), expected, 'keyboard legend focus exposes the same facts');
  for (const [key, count, customers] of [['US-WA', '290', '2 · $500.00'], ['AU-WA', '11', '3 · $600.00']]) {
    await page.locator(`#legend [data-state="${key}"]`).focus();
    const facts = await tooltip(page);
    assert.equal(facts['Fulfillment orders'], count, key);
    assert.equal(facts.Customers, customers, key);
    assert.match(await page.locator('#tip > b').textContent(), new RegExp(key.slice(0, 2) + '$'));
  }
  await page.locator('#layers').getByRole('button', { name: 'Fulfillment', exact: true }).click();
  assert.equal(await page.locator('#legend [data-state="MX-OAX"] .num').textContent(), '21', 'destination totals survive missing origin coordinates');
});

worldTest('regional presets and keyboard reset retain international demand totals', async ({ page, step }) => {
  const fitted = await view(page);
  assert.equal(await page.locator('#mapPresets [data-region="fit"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#mapPresets [data-region="org"]').isVisible(), false);
  const counts = () => page.locator('#legend .row[data-state]').allTextContents();
  const initialCounts = await counts();
  for (const region of ['world', 'americas', 'europe', 'apac']) {
    const button = page.locator(`#mapPresets [data-region="${region}"]`);
    await button.focus();
    await step(() => page.keyboard.press('Enter'));
    assert.equal(await button.getAttribute('aria-pressed'), 'true', region);
    assert.deepEqual(await counts(), initialCounts, `${region}: counts preserved`);
  }
  await page.locator('#zoom [data-z="reset"]').click();
  assert.equal(await view(page), fitted);
  await step(() => page.locator('#zoom [data-z="in"]').click());
  assert.notEqual(await view(page), fitted);
  await page.locator('#map').focus();
  await step(() => page.keyboard.press('0'));
  assert.equal(await view(page), fitted, '0 refits current international destinations');
  assert.deepEqual(await counts(), initialCounts);
});
