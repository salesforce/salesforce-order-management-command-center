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
import { test } from 'node:test';
import { UI, loadPlaywright, openSession, until } from '../../../../tools/browser-kit.mjs';

const pw = await loadPlaywright();

for (const theme of ['sf-light', 'sf-dark']) test(`V4 integration: ${theme} keeps all ten views in the left sidebar shell`, { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, `v4-main-views-${theme}`, { path: `/?demo=1&theme=${theme}`, viewport: { width: 1440, height: 1000 } });
  const { page } = s;
  try {
    assert.ok(await until(page, '#app:not(.hide):not(.loading) #kpis .kpi', 15000));
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    assert.deepEqual(await page.locator('#mode .ux-nav-label').allTextContents(), ['Overview', 'Orders', 'Customers', 'Fulfillment', 'Payments', 'Service', 'Returns', 'Products', 'Policies', 'Limits']);
    assert.equal(await page.locator('#pageTitle').isVisible(), false, 'the selected Overview sidebar item is the only overview heading');
    assert.notEqual(await page.locator('#mode [data-m="console"] .ux-nav-icon').innerHTML(), await page.locator('#mode [data-m="customers"] .ux-nav-icon').innerHTML(), 'Customers has its own icon');
    assert.equal(await page.locator('#pageNav [data-page-link]').count(), 0, 'Overview detail shortcuts stay on Overview');
    assert.equal(await page.locator('.ux-sidebar #orgDot').count(), 1);
    assert.equal(await page.locator('.ux-sidebar #logout').count(), 1);
    assert.equal(await page.locator('.ux-sidebar #every').count(), 1, 'auto-refresh remains in the sidebar settings');
    assert.deepEqual(await page.locator('.ux-account-actions .ux-side-action').allTextContents(), ['Settings', 'Connect org']);
    assert.deepEqual(await page.locator('#mode a').evaluateAll((links) => links.map((link) => link.title)), ['Overview', 'Orders', 'Customers', 'Fulfillment', 'Payments', 'Service', 'Returns', 'Products', 'Policies', 'Limits'], 'collapsed sidebar icons retain their visible labels as hover labels');
    assert.deepEqual(await page.locator('.ux-account-actions .ux-side-action').evaluateAll((buttons) => buttons.map((button) => button.title)), ['Settings', 'Connect org'], 'sidebar account icons retain their visible labels as hover labels');
    assert.equal(await page.locator('.ux-account > .ux-org-status').count(), 1, 'sample-data status is separate from sidebar actions');
    const accountAlignment = await page.evaluate(() => {
      const left = (selector) => Math.round(document.querySelector(selector).getBoundingClientRect().left);
      return {
        settingsIcon: left('#theme .ux-nav-icon'), connectIcon: left('#logout .ux-nav-icon'),
        settingsLabel: left('#theme .ux-action-label'), connectLabel: left('#logoutLabel'), statusLabel: left('#orgName'),
      };
    });
    assert.equal(accountAlignment.settingsIcon, accountAlignment.connectIcon, 'account action icons align');
    assert.equal(accountAlignment.settingsLabel, accountAlignment.connectLabel, 'account action labels align');
    assert.equal(accountAlignment.statusLabel, accountAlignment.connectLabel, 'sample-data status aligns with account labels');
    assert.equal(await page.locator('.top #orgDot,.top #logout,.top #every').count(), 0);
    await page.locator('#theme .theme-btn').click();
    assert.equal(await page.locator('#consoleSettings').isVisible(), true);
    if (theme !== 'sf-light') assert.notEqual(await page.locator('#every').evaluate((select) => getComputedStyle(select).backgroundColor), 'rgb(255, 255, 255)', 'refresh rate uses the active dark theme surface');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => {
      const layer = (selector) => Number(getComputedStyle(document.querySelector(selector)).zIndex);
      return layer('.top') < layer('.ux-sidebar') && layer('.ux-sidebar') < layer('#scrim');
    }), true, 'the sidebar layers above the header but below a modal scrim');
    assert.equal(await page.locator('#uxExceptionMix,#uxTableUi').count(), 0, 'main does not receive added overview or table controls');
    assert.deepEqual(await page.locator('.grid > .zone').evaluateAll((zones) => zones.map((zone) => zone.className)), ['zone network-zone', 'zone exceptions-zone', 'zone activity-zone', 'zone'], 'Operations Console preserves main’s panel order');
    assert.equal(await page.locator('#mapwrap > #zoom').count(), 1, 'main’s map controls stay with the map');
    const panelLayout = await page.evaluate(() => {
      const details = (selector) => { const element = document.querySelector(selector); return { height: Math.round(element.getBoundingClientRect().height), client: element.clientHeight, scroll: element.scrollHeight, overflow: getComputedStyle(element).overflowY }; };
      return { map: details('.network-zone'), exceptions: details('.exceptions-zone'), exceptionList: details('#exList') };
    });
    assert.deepEqual(panelLayout.map, { height: 460, client: 458, scroll: 458, overflow: 'hidden' }, 'Operations Map retains main’s fixed-height panel');
    assert.deepEqual(panelLayout.exceptions, { height: 460, client: 458, scroll: 458, overflow: 'hidden' }, 'Exception Queue retains main’s fixed-height panel');
    assert.ok(panelLayout.exceptionList.scroll > panelLayout.exceptionList.client, 'Exception Queue scrolls its rows within the fixed panel');
    assert.deepEqual(await page.locator('#kpis .v').allTextContents(), ['312', '$58,210.00', '26', '9', '4', '3', '19'], 'main figures are retained');
    assert.equal(await page.locator('#exList .item').count(), 26, 'main exception records are retained');
    assert.equal(await page.locator('#stream tbody tr[data-id]').count(), 50, 'main activity rows are retained');

    await page.locator('#mode [data-m="customers"]').click();
    await page.locator('#dash:not(.hide) #pTopSpend').first().waitFor();
    assert.equal(new URL(page.url()).hash, '#customers');
    await page.locator('#mode [data-m="limits"]').click();
    await page.locator('#limits:not(.hide) #lOdo').waitFor();
    assert.equal(new URL(page.url()).hash, '#limits');
    await page.locator('#mode [data-m="console"]').click();
    await page.locator('#kpis .kpi').first().waitFor();
    assert.equal(new URL(page.url()).hash, '');
    assert.deepEqual(s.problems, [], 'no page errors, org calls, or writes');
  } finally { await s.close(); }
});

for (const width of [1024, 390]) test(`V4 integration: the main views and sidebar controls fit ${width}px`, { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, `v4-width-${width}`, { path: '/?demo=1&theme=sf-light', viewport: { width, height: 1000 } });
  const { page } = s;
  try {
    await page.locator('#kpis .kpi').first().waitFor();
    const expanded = async () => page.locator('#navToggle').getAttribute('aria-expanded');
    const navWidth = async () => page.locator('.ux-sidebar').evaluate((el) => el.getBoundingClientRect().width);
    const chooseRange = async (value) => {
      await page.locator(`#range [data-v="${value}"]`).click();
      await page.locator(`#range [data-v="${value}"].on`).waitFor();
    };
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await expanded(), width <= 700 ? 'false' : 'true');
    assert.equal(await navWidth(), width <= 700 ? 68 : 256);
    if (width <= 700) await chooseRange('today');
    await page.locator('#navToggle').click();
    assert.equal(await expanded(), width <= 700 ? 'true' : 'false');
    assert.equal(await navWidth(), width <= 700 ? 256 : 68, 'the visual width follows the announced toggle state');
    if (width <= 700) {
      assert.equal(await page.locator('#logoutLabel').evaluate((label) => parseFloat(getComputedStyle(label).fontSize) > 0), true, 'the expanded mobile sidebar keeps the Connect org label visible');
      const targets = await page.locator('#navToggle,#zoom button').evaluateAll((elements) => elements.map((element) => {
        const { width, height } = element.getBoundingClientRect();
        return { width, height };
      }));
      assert.equal(targets.every(({ width, height }) => width >= 44 && height >= 44), true, 'sidebar and map controls retain 44px mobile hit targets');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('.ux-sidebar').evaluate((sidebar) => sidebar.contains(document.activeElement)), true, 'Tab stays in the expanded mobile drawer');
      await page.keyboard.press('Escape');
      assert.equal(await expanded(), 'false', 'Escape returns the narrow sidebar to its reserved rail');
      assert.equal(await page.locator('#navToggle').evaluate((toggle) => toggle === document.activeElement), true, 'Escape restores focus to the drawer toggle');
      assert.equal(await navWidth(), 68);
      await chooseRange('7d');
      await page.locator('#navToggle').click();
      await page.locator('#mode [data-m="customers"]').click();
      await page.locator('#dash:not(.hide)').waitFor();
      assert.equal(await expanded(), 'false', 'view navigation dismisses the narrow drawer');
      await page.locator('#mode [data-m="console"]').click();
      await page.locator('#kpis .kpi').first().waitFor();
    }
    await page.locator('#mode [data-m="customers"]').click();
    await page.locator('#dash:not(.hide)').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.locator('#mode [data-m="limits"]').click();
    await page.locator('#limits:not(.hide)').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Operations themes migrate old preferences without changing the standalone Service preference', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'v4-theme-migration', { path: '/?demo=1', setup: async (page) => {
    await page.addInitScript(() => { if (!sessionStorage.getItem('theme-fixture')) { localStorage.setItem('omc.theme', 'slds-dark'); sessionStorage.setItem('theme-fixture', '1'); } });
  } });
  try {
    await s.page.locator('#kpis .kpi').first().waitFor();
    assert.equal(await s.page.locator('html').getAttribute('data-theme'), 'sf-dark');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.theme')), 'slds-dark');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.theme.v2')), 'sf-dark');
    await s.page.locator('#theme .theme-btn').click();
    assert.deepEqual(await s.page.locator('#theme [data-theme-v]').allTextContents(), ['Light', 'Dark']);
    await s.page.locator('#theme [data-theme-v="sf-light"]').click();
    await s.page.reload();
    await s.page.locator('#kpis .kpi').first().waitFor();
    assert.equal(await s.page.locator('html').getAttribute('data-theme'), 'sf-light');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.theme')), 'slds-dark');
    await s.page.goto(s.url + '/design/');
    await s.page.locator('[data-theme="sf-dark"]').click();
    const colours = s.page.locator('#colours');
    for (const tone of ['signal', 'green', 'amber', 'red']) {
      assert.equal(await colours.getByText(`--${tone}-ink`, { exact: true }).count(), 1);
      assert.equal(await colours.getByText(`--${tone}-fill`, { exact: true }).count(), 1);
    }
    assert.equal(await s.page.locator('html').getAttribute('data-theme'), 'sf-dark');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.designTheme')), 'sf-dark');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.theme')), 'slds-dark');
    assert.equal(await s.page.evaluate(() => localStorage.getItem('omc.theme.v2')), 'sf-light');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});
