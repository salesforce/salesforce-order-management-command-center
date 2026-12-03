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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { panelTest, sample, fixture, open, text, facts, release, audit } from './side-panel-kit.mjs';
const pw = await loadPlaywright();
const show = (page, bucket = 'unknown') => page.evaluate((b) => { void window.__drawerUI.openOutside(b); }, bucket);
const result = (rows = []) => ({ rows, capped: false });

panelTest(pw, 'unplaced drawer handles empty, error and capped results', async ({ page }) => {
  await fixture(page, 'outside', 'unknown', { value: result() });
  await show(page);
  await page.locator('#drawer .empty').waitFor();
  assert.match(await text(page), /No matching delivery groups/);
  await fixture(page, 'outside', 'unknown', { error: '<Read failed>' });
  await show(page);
  await page.locator('#drawer .perr').waitFor();
  assert.match(await text(page), /<Read failed>/);
  assert.equal(await page.locator('#drawer script').count(), 0);
  await fixture(page, 'outside', 'unknown', { value: { ...result([{ id: 'DEMO00000000000', number: '10001', state: 'ROO', country: 'US' }]), capped: true } });
  await show(page);
  await page.locator('#drawer .pcap').waitFor();
  assert.match(await text(page), /Partial results/);
  assert.match(await text(page), /ROO, US/);
});

panelTest(pw, 'a closed or replaced unplaced drawer rejects stale responses', async ({ page }) => {
  await fixture(page, 'outside', 'unknown', { hold: true, value: result([{ number: 'STALE' }]) });
  await show(page);
  await page.waitForFunction(() => !!window.__drawerUI.gates['outside:unknown']);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await release(page, 'outside', 'unknown');
  assert.ok(await page.locator('#drawer').evaluate((el) => el.classList.contains('hide')));
  await fixture(page, 'outside', 'blank', { value: result() });
  await show(page, 'blank');
  await page.locator('#drawer .empty').waitFor();
  assert.doesNotMatch(await text(page), /STALE/);
});

panelTest(pw, 'order drawer represents Canada Mexico and EU country-only addresses', async ({ page }) => {
  const d = await sample(page, 'demoOrder', 'DEMO00000000000');
  for (const [city, state, country] of [['Toronto', 'ON', 'CA'], ['Monterrey', 'NLE', 'MX'], ['Paris', '75', 'FR'], ['Venlo', null, 'NL']]) {
    await fixture(page, 'order', d.order.Id, { value: { ...d, order: { ...d.order, BillingCity: city, BillingState: state, BillingCountry: country } } });
    await open(page, 'OrderSummary', d.order.Id);
    assert.equal((await facts(page))['Bill to'], [city,state,country].filter(Boolean).join(', '));
  }
});

panelTest(pw, 'unplaced drawer passes accessibility in all three themes', async ({ page }) => {
  for (const theme of ['Standard', 'Salesforce Light', 'Salesforce Dark']) {
    await page.keyboard.press('Escape');
    await page.locator('#theme .theme-btn').click();
    await page.locator(`#theme .theme-menu button:text-is("${theme}")`).click();
    await show(page);
    await page.locator('#drawer table').waitFor();
    await audit(page);
  }
});
