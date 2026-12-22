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
import { loadPlaywright, UI, T0 } from '../../../../tools/browser-kit.mjs';
import { connected, hold, json, localReads, ORDER, ready, session, signedOut, USER } from '../../../support/operations-console/authentication.mjs';
import { DEMO_PRODUCTS, demoDash, demoData, demoInventory } from '../../../../public/operations-console/console-demo.js';

const pw = await loadPlaywright(), options = { skip: UI.skip(pw), timeout: 45000 };

test('Command local: keyboard sign-in opens the requested order tab and Disconnect keeps the address', options, async (t) => {
  const path = `/?auth=server&order=${ORDER}&view=activity`;
  const firstPoll = hold();
  t.after(() => firstPoll.release(json({ connected: false })));
  let statusReads = 0;
  const s = await session(t, pw, 'command-auth-local', {
    path, theme: 'slds-dark',
    setup: async (page) => { await page.clock.install({ time: T0 }); await page.clock.pauseAt(T0 + 1000); },
    handle(call) {
      if (call.local && call.method === 'GET' && call.path === '/api/status') {
        statusReads++;
        if (statusReads === 1) return json({ connected: false, alias: 'fixture-org' });
        if (statusReads === 2) return firstPoll.respond();
        return json(connected);
      }
      if (call.local && call.method === 'POST' && ['/api/login', '/api/logout'].includes(call.path)) return json({ ok: true });
      return localReads(call);
    },
  });
  const { page } = s;
  await signedOut(page);
  const alias = page.locator('#aliasName');
  await alias.getByText('fixture-org', { exact: true }).waitFor({ state: 'attached' });
  const domain = page.locator('#customUrl');
  await domain.fill('https://fixture.my.salesforce.com');
  await domain.press('Tab');
  assert.equal(await page.locator('[data-env=custom]').evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.locator('#gateWait').waitFor();
  await page.clock.runFor(2000);
  await firstPoll.started;
  assert.equal(await page.locator('#app').isVisible(), false);
  const poll = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/status');
  firstPoll.release(json({ connected: false, loginInProgress: true }));
  await (await poll).finished();
  await page.clock.runFor(2000);
  await ready(page);
  assert.equal(await page.locator('#orgName').innerText(), USER);
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'sf-dark', 'the legacy preference migrates to Dark through sign-in');
  assert.equal(await page.evaluate(() => localStorage.getItem('omc.theme')), 'slds-dark', 'the standalone Service preference is preserved');
  await page.getByRole('tab', { name: 'Activity', selected: true }).waitFor();
  await page.locator('#drawer .hd b').waitFor();
  assert.equal(await page.locator('#gateWait').isVisible(), false);
  await page.keyboard.press('Escape');
  await page.locator('#drawer').waitFor({ state: 'hidden' });
  await page.locator('#logout').click();
  await signedOut(page);
  assert.equal(page.url(), s.url + path);
  assert.deepEqual(s.calls.filter(({ method }) => method !== 'GET').map(({ address, method }) => [method, address.pathname + address.search]), [
    ['POST', '/api/login?env=custom&url=https%3A%2F%2Ffixture.my.salesforce.com'], ['POST', '/api/logout'],
  ]);
  s.healthy();
});

for (const { label, status, extra, gate } of [
  { label: 'expired session', status: 401, extra: {}, gate: true },
  { label: 'blocked org', status: 409, extra: { orgBlocked: true }, gate: true },
  { label: 'unrelated conflict', status: 409, extra: { kind: 'conflict' }, gate: false },
]) test(`Command local: ${label} ${gate ? 'returns to sign-in' : 'stays in the view and can be retried'}`, options, async (t) => {
  let failNext = false, retryData;
  const s = await session(t, pw, `command-auth-${label.replaceAll(' ', '-')}`, { path: '/?lang=en', handle(call) {
    if (call.local && call.method === 'GET') {
      if (call.path === '/api/status') return json({ ...connected, alias: 'fixture' });
      if (call.path === '/api/console') {
        if (failNext) {
          failNext = false;
          return json({ error: label, ...extra }, status);
        }
        if (retryData) return json(retryData);
      }
    }
    return localReads(call);
  } });
  const { page } = s;
  await ready(page);
  const stream = page.locator('#stream tbody');
  const data = await stream.innerText();
  failNext = true;
  await page.locator('#refresh').click();
  if (gate) {
    await signedOut(page, label);
    assert.equal(await page.locator('#banner').isVisible(), false);
  } else {
    const banner = page.locator('#banner');
    await banner.getByText(label, { exact: false }).waitFor();
    assert.equal(await page.locator('#gate').isVisible(), false);
    assert.equal(await stream.innerText(), data);
    const retriedOrderNumber = '99001234';
    retryData = demoData();
    retryData.stream.data[0].OrderNumber = retriedOrderNumber;
    const updatedOrder = stream.getByText(retriedOrderNumber, { exact: true });
    assert.equal(await updatedOrder.count(), 0);
    await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.origin === new URL(s.url).origin && url.pathname === '/api/console'
          && response.request().method() === 'GET' && response.ok();
      }, { timeout: 8000 }),
      banner.getByRole('button', { name: 'Retry', exact: true }).click(),
    ]);
    await banner.waitFor({ state: 'hidden' });
    await ready(page);
    await updatedOrder.waitFor();
    assert.equal(await page.locator('#refresh').evaluate((el) => el === document.activeElement), true);
  }
  s.healthy();
});

test('Command local: settings and initial data arriving after Disconnect leave the gate and deep link untouched', options, async (t) => {
  const settings = hold(), data = hold();
  const remembered = { language: 'en', locale: 'en_US' };
  const path = `/?order=${ORDER}&view=timeline`;
  t.after(() => { settings.release(json(remembered)); data.release(json(demoData())); });
  const s = await session(t, pw, 'command-auth-disconnect-in-flight', {
    path,
    setup: (page) => page.addInitScript((preferences) => {
      localStorage.setItem('omc.lang', JSON.stringify(preferences));
      const fetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (new URL(response.url).pathname === '/api/me') {
          const json = response.json.bind(response);
          response.json = async () => {
            const body = await json();
            // Assert after the app's response promise callbacks, even when the repaint is skipped.
            setTimeout(() => { window.settingsDelivered = true; }, 0);
            return body;
          };
        }
        return response;
      };
    }, remembered),
    handle(call) {
      if (call.local && call.method === 'GET' && call.path === '/api/status') return json({ ...connected, alias: 'fixture' });
      if (call.local && call.method === 'GET' && call.path === '/api/me') return settings.respond();
      if (call.local && call.method === 'GET' && call.path === '/api/console') return data.respond();
      if (call.local && call.method === 'POST' && call.path === '/api/logout') return json({ ok: true });
      return localReads(call);
    },
  });
  const { page } = s;
  await Promise.all([settings.started, data.started]);
  await page.locator('#app.loading #logout').click();
  await signedOut(page);
  await page.evaluate(() => {
    const app = document.querySelector('#app');
    window.appShownAgain = false;
    // Detect even a brief reappearance between the final UI assertions.
    new MutationObserver((records) => {
      if (!app.classList.contains('hide') || records.some(({ oldValue }) => !oldValue.split(/\s+/).includes('hide'))) window.appShownAgain = true;
    }).observe(app, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  });
  settings.release(json({ language: 'fr', locale: 'fr_FR' }));
  data.release(json(demoData()));
  await page.waitForFunction(() => window.settingsDelivered && !document.querySelector('#app').classList.contains('loading'));
  await signedOut(page);
  assert.equal(page.url(), s.url + path);
  assert.equal(await page.evaluate(() => window.appShownAgain), false);
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('omc.lang'))), remembered);
  assert.ok(s.calls.every(({ path }) => !path.startsWith('/api/order/')), 'the abandoned deep link made no order read');
  s.healthy();
});

test('Command local: focused lists use the correct cache and hidden inventory waits for the map', options, async (t) => {
  const pending = hold();
  t.after(() => pending.release(json({ error: 'Fixture finished' }, 503)));
  const product = DEMO_PRODUCTS[0];
  let holdConsole = false;
  const s = await session(t, pw, 'command-page-cache-and-inventory', { path: '/?lang=en#locations', handle(call) {
    if (call.local && call.method === 'GET') {
      if (call.path === '/api/status') return json({ ...connected, alias: 'fixture' });
      if (call.path === '/api/products') return json({ available: true, list: [product] });
      if (call.path === '/api/inventory') return json(demoInventory(product, call.address.searchParams.get('range')));
      if (call.path === '/api/dashboard') return json(demoDash('mtd'));
      if (call.path === '/api/console' && holdConsole) return pending.respond();
    }
    return localReads(call);
  } });
  const { page, step } = s;
  const visit = (id) => step(() => page.evaluate((pageId) => { location.hash = '#' + pageId; }, id));
  const requests = () => s.calls.filter(({ path }) => path === '/api/inventory');
  const legend = page.locator('#legend');
  await ready(page);
  await step(() => page.locator('#layers [data-l="inventory"]').click());
  await step(() => page.locator('#pq').fill(product.StockKeepingUnit));
  await step(() => page.locator('#pres [role="option"]').click());
  await legend.getByText(product.Name, { exact: false }).first().waitFor();
  assert.equal(requests().length, 1);

  await visit('orders');
  await step(() => page.locator('#range [data-v="7d"]').click());
  await ready(page);
  const store = await page.locator('#fStore option:not([value=""])').first().getAttribute('value');
  await step(() => page.locator('#fStore').selectOption(store));
  await ready(page);
  assert.equal(requests().length, 1, 'changing range and store on Orders does not ask for inventory');

  await step(() => page.locator('#mode [data-m="customers"]').click());
  await ready(page);
  holdConsole = true;
  await visit('fulfillment-orders');
  await pending.started;
  assert.equal(await page.locator('#stream th').first().textContent(), 'Fulfillment order');
  assert.match(await page.locator('#stream tbody tr').first().getAttribute('data-id'), /^DFO/);
  holdConsole = false;
  pending.release(json({ error: 'Console fixture unavailable' }, 503));
  await page.locator('#banner').waitFor();
  assert.equal(await page.locator('#stream th').first().textContent(), 'Fulfillment order');
  assert.equal(requests().length, 1);
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/inventory');
  await visit('locations');
  const url = new URL((await read).url());
  assert.equal(requests().length, 2);
  assert.equal(url.searchParams.get('range'), '7d');
  assert.equal(url.searchParams.get('store'), store);
  s.healthy();
});


test('Command local: failed inventory reads retry at the same range', options, async (t) => {
  const product = DEMO_PRODUCTS[0];
  let inventoryReads = 0;
  const s = await session(t, pw, 'command-inventory-retry', { path: '/?lang=en#locations', handle(call) {
    if (call.local && call.method === 'GET') {
      if (call.path === '/api/status') return json({ ...connected, alias: 'fixture' });
      if (call.path === '/api/products') return json({ available: true, list: [product] });
      if (call.path === '/api/inventory') {
        if (++inventoryReads < 3) return json({ error: 'Inventory unavailable in fixture' }, 503);
        return json(demoInventory(product, call.address.searchParams.get('range')));
      }
    }
    return localReads(call);
  } });
  const { page } = s;
  const error = page.locator('#legend .perr').getByText('Inventory unavailable in fixture');
  await ready(page);
  await page.locator('#layers [data-l="inventory"]').click();
  await page.locator('#pq').fill(product.StockKeepingUnit);
  await page.locator('#pres [role="option"]').click();
  await error.waitFor();
  assert.equal(inventoryReads, 1);

  const retry = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inventory' && response.status() === 503);
  await page.locator('#range [aria-pressed="true"]').click();
  await retry;
  await error.waitFor();
  assert.equal(inventoryReads, 2);

  await page.evaluate(() => { location.hash = '#orders'; });
  await page.evaluate(() => { location.hash = '#locations'; });
  await page.locator('#netSub').getByText(product.Name, { exact: false }).waitFor();
  assert.ok(await error.isHidden());
  assert.equal(inventoryReads, 3);
  const queries = s.calls.filter(({ path }) => path === '/api/inventory').map(({ address }) => address.search);
  assert.deepEqual(queries, [queries[0], queries[0], queries[0]]);
  s.healthy();
});
