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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPlaywright, UI, openSession, T0, until } from '../../../tools/browser-kit.mjs';
import { demoData, demoFilters, demoOrder } from '../../../public/operations-console/console-demo.js';
const pw = await loadPlaywright();
const ready = (page) => page.locator('#app:not(.hide):not(.loading) #stream tbody').waitFor();

test('localization review: hosted OAuth restores the language override before settings selection', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  const s = await openSession(pw, 'i18n-oauth-restored-query', { path: '/?auth=browser&code=fixture&state=fixture', setup: async (page) => {
    await page.route(/\/(?:om-command-browser|operations-console\/transport\/browser)\.js(?:\?.*)?$/, (route) => route.fulfill({ contentType: 'text/javascript', body: `
export async function completeLogin() { history.replaceState(null, '', '/?auth=browser&lang=fr-CA'); }
export function status() { return { connected: true, username: 'test-user' }; }
export function setMeterSource() {}
export async function route(url) {
  (window.hostedReads ||= []).push(url);
  if (url.startsWith('/api/me')) return { language: 'es', locale: 'es_MX' };
  throw new Error('No org connected in this fixture');
}` }));
  } });
  try {
    await s.page.locator('#app:not(.hide)').waitFor();
    assert.match(s.page.url(), /lang=fr-CA/);
    assert.equal(await s.page.locator('html').getAttribute('lang'), 'fr');
    const result = await s.page.evaluate(async () => ({
      locale: (await import(new URL('operations-console/console-i18n.js', document.baseURI).href)).locale(),
      reads: window.hostedReads || [],
    }));
    assert.equal(result.locale, 'fr-CA');
    assert.ok(result.reads.every((url) => !url.startsWith('/api/me')));
  } finally { await s.close(); }
});

async function liveSession(name, holdData) {
  const data = demoData('90d'), id = data.stream.data[0].Id;
  const requests = [], pending = {};
  const s = await openSession(pw, name, { path: '/?order=' + id, time: T0, setup: async (page) => {
    await page.addInitScript(() => localStorage.setItem('omc.lang', JSON.stringify({ language: 'en', locale: 'en_US' })));
    await page.route('**/api/**', (route) => {
      const url = new URL(route.request().url()); requests.push(url.pathname);
      if (url.pathname === '/api/status') return route.fulfill({ json: { connected: true, username: 'test-user', alias: 'fixture' } });
      if (url.pathname === '/api/me') { pending.settings = route; return; }
      if (url.pathname === '/api/filters') return route.fulfill({ json: demoFilters() });
      if (url.pathname === '/api/console') {
        if (holdData) { pending.data = route; return; }
        return route.fulfill({ json: data });
      }
      if (url.pathname.startsWith('/api/order/')) return route.fulfill({ json: demoOrder(id) });
      return route.fulfill({ status: 503, json: { error: 'No org connected in this fixture' } });
    });
  } });
  s.page.setDefaultTimeout(8000);
  const count = (path) => requests.filter((url) => url === path).length;
  const settings = async () => {
    assert.ok(pending.settings);
    await pending.settings.fulfill({ json: { language: 'fr', locale: 'fr_CA' } }); delete pending.settings;
    await s.page.waitForFunction(() => document.documentElement.lang === 'fr' && document.querySelector('#live span').textContent !== 'Paused');
  };
  return { ...s, data, pending, count, settings };
}
test('localization review: settings arriving during the initial load do not duplicate org reads', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  const s = await liveSession('i18n-initial-load-read-count', true);
  try {
    const end = Date.now() + 8000;
    while ((!s.pending.settings || !s.pending.data) && Date.now() < end) await s.page.waitForTimeout(20);
    assert.ok(s.pending.data);
    await s.settings();
    await s.pending.data.fulfill({ json: s.data }); delete s.pending.data;
    await ready(s.page);
    assert.equal(s.count('/api/console'), 1);
    assert.equal(s.count('/api/filters'), 1);
    const storeLabel = await s.page.evaluate(async () => (await import(new URL('operations-console/console-i18n.js', document.baseURI).href)).msg('page.all_stores'));
    assert.equal(await s.page.locator('#fStore option').first().textContent(), storeLabel);
  } finally {
    for (const route of Object.values(s.pending)) await route.abort().catch(() => {});
    await s.close();
  }
});
test('localization review: background repaint preserves a dismissed order and enabled polling', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  const s = await liveSession('i18n-repaint-view-state', false);
  try {
    await ready(s.page); await s.page.locator('#closeDrawer').waitFor();
    await s.page.locator('#closeDrawer').click();
    await s.page.locator('#live').click(); await ready(s.page);
    const counts = [s.count('/api/console'), s.count('/api/filters')];
    await s.settings();
    await s.page.waitForFunction(() => document.querySelector('#live span').textContent === 'En direct');
    assert.equal(await s.page.locator('#drawer').isVisible(), false);
    assert.deepEqual([s.count('/api/console'), s.count('/api/filters')], counts);
    const state = await s.page.evaluate(async () => {
      const { S } = await import(new URL('operations-console/console-state.js', document.baseURI).href);
      const { msg } = await import(new URL('operations-console/console-i18n.js', document.baseURI).href);
      return { live: S.live, expected: msg('page.live'), label: document.querySelector('#live span').textContent };
    });
    assert.equal(state.live, true); assert.equal(state.label, state.expected);
  } finally {
    for (const route of Object.values(s.pending)) await route.abort().catch(() => {});
    await s.close();
  }
});
for (const lang of ['en', 'es', 'fr']) {
  test(`localization review: ${lang} keeps Agentforce source and original CSV filename stable`, { skip: UI.skip(pw), timeout: 30000 }, async () => {
    const s = await openSession(pw, 'i18n-machine-contracts-' + lang, { path: `/?demo=1&demoCurrency=multi&lang=${lang}#dashboard/payments`, time: T0 });
    try {
      assert.ok(await until(s.page, '#pMoney .currency-breakdown', 15000));
      const source = await s.page.evaluate(async () => JSON.parse(JSON.stringify((await import(new URL('operations-console/console-panels.js', document.baseURI).href)).askStore.pMoney)).object);
      assert.equal(source, 'Authorized → captured → invoiced → refunded');
      await s.page.locator('#pMoney .currency-breakdown > summary').click();
      const downloaded = s.page.waitForEvent('download');
      await s.page.locator('#pMoney [data-csv="pMoneyOriginal"]').click();
      const download = await downloaded;
      assert.equal(download.suggestedFilename(), 'om-moneyoriginal-mtd.csv');
      assert.deepEqual(s.problems, []);
    } finally { await s.close(); }
  });
}
