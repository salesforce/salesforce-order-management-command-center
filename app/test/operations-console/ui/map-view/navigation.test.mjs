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
import { UI, WIDE, NARROW, loadPlaywright, openSession, until } from '../../../../tools/browser-kit.mjs';

const pw = await loadPlaywright();

for (const viewport of [WIDE, NARROW]) test(`Console: ${viewport.width}px sidebar shows ten views and keeps the retired Service route out`, { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, `console-navigation-${viewport.width}`, { path: '/?demo=1&mode=limits#service/DACC00000000000', viewport });
  const { page } = s;
  try {
    assert.ok(await until(page, '#app:not(.hide):not(.loading) #kpis .kpi', 15000), 'the Operations Console drew');
    assert.deepEqual(await page.locator('#mode a .ux-nav-label').allTextContents(), ['Overview', 'Orders', 'Customers', 'Fulfillment', 'Payments', 'Service', 'Returns', 'Products', 'Policies', 'Limits']);
    assert.equal(await page.locator('#pageNav [data-page-link]').count(), 0, 'Overview detail shortcuts stay on Overview');
    assert.equal(await page.locator('#mode [data-m="service"]').evaluate((link) => link.hash), '#service-analytics');
    assert.equal(await page.locator('#service').count(), 0);
    assert.equal(new URL(page.url()).hash, '', 'a saved Service URL falls back to the Operations Console');
    assert.equal(new URL(page.url()).searchParams.has('mode'), false, 'the retired route removes a conflicting legacy mode query');
    assert.equal(await page.locator('#mode [aria-current="page"]').getAttribute('data-m'), 'console');

    await page.reload();
    assert.ok(await until(page, '#app:not(.hide):not(.loading) #kpis .kpi', 15000), 'the Operations Console drew after refresh');
    assert.equal(await page.locator('#mode [aria-current="page"]').getAttribute('data-m'), 'console');

    for (const mode of ['orders', 'customers', 'fulfillment', 'payments', 'service', 'returns', 'products', 'policies', 'limits', 'console']) {
      await page.keyboard.press('v');
      await page.waitForFunction((value) => document.querySelector('#mode [aria-current="page"]')?.dataset.m === value, mode);
    }
    await page.getByRole('link', { name: 'Limits', exact: true }).click();
    await page.evaluate(() => { location.hash = '#service'; });
    await page.waitForFunction(() => location.hash === '' && document.querySelector('#mode [aria-current="page"]')?.dataset.m === 'console');
    assert.deepEqual(s.problems, [], 'no page errors, org calls, or writes');
  } finally { await s.close(); }
});

test('Sidebar links can be opened directly without carrying another view or order drawer', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'sidebar-native-links', { path: '/?demo=1&lang=en&mode=limits&order=DEMO00000000100&view=timeline' });
  const { page } = s;
  const href = (mode) => page.locator(`#mode [data-m="${mode}"]`).evaluate((link) => link.href);
  try {
    await page.locator('#lOdo').waitFor();
    await page.locator('#oTabs [data-v="timeline"][aria-selected="true"]').waitFor();
    const overview = new URL(await href('console'));
    const payment = new URL(await href('payments'));
    assert.equal(overview.search, '?demo=1&lang=en');
    assert.equal(overview.hash, '');
    assert.equal(payment.search, overview.search);
    assert.equal(payment.hash, '#payments');
    await page.goto(overview.href);
    await page.locator('#kpis .kpi').first().waitFor();
    assert.ok(await page.locator('#drawer').isHidden());
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('A short sidebar reveals the active link after opening a deep link', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'sidebar-active-deep-link', { path: '/?demo=1#policies', viewport: { width: 390, height: 560 } });
  const { page } = s;
  try {
    await page.locator('#pPolReturn').waitFor();
    const active = page.locator('#mode [aria-current="page"]');
    const inRail = () => active.evaluate((link) => {
      const { top, bottom } = link.getBoundingClientRect();
      const viewport = link.closest('nav').getBoundingClientRect();
      return top >= viewport.top && bottom <= viewport.bottom;
    });
    assert.equal(await active.getAttribute('data-m'), 'policies');
    assert.ok(await inRail(), 'the active Policies link is visible even when it is below the initial fold');
    await page.locator('#navToggle').click();
    assert.ok(await inRail(), 'the expanded sidebar keeps the active link visible');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Overview links expose the dedicated Operations pages without adding sidebar shortcuts', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'overview-page-links', { path: '/?demo=1' });
  const { page } = s;
  const pages = {
    exceptions: '#exList .item[data-id]',
    orders: '#stream tbody tr',
    'fulfillment-orders': '#stream tbody tr',
    locations: '#map',
  };
  try {
    await page.locator('#kpis .kpi').first().waitFor();
    assert.equal(await page.locator('#pageNav [data-page-link]').count(), 0, 'Overview detail shortcuts stay on Overview');
    for (const [id, panel] of Object.entries(pages)) {
      await page.locator(`.ux-overview-pages [data-page-link="${id}"]`).click();
      await page.waitForURL((url) => url.hash === `#${id}`);
      await page.locator(`#app[data-page="${id}"] ${panel}`).first().waitFor();
      await page.goBack();
      await page.waitForURL((url) => url.hash === '');
      await page.locator('#app[data-page="overview"] #kpis .kpi').first().waitFor();
    }
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Console pages show their data and support browser history, reload, and shared drawers', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'operations-pages', { path: '/?demo=1#exceptions' });
  const { page, step } = s;
  const titles = { exceptions: 'Exceptions', orders: 'Orders', 'fulfillment-orders': 'Fulfillment Orders', locations: 'Locations' };
  const visit = (id) => step(() => page.evaluate((pageId) => { location.hash = '#' + pageId; }, id));
  async function check(id, panel) {
    await page.waitForURL((url) => url.hash === '#' + id);
    await page.locator(`#app[data-page="${id}"] ${panel}`).first().waitFor();
    assert.equal(await page.locator('#pageTitle').innerText(), titles[id]);
    assert.ok(await page.locator('#kpis').isHidden());
  }
  try {
    await check('exceptions', '#exList .item[data-id]');
    await step(() => page.reload());
    await check('exceptions', '#exList .item[data-id]');
    await step(() => page.locator('#exList .item[data-id]').first().click());
    await page.locator('#drawer:not(.hide)').waitFor();
    await page.keyboard.press('Escape');

    await visit('orders');
    await check('orders', '#stream tbody tr');
    await step(() => page.reload());
    await check('orders', '#stream tbody tr');
    assert.equal(await page.locator('#stream th').first().textContent(), 'Order');
    await step(() => page.locator('#stream tbody tr[data-id]').first().click());
    await page.locator('#oTabs').waitFor();
    await step(() => page.locator('#drawer [data-loc]').first().click());
    await check('locations', '#map [data-node][aria-pressed="true"]');
    assert.match(await page.locator('#focus').innerText(), /Dallas DC/);
    await page.goBack();
    await check('orders', '#stream tbody tr');

    await visit('fulfillment-orders');
    await check('fulfillment-orders', '#stream tbody tr');
    await step(() => page.reload());
    await check('fulfillment-orders', '#stream tbody tr');
    assert.equal(await page.locator('#stream th').first().textContent(), 'Fulfillment order');
    await step(() => page.locator('#stream tbody tr[data-id]').first().click());
    await step(() => page.locator('#drawer [data-loc]').click());
    await check('locations', '#map [data-node][aria-pressed="true"]');
    assert.match(await page.locator('#focus').innerText(), /Dallas DC/);
    assert.ok(await page.locator('#drawer').isHidden());
    await check('locations', '#map');
    assert.ok(await page.locator('#stream').isHidden());
    await page.reload();
    await check('locations', '#map');

    await page.goBack();
    await check('fulfillment-orders', '#stream tbody tr');
    await page.goForward();
    await check('locations', '#map');

    await page.evaluate(() => { location.hash = '#dashboard/service'; });
    await page.locator('#mode [data-m="service"][aria-current="page"]').waitFor();
    await page.goBack();
    await check('locations', '#map');
    await page.goForward();
    await page.locator('#mode [data-m="service"][aria-current="page"]').waitFor();
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Browser Back restores a shared order URL and its selected drawer tab', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'operations-shared-order', { path: '/?demo=1&order=DEMO00000000100&view=timeline#orders' });
  const { page } = s;
  const timeline = page.locator('#oTabs [data-v="timeline"][aria-selected="true"]');
  try {
    await timeline.waitFor();
    await page.evaluate(() => { location.hash = '#exceptions'; });
    await page.locator('#app[data-page="exceptions"]').waitFor();
    await timeline.waitFor();
    await page.goBack();
    await page.locator('#app[data-page="orders"]').waitFor();
    await timeline.waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#locations'; });
    assert.equal(new URL(page.url()).searchParams.has('order'), true);
    await page.goBack();
    await timeline.waitFor();
    assert.equal(new URL(page.url()).hash, '#orders');
    await page.goForward();
    await timeline.waitFor();
    assert.equal(new URL(page.url()).hash, '#locations');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Console settings and refresh are keyboard accessible on narrow screens', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'console-settings-narrow', { viewport: { width: 390, height: 844 } });
  const { page } = s;
  try {
    assert.ok(await until(page, '#app:not(.hide):not(.loading) #kpis .kpi', 15000));
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    const interval = page.locator('#every');
    const popover = page.locator('#consoleSettings');
    const fits = (locator) => locator.evaluate((element) => {
      const { left, right } = element.getBoundingClientRect();
      return left >= 0 && right <= innerWidth;
    });
    assert.ok(await fits(page.locator('#pageNav')));
    assert.ok(await interval.isHidden());
    await settings.focus();
    await page.keyboard.press('Enter');
    assert.equal(await settings.getAttribute('aria-expanded'), 'true');
    assert.ok(await fits(popover));
    assert.ok(await interval.evaluate((element) => element === document.activeElement));
    await page.keyboard.press('v');
    assert.equal(await page.locator('#mode [aria-current="page"]').getAttribute('data-m'), 'console');
    await interval.selectOption('300');
    assert.equal(await page.locator('#live').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    assert.ok(await popover.isHidden());
    assert.ok(await settings.evaluate((element) => element === document.activeElement));

    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await popover.isHidden(), 'tabbing past Settings closes the panel');

    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    assert.ok(await page.locator('#mode [data-m="limits"]').evaluate((element) => element === document.activeElement), 'Settings follows the sidebar navigation in DOM order');
    await refresh.focus();
    const tip = page.locator('.refresh-tip');
    assert.ok(await tip.isVisible());
    await refresh.hover();
    await page.keyboard.press('Escape');
    assert.ok(await tip.isHidden());
    await page.mouse.move(2, 2);
    assert.ok(await refresh.evaluate((element) => element.matches(':focus-visible')));
    assert.ok(await tip.isHidden(), 'pointer exit does not reset Escape while keyboard focus remains');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await tip.isVisible(), 'the tooltip returns on a new focus visit');
    const range = page.locator('#range [aria-pressed="true"]');
    assert.equal(await range.getAttribute('data-v'), '90d');
    await page.keyboard.press('Enter');
    await page.locator('#app:not(.loading) #updated').waitFor();
    assert.match(await page.locator('#updated').innerText(), /Updated/);

    await settings.focus();
    await refresh.hover();
    assert.ok(await tip.isVisible());
    await tip.hover();
    assert.ok(await tip.isVisible(), 'the tooltip stays open when the pointer moves onto it');
    await page.keyboard.press('Escape');
    assert.ok(await tip.isHidden(), 'Escape hides a hovered tooltip when focus is elsewhere');

    await page.evaluate(() => { location.hash = '#locations'; });
    await page.locator('#map').waitFor();
    assert.ok(await fits(page.locator('#layers')));
    assert.ok(await fits(page.locator('#legend')));
    assert.ok((await page.locator('#map').boundingBox()).width >= 280, 'the reserved sidebar rail leaves the narrow map usable');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Navigation exits a full-screen map and cancels a pending full-screen fallback', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'locations-full-screen-navigation', { path: '/?demo=1#locations' });
  const { page } = s;
  const map = page.locator('.network-zone');
  const full = page.locator('#zoom [data-z="full"]');
  try {
    await page.locator('#map .land').first().waitFor();
    await full.click();
    await page.waitForFunction(() => document.querySelector('#zoom [data-z="full"]').getAttribute('aria-pressed') === 'true');
    await page.keyboard.press('v');
    await page.waitForFunction(() => !document.fullscreenElement && document.querySelector('#app').classList.contains('dashmode'));
    await page.goBack();
    await map.waitFor();
    assert.equal(await full.getAttribute('aria-pressed'), 'false');

    await map.evaluate((zone) => { zone.requestFullscreen = undefined; });
    await full.click();
    assert.equal(await full.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => { location.hash = '#orders'; });
    await page.locator('#app[data-page="orders"]').waitFor();
    assert.equal(await full.getAttribute('aria-pressed'), 'false');
    await page.goBack();
    await map.waitFor();
    assert.equal(await full.getAttribute('aria-pressed'), 'false');

    await map.evaluate((zone) => { zone.requestFullscreen = () => new Promise(() => {}); });
    await page.clock.install();
    await full.click();
    await page.evaluate(() => { location.hash = '#orders'; });
    await page.locator('#app[data-page="orders"]').waitFor();
    await page.clock.fastForward(500);
    await page.goBack();
    await map.waitFor();
    assert.equal(await full.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

test('Agentforce uses Orders context without facts from the hidden map or exception queue', { skip: UI.skip(pw) }, async () => {
  const s = await openSession(pw, 'operations-agent-page-context', { path: '/?demo=1#locations' });
  const { page, step } = s;
  try {
    await step(() => page.locator('#layers [data-l="inventory"]').click());
    await step(() => page.locator('#pq').fill('NW-4471-BL-10'));
    await step(() => page.locator('#pres [role="option"]').click());
    await step(() => page.locator('#agentBtn').click());
    const context = page.locator('#agentPanel .agent-ctx');
    assert.match(await context.getAttribute('title'), /Product on the map/);
    await step(() => page.evaluate(() => { location.hash = '#orders'; }));
    assert.match(await context.innerText(), /Orders/);
    const facts = await context.getAttribute('title');
    assert.match(facts, /Page: Orders/);
    assert.doesNotMatch(facts, /Product on the map|Selected on the map|Location Dallas|listed on screen/);
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});
