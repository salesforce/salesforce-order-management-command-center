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
const pw = await loadPlaywright();
// Compare formatting within Chromium; CI's Node and browser may use different ICU data.
const ready = async (page) => assert.ok(await until(page, '#app:not(.hide):not(.loading) #stream tbody', 15000));
for (const lang of ['es', 'fr']) {
  test(`Command localization: ${lang} covers views, refresh, drawers, exports and Agentforce without org calls`, { skip: UI.skip(pw), timeout: 90000 }, async () => {
    const s = await openSession(pw, 'command-i18n-' + lang, { path: '/?demo=1&demoCurrency=multi&lang=' + lang, time: T0 });
    const { page } = s;
    try {
      await ready(page);
      assert.equal(await page.locator('html').getAttribute('lang'), lang);
      assert.equal(await page.locator('#mapPresets [data-region="fit"]').innerText(), lang === 'fr' ? 'Ajuster aux données' : 'Ajustar a los datos');
      await page.locator('#mapPresets [data-region="world"]').click();
      assert.equal(await page.locator('#mapPresets [data-region="world"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#banner').isVisible(), false);
      assert.equal(await page.locator('#refresh').getAttribute('aria-label'), lang === 'fr' ? 'Actualiser' : 'Actualizar');
      await page.locator('#refresh').hover();
      const refreshTip = page.locator('.refresh-tip');
      assert.equal(await refreshTip.innerText(), lang === 'fr' ? 'Actualiser' : 'Actualizar');
      await refreshTip.hover();
      assert.ok(await refreshTip.isVisible());
      await page.keyboard.press('Escape');
      assert.ok(await refreshTip.isHidden());
      assert.equal(await page.locator('#theme .theme-btn').getAttribute('aria-label'), lang === 'fr' ? 'Paramètres' : 'Configuración');
      assert.equal(await page.locator('#pageNav').getAttribute('aria-label'), lang === 'fr' ? 'Pages' : 'Páginas');
      assert.equal(await page.locator('#stTabs [data-t="orders"]').count(), 1, 'translated tab retains its machine key');
      await page.locator('#stream [data-id]').first().click();
      await page.locator('#oTabs').waitFor();
      assert.match(await page.locator('#oTabs').innerText(), lang === 'fr' ? /Détails/ : /Detalles/);
      await page.locator('#oTabs [data-v="timeline"]').click();
      await page.locator('#closeDrawer').click();
      await page.locator('#refresh').click(); await ready(page);
      const orders = page.locator('#mode [data-m="orders"]');
      assert.equal(await orders.innerText(), lang === 'fr' ? 'Commandes' : 'Pedidos');
      for (const domain of ['customers','fulfillment','payments','service','returns','products','policies']) {
        const link = page.locator(`#mode [data-m="${domain}"]`);
        await link.click();
        assert.ok(await until(page, '#dGrid .dbody', 15000));
        await page.waitForFunction((domain) => document.querySelector('#mode [aria-current="page"]')?.dataset.m === domain, domain);
        const label = await link.getAttribute('title');
        assert.equal(await page.locator('#analyticsTitle').textContent(), label);
        const count = (await link.locator('small').allTextContents())[0];
        const name = count ? `${label} ${count}` : label;
        assert.equal(await page.locator('#pageNav').getByRole('link', { name, exact: true }).count(), 1);
        assert.equal(await page.locator('#period').getAttribute('aria-label'), lang === 'fr' ? 'Période du rapport' : 'Período del informe');
        assert.equal(await page.locator('#banner').isVisible(), false, domain);
        if (domain === 'payments') {
          assert.match(await page.locator('#pMoney').innerText(), lang === 'fr' ? /Capturé/ : /Capturado/);
          assert.match(await page.locator('#pMoney').innerText(), lang === 'fr' ? /ENREGISTREMENTS/i : /REGISTROS/i);
          assert.doesNotMatch(await page.locator('#pMoney').innerText(), /of authorized|of captured|CSV · converted/);
        }
        if (domain === 'policies') {
          const returnRule = page.locator('#pPolReturn tbody td:nth-child(2)').first();
          const adjustmentRule = page.locator('#pPolAdjust tbody td:nth-child(2)').first();
          assert.equal(await returnRule.innerText(), lang === 'fr'
            ? 'Dans les 30 jours suivant la livraison'
            : 'Dentro de los 30 días posteriores a la entrega');
          assert.match(await adjustmentRule.innerText(), lang === 'fr'
            ? /^20\s% des produits ou .+ par commande, toutes remises confondues$/
            : /^20\s% de los productos o .+ por pedido, todos los descuentos juntos$/);
        }
        assert.doesNotMatch(await page.locator('#dGrid').innerText(), /(?:dash-view|currency|extra)\.[a-z_]+|@i18n:|<button/);
      }
      await page.evaluate(() => { location.hash = '#dashboard/orders'; });
      await page.waitForFunction(() => document.querySelector('#pOrders'));
      await page.evaluate(async () => {
        const { S } = await import(new URL('console-state.js', document.baseURI).href);
        S.dash.channels = { ok: true, data: [] };
        S.dash.changes = { ok: false, error: 'Synthetic outage' };
      });
      await page.locator('#mode [data-m="customers"]').click();
      await orders.click();
      assert.match(await page.locator('#pChannels').innerText(), lang === 'fr' ? /Aucune donnée/ : /No hay datos/);
      assert.match(await page.locator('#pChanges').innerText(), /Synthetic outage/);
      const csv = await page.evaluate(() => import(new URL('console-panels.js', document.baseURI).href).then((m) => m.csvStore.pOrders));
      assert.deepEqual(csv.cols, ['bucket', 'orders']);
      assert.ok(csv.rows.every((row) => typeof row[1] === 'number'));
      await page.locator('#dataMapBtn').click();
      await page.locator('#closeModal').waitFor(); await page.locator('#closeModal').click();
      await page.evaluate(() => { location.hash = '#limits'; });
      assert.ok(await until(page, '#lGauges .lg', 15000));
      await page.keyboard.press('a');
      assert.ok(await until(page, '.agent-panel:not(.hide)', 5000));
      assert.match(await page.locator('.agent-panel').innerText(), lang === 'fr' ? /Nouveau chat/ : /Nuevo chat/);
      assert.deepEqual(s.problems, [], 'no page errors, org reads, or writes');
    } finally { await s.close(); }
  });
}
for (const theme of ['standard','slds-light','slds-dark']) {
  test(`Command localization: French layout and regional formatting in ${theme}`, { skip: UI.skip(pw), timeout: 30000 }, async () => {
    const s = await openSession(pw, 'command-i18n-layout-' + theme, { path: '/?demo=1&lang=fr-CA', theme, viewport: { width: 1100, height: 900 }, time: T0 });
    try {
      await ready(s.page);
      assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const result = await s.page.evaluate(async () => {
        const { num } = await import(new URL('console-kit.js', document.baseURI).href);
        const formatter = new Intl.NumberFormat('fr-CA');
        return { actual: num(1234.5), expected: formatter.format(1234.5), locale: formatter.resolvedOptions().locale };
      });
      assert.equal(result.locale, 'fr-CA');
      assert.equal(result.actual, result.expected);
      assert.deepEqual(s.problems, []);
    } finally { await s.close(); }
  });
}
test('Command localization: locale override is ignored, matching Service, and unsupported language falls back', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  const s = await openSession(pw, 'command-i18n-mixed', { path: '/?demo=1&lang=en&locale=fr-FR', time: T0 });
  try {
    await ready(s.page); assert.equal(await s.page.locator('#refresh').getAttribute('aria-label'), 'Refresh');
    const result = await s.page.evaluate(async () => {
      const { num } = await import(new URL('console-kit.js', document.baseURI).href);
      const formatter = new Intl.NumberFormat('en');
      return { actual: num(1234.5), expected: formatter.format(1234.5), locale: formatter.resolvedOptions().locale };
    });
    assert.equal(result.locale, 'en');
    assert.equal(result.actual, result.expected);
    await s.page.goto(s.url + '/?demo=1&lang=ja&locale=ja-JP'); await ready(s.page);
    assert.equal(await s.page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await s.page.locator('#refresh').getAttribute('aria-label'), 'Refresh');
    assert.deepEqual(s.problems, []);
  } finally { await s.close(); }
});

for (const remembered of [false, true]) {
  test(`Command localization: live settings ${remembered ? 'refresh remembered language in background' : 'wait on first visit'}`, { skip: UI.skip(pw), timeout: 30000 }, async () => {
    let pending;
    const s = await openSession(pw, 'command-i18n-live-' + remembered, { path: '/', setup: async (page) => {
      if (remembered) await page.addInitScript(() => localStorage.setItem('omc.lang', JSON.stringify({ language: 'es', locale: 'es_MX' })));
      await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/api/status') return route.fulfill({ json: { connected: true, username: 'test-user', alias: 'test' } });
        if (url.pathname === '/api/me') { pending = route; return; }
        return route.fulfill({ status: 503, json: { error: 'No org connected in this test' } });
      });
    } });
    try {
      await s.page.waitForFunction(() => document.querySelector('html').lang === 'es' || document.querySelector('#gate:not(.hide)'));
      const end = Date.now() + 5000;
      while (!pending && Date.now() < end) await s.page.waitForTimeout(20);
      assert.ok(pending, 'the settings read is pending');
      if (remembered) {
        await s.page.locator('#app:not(.hide)').waitFor();
        assert.equal(await s.page.locator('html').getAttribute('lang'), 'es');
      } else assert.equal(await s.page.locator('#app').isVisible(), false);
      await pending.fulfill({ json: { language: 'fr', locale: 'fr_CA' } }); pending = null;
      await s.page.waitForFunction(() => document.documentElement.lang === 'fr');
      const actual = await s.page.evaluate(async () => {
        const i18n = await import(new URL('operations-console/console-i18n.js', document.baseURI).href);
        return { locale: i18n.locale(), saved: JSON.parse(localStorage.getItem('omc.lang')) };
      });
      assert.deepEqual(actual, { locale: 'fr-CA', saved: { language: 'fr', locale: 'fr_CA' } });
    } finally { await pending?.abort().catch(() => {}); await s.close(); }
  });
}

test('Command localization: a pending settings refresh leaves the sign-in gate visible after disconnect', { skip: UI.skip(pw), timeout: 30000 }, async () => {
  let settingsRequest;
  const pendingSettings = new Promise((resolve) => { settingsRequest = resolve; });
  const saved = { language: 'es', locale: 'es_MX' };
  const s = await openSession(pw, 'command-i18n-disconnect', { path: '/', setup: async (page) => {
    await page.addInitScript((remembered) => {
      localStorage.setItem('omc.lang', JSON.stringify(remembered));
      const fetchApi = window.fetch;
      window.fetch = async (url, options) => {
        const result = await fetchApi(url, options);
        if (new URL(url, location.href).pathname === '/api/me') {
          const json = result.json.bind(result);
          result.json = async () => {
            const body = await json();
            setTimeout(() => { window.settingsDelivered = true; }, 0);
            return body;
          };
        }
        return result;
      };
    }, saved);
    await page.route('**/api/**', (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/api/status') return route.fulfill({ json: { connected: true, username: 'test-user', alias: 'test' } });
      if (pathname === '/api/me') { settingsRequest(route); return; }
      if (pathname === '/api/logout') return route.fulfill({ json: {} });
      return route.fulfill({ status: 503, json: { error: 'No org connected in this test' } });
    });
  } });
  try {
    const { page } = s;
    await page.locator('#app:not(.hide)').waitFor();
    await page.evaluate(() => import(new URL('operations-console/i18n-fr.js', document.baseURI).href));
    await page.locator('#logout').click();
    await page.locator('#gate:not(.hide)').waitFor();
    const route = await pendingSettings;
    await route.fulfill({ json: { language: 'fr', locale: 'fr_CA' } });
    await page.waitForFunction(() => window.settingsDelivered);
    assert.equal(await page.locator('#app').isVisible(), false);
    assert.equal(await page.locator('html').getAttribute('lang'), 'es');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('omc.lang'))), saved);
  } finally { await s.close(); }
});
