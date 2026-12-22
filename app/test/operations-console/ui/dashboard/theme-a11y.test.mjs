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
/* Theme tokens and the existing accessibility audit cover every domain, not a full period × theme cross product. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPlaywright } from "../../../../tools/browser-kit.mjs";
import { dashTest, chooseDomain } from "./dashboard-kit.mjs";
const pw = await loadPlaywright();
const audit = fileURLToPath(new URL("../../../../tools/a11y-audit.js", import.meta.url));
const domains = ['orders', 'customers', 'fulfillment', 'payments', 'service', 'returns', 'products', 'policies'];
dashTest(pw, 'fulfillment', 'theme changes redraw token-driven donut geometry', async ({ page }) => {
  await page.addStyleTag({ content: ':root[data-theme="sf-dark"]{--chart-ring:18px}' });
  const ring = page.locator('#pFulfill .dn-track');
  const before = await ring.getAttribute('stroke-width');
  await page.locator('#theme .theme-btn').click();
  await page.locator('#theme [data-theme-v="sf-dark"]').click();
  await page.waitForFunction((old) => document.querySelector('#pFulfill .dn-track')?.getAttribute('stroke-width') !== old, before);
  const geometry = await ring.evaluate((node) => ({ drawn: Number(node.getAttribute('stroke-width')), token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chart-ring')) }));
  assert.equal(geometry.drawn, geometry.token);
});
// Keep the immutable case identities for the migrated preferences while asserting their V4 target palettes.
const themes = [{ name: 'standard', theme: 'sf-light' }, { name: 'slds-light', theme: 'sf-light' }, { name: 'slds-dark', theme: 'sf-dark' }];
for (const { name, theme } of themes) dashTest(pw, 'orders', `${name} tokens and accessibility on every domain`, async ({ page }) => {
  await page.addScriptTag({ path: audit });
  await page.locator('#theme .theme-btn').click();
  await page.locator(`#theme [data-theme-v="${theme}"]`).click();
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), theme);
  for (const domain of domains) {
    await chooseDomain(page, domain);
    if (domain === 'policies') await page.locator('#pPolReturn').waitFor();
    const found = await page.evaluate(() => window.a11yAudit(document.querySelector('#dash')));
    assert.deepEqual(found.issues, {}, `${theme}/${domain}: ${JSON.stringify(found.issues)}`);
    const components = await page.evaluate((domain) => {
      const resolve = (token, property) => { const e = document.createElement('i'); e.style[property] = `var(${token})`; document.body.append(e); const value = getComputedStyle(e)[property]; e.remove(); return value; };
      const checks = [['#dash', 'color', '--ink'], ['#dGrid .zone', 'backgroundColor', '--card-bg'], ['#dGrid .zone > h2', 'borderBottomColor', '--line']];
      if (domain === 'orders') checks.push(['#dTiles .kpi', 'backgroundColor', '--card-bg'], ['#dTiles .kpi .v', 'color', '--ink']);
      else checks.push(['#mode [aria-current="page"]', 'color', '--ink']);
      if (domain === 'products') checks.push(
        ['#pProdRev .bar i', 'backgroundColor', '--green-fill'],
        ['#pProdCancel .bar i', 'backgroundColor', '--red-fill'],
        ['#pProdReturn .bar i', 'backgroundColor', '--amber-fill'],
      );
      return checks.map(([selector, property, token]) => [selector, getComputedStyle(document.querySelector(selector))[property], resolve(token, property)]);
    }, domain);
    for (const [component, got, want] of components) assert.equal(got, want, `${theme}/${domain}: ${component} uses its token`);
  }
  await page.reload();
  await page.locator('#pPolReturn').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('omc.theme.v2')), theme);
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), theme);
});
