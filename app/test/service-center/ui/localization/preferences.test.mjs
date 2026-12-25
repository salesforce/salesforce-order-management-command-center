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
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../../support/service-center/session.mjs';
import { CUSTOMER, ORDERS, assertReadOnly } from '../../../support/service-center/navigation.mjs';

const pw = await loadPlaywright(), options = { skip: pw ? false : 'Playwright is needed', timeout: 60000 };
const settingsPath = '/api/cs/me?username=fixture%40example.com';
const orderHash = `#/c/${CUSTOMER}/o/${ORDERS.allocated}`;
const words = {
  en: { order: 'Order', disconnect: 'Disconnect', find: 'Find another customer' },
  es: { order: 'Pedido', disconnect: 'Desconectar', find: 'Buscar otro cliente' },
  'es-MX': { order: 'Pedido', disconnect: 'Desconectar', find: 'Buscar otro cliente' },
  fr: { order: 'Commande', disconnect: 'Se déconnecter', find: 'Rechercher un autre client' },
};
const settings = {
  en: { language: 'en_US', locale: 'en_US' },
  es: { language: 'es_MX', locale: 'es_ES' },
  fr: { language: 'fr_CA', locale: 'fr_FR' },
  unsupported: { language: 'pl', locale: 'pl_PL' },
};
const response = (json) => ({ status: 200, json });

async function openOrder(t, name, { query = '', setup } = {}) {
  const s = await openServiceSession(pw, name, { path: `/service/${query}${orderHash}`, setup });
  t.after(() => s.close());
  s.page.setDefaultTimeout(10000);
  return s;
}

async function assertSignedInOrder(page, lang, hash = orderHash) {
  const { order, disconnect, find } = words[lang];
  await page.getByRole('heading', { name: `${order} 00035793`, exact: true }).waitFor();
  await page.getByRole('button', { name: disconnect, exact: true }).waitFor();
  await page.locator('#q').and(page.getByRole('searchbox', { name: find, exact: true })).waitFor();
  assert.equal(await page.locator('#orgName').innerText(), 'fixture@example.com');
  assert.equal(await page.locator('#gate').isVisible(), false);
  assert.equal(await page.locator('html').getAttribute('lang'), lang);
  assert.equal(new URL(page.url()).hash, hash);
}

const remember = (page, value) => page.addInitScript((prefs) => {
  localStorage.setItem('omc.lang', JSON.stringify(prefs));
}, value);
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('omc.lang')));

for (const [given, remembered, expected] of [
  ['en', 'fr', 'en'], ['es-MX', 'fr', 'es-MX'], ['fr_CA', 'es', 'fr'], ['pl-PL', 'fr', 'en'],
]) test(`Service language: explicit ${given} overrides remembered and Salesforce settings`, options, async (t) => {
  const s = await openOrder(t, `service-lang-explicit-${given}`, { query: `?lang=${given}`, setup: async ({ page, fixture }) => {
    await remember(page, settings[remembered]);
    fixture.respondNext(settingsPath, response(settings[remembered]));
  } });
  await assertSignedInOrder(s.page, expected);
  assert.deepEqual(await saved(s.page), settings[remembered]);
  assert.equal(s.fixture.calls.some((call) => call.pathname === '/api/cs/me'), false);
  assertReadOnly(s);
});

for (const [given, expected] of [['en', 'en'], ['es', 'es-MX'], ['fr', 'fr'], ['unsupported', 'en']]) {
  test(`Service language: first visit waits for Salesforce ${given} settings before opening a deep link`, options, async (t) => {
    let held;
    const s = await openOrder(t, `service-lang-first-${given}`, { setup: ({ fixture }) => { held = fixture.holdNext(settingsPath); } });
    await held.started;
    assert.equal(await s.page.locator('#app').isVisible(), false);
    assert.equal(new URL(s.page.url()).hash, orderHash);
    assert.equal(s.fixture.calls.some((call) => call.pathname.startsWith('/api/cs/order/')), false);
    assert.equal(await saved(s.page), null);
    held.release(response(settings[given]));
    await assertSignedInOrder(s.page, expected);
    assert.deepEqual(await saved(s.page), settings[given]);
    if (given === 'unsupported') await s.page.locator('.ov-paid tr.total').getByText(/^212,16/).waitFor();
    assertReadOnly(s);
  });
}

for (const [remembered, initial, next, expected] of [['en', 'en', 'es', 'es-MX'], ['es', 'es-MX', 'fr', 'fr'], ['fr', 'fr', 'unsupported', 'en']]) {
  test(`Service language: remembered ${remembered} opens immediately and refreshes to ${expected} on the current route`, options, async (t) => {
    let held;
    const s = await openOrder(t, `service-lang-remembered-${remembered}`, { setup: async ({ page, fixture }) => {
      await remember(page, settings[remembered]);
      held = fixture.holdNext(settingsPath);
    } });
    await held.started;
    await assertSignedInOrder(s.page, initial);
    const timelineHash = `${orderHash}/timeline`;
    await s.page.getByRole('tablist').locator('button[role=tab]').last().click();
    await s.page.waitForURL((url) => url.hash === timelineHash);
    held.release(response(settings[next]));
    await assertSignedInOrder(s.page, expected, timelineHash);
    assert.equal(await s.page.getByRole('tablist').locator('button[role=tab]').last().getAttribute('aria-selected'), 'true');
    assert.deepEqual(await saved(s.page), settings[next]);
    assert.equal(s.fixture.calls.filter((call) => call.pathname === '/api/status').length, 1);
    assert.equal(s.fixture.calls.filter((call) => call.pathname === `/api/cs/order/${ORDERS.allocated}`).length, 1);
    assertReadOnly(s);
  });
}

test('Service language: failed settings keep the available language and sign-in', options, async (t) => {
  const s = await openOrder(t, 'service-lang-failed', { setup: ({ fixture }) => {
    fixture.respondNext(settingsPath, { status: 503, json: { error: 'Settings unavailable' } });
  } });
  await assertSignedInOrder(s.page, 'en');
  assert.ok(s.fixture.calls.some((call) => call.path === settingsPath));
  assert.equal(await saved(s.page), null);
  assertReadOnly(s);
});

test('Service language: missing settings keep the available language and sign-in', options, async (t) => {
  let held;
  const s = await openOrder(t, 'service-lang-missing', { setup: async ({ page, fixture }) => {
    await remember(page, settings.es);
    await page.addInitScript((path) => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        const result = await fetch(url, options);
        if (result.url === new URL(path, location.href).href) {
          const json = result.json.bind(result);
          result.json = async () => {
            const value = await json();
            // Signal on the next task, after the app's response-handling promise callbacks.
            setTimeout(() => { window.serviceSettingsHandled = true; }, 0);
            return value;
          };
        }
        return result;
      };
    }, settingsPath);
    held = fixture.holdNext(settingsPath);
  } });
  await held.started;
  await assertSignedInOrder(s.page, 'es-MX');
  held.release(response({ language: null, locale: null }));
  await s.page.waitForFunction(() => window.serviceSettingsHandled === true);
  await assertSignedInOrder(s.page, 'es-MX');
  assert.deepEqual(await saved(s.page), settings.es);
  assertReadOnly(s);
});

test('Service language: a reload restores saved French and updates formats when only the region changes', options, async (t) => {
  const s = await openOrder(t, 'service-lang-region-refresh', {
    setup: ({ fixture }) => fixture.respondNext(settingsPath, response(settings.fr)),
  });
  const { page } = s;
  await assertSignedInOrder(page, 'fr');
  const total = page.locator('.ov-paid tr.total td').last();
  assert.equal(await total.innerText(), '212,16\u00a0$US');
  const held = s.fixture.holdNext(settingsPath);
  await page.reload();
  await held.started;
  await assertSignedInOrder(page, 'fr');
  assert.equal(await total.innerText(), '212,16\u00a0$US');

  const canadian = { ...settings.fr, locale: 'fr_CA' };
  held.release(response(canadian));
  await page.locator('.ov-paid tr.total').getByText('212,16 $ US', { exact: true }).waitFor();
  assert.equal(await total.innerText(), '212,16\u00a0$\u00a0US');
  await assertSignedInOrder(page, 'fr');
  assert.deepEqual(await saved(page), canadian);
  assertReadOnly(s);
});
