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
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import fr from '../../../../public/service-center/i18n-fr.js';
import es from '../../../../public/service-center/i18n-es.js';
import { addKit, bodies, browser, openNewOrder } from './new-order-fixture.mjs';

const audit = fileURLToPath(new URL('../../../../tools/a11y-audit.js', import.meta.url));
const THEMES = ['standard', 'slds-light', 'slds-dark', 'sf-light', 'sf-dark'];

for (const theme of THEMES) test(`New order's card and Pay Now link states pass the page audit in ${theme}`, browser, async (t) => {
  const { page, assertHealthy } = await openNewOrder(t, `new-order-audit-${theme}`, {
    theme, setup: ({ page }) => page.addInitScript({ path: audit }),
  });
  // Keep the real page policy enabled while removing transition timing from computed colors.
  await page.evaluate(() => {
    const sheet = new window.CSSStyleSheet();
    sheet.replaceSync('*{transition:none!important}');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  await addKit(page);
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme === 'standard' ? null : theme);
  const card = await page.evaluate(() => window.a11yAudit(document.querySelector('#app')));
  assert.deepEqual(card.issues, {}, `${theme}, card: ${JSON.stringify(card.issues)}`);

  await page.getByRole('radio', { name: /Pay Now link/ }).check();
  await page.getByRole('checkbox', { name: /it works once/ }).check();
  await page.getByRole('button', { name: /^Create payment link/ }).click();
  await page.locator('[data-key="link:url"]').waitFor();
  const link = await page.evaluate(() => window.a11yAudit(document.querySelector('#app')));
  assert.deepEqual(link.issues, {}, `${theme}, active link: ${JSON.stringify(link.issues)}`);
  assertHealthy();
});

// Pack text as a regex source: a translation may hold ( ? . + $ and the like.
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A pack sentence with a {total} in it, as a regex: the text either side of the amount, whatever the amount is formatted as.
const withTotal = (sentence) => new RegExp(sentence.split('{total}').map(literal).join('.*'));

// The language is the user's Salesforce language; the API keys the page sends never change with it.
for (const [language, locale, pack] of [['fr', 'fr_FR', fr], ['es', 'es_ES', es]]) test(`New order and Pay Now are in ${language}, with the same requests as in English`, browser, async (t) => {
  const { page, fixture, assertHealthy } = await openNewOrder(t, `new-order-${language}`, { query: `?lang=${language}`,
    setup: ({ fixture }) => fixture.respondNext('/api/cs/me?username=fixture%40example.com', { status: 200, json: { language, locale } }) });
  await addKit(page, { storeLabel: pack['common.store'] });
  await page.getByRole('radio', { name: new RegExp(literal(pack['oobo.payLink'])) }).check();
  await page.getByLabel(pack['oobo.linkExpires'], { exact: true }).selectOption('7d');
  await page.getByRole('checkbox', { name: withTotal(pack['oobo.linkOnce']) }).check();
  await page.getByRole('button', { name: new RegExp(`^${literal(pack['oobo.createLink'])}`) }).click();
  await page.locator('[data-key="link:url"]').waitFor();
  assert.equal(await page.getByRole('button', { name: pack['oobo.disableLink'] }).count(), 1);
  const [made] = bodies(fixture, 'paylink.create');
  assert.equal(made.expires, '7d', 'the expiry key is not translated');
  assert.equal(made.total, 305.25, 'the total is a number, not text in the language');
  assert.match(await page.locator('#work').innerText(), /305,25/, 'money follows the locale');
  assertHealthy();
});
