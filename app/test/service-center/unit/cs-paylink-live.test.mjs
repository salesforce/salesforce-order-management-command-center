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
// Pay Now links as a live org reads them: Salesforce leaves Status as it was when ExpiryTime passes, so an Active link past
// its time reads Expired, and no longer counts as the cart's active link (payLinkFacts in om-core-commerce.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA } from "../../support/fake-org.mjs";
import { readFileSync } from "../../support/source-view.mjs";

import { createCore } from "../../../public/service-center/data/core.js";
import { createPlatform as createPlatformRuntime } from "../../../public/shared/transport/platform-runtime.js";
import { SOM_FEATURES, cartLinkStatePath } from "../../../public/shared/data/read-runtime.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const STORE = id18('0ZE', 1), ACC = id18('001', 7), CART = id18('0a6', 1), PAST = id18('0pl', 1), LIVE = id18('0pl', 2);
const f = (...names) => names.map((name) => ({ name }));
const at = (ms) => new Date(Date.now() + ms).toISOString();
const row = (Id, ExpiryTime) => ({ Id, PaymentLinkNumber: 'PL-1', Status: 'Active', ExpiryTime, CreatedDate: at(-864e5), CartId: CART, AccountId: ACC, PaymentUrl: 'https://pay.example/x' });

function org(links) {
  return fakeOrg({
    objects: [...Object.keys(SCHEMA), 'PaymentLink', 'WebCart', 'StoreIntegratedService'],
    schema: { PaymentLink: f('Id', 'PaymentLinkNumber', 'Status', 'ExpiryTime', 'CreatedDate', 'CartId', 'AccountId', 'PaymentUrl'),
      WebCart: f('Id', 'WebStoreId', 'AccountId', 'CurrencyIsoCode', 'GrandTotalAmount'), StoreIntegratedService: f('Id', 'StoreId', 'ServiceProviderType') },
    queries: [
      [/^\/services\/apexrest\/somservice\/paynow\/active\//, () => {
        throw Object.assign(new Error('No Service relay'), { httpStatus: 404 });
      }],
      [/FROM PaymentLink WHERE Id = '(\w+)'/, (q) => links.filter((l) => q.includes(`'${l.Id}'`))],
      // As the org would: the expiry predicate and the LIMIT apply in the query.
      [/FROM PaymentLink WHERE CartId = .* AND Status = 'Active'/, (q) => {
        const now = q.match(/ExpiryTime > (\S+?)\)/)?.[1], n = Number(q.match(/LIMIT (\d+)/)?.[1] ?? Infinity);
        return links.filter((l) => l.Status === 'Active' && q.includes(`CartId = '${l.CartId}'`) &&
          (!now || !l.ExpiryTime || Date.parse(l.ExpiryTime) > Date.parse(now))).slice(0, n);
      }],
      [/FROM PaymentLink WHERE AccountId/, () => links],
      [/FROM WebCart/, [{ Id: CART, WebStoreId: STORE, AccountId: ACC, CurrencyIsoCode: 'USD', GrandTotalAmount: 112.4 }]],
      [/FROM StoreIntegratedService/, [{ Id: id18('0e9', 1) }]],
      [/FROM Account/, [{ IsPersonAccount: true }]]],
  });
}

test('an Active link past its ExpiryTime reads Expired, on its own read and in the customer’s list', async () => {
  const { core } = org([row(PAST, at(-60e3)), row(LIVE, at(864e5))]);
  assert.equal((await core.route(`/api/cs/paylink/${PAST}`)).status, 'Expired');
  assert.equal((await core.route(`/api/cs/paylink/${LIVE}`)).status, 'Active');
  const { links } = await core.route(`/api/cs/paylinks/${ACC}`);
  assert.deepEqual(links.map((l) => [l.id, l.status]), [[PAST, 'Expired'], [LIVE, 'Active']]);
});

test('an expired link doesn’t count as the cart’s active link; one still in its time does', async () => {
  const expiredOnly = org([row(PAST, at(-60e3))]);
  assert.equal((await expiredOnly.core.paylinkFacts(STORE, ACC, CART)).active, false, 'a new link can replace an expired one');
  assert.ok(expiredOnly.soql().some((q) => /SELECT Id, ExpiryTime FROM PaymentLink WHERE CartId = .* AND Status = 'Active' AND \(ExpiryTime = null OR ExpiryTime > \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\) LIMIT 1$/.test(q)));
  assert.equal((await org([row(PAST, at(-60e3)), row(LIVE, at(864e5))]).core.paylinkFacts(STORE, ACC, CART)).active, true);
});

test('a live link behind many expired ones still counts: the org filters on ExpiryTime before the LIMIT', async () => {
  const stale = Array.from({ length: 25 }, (_, i) => row(id18('0pl', 100 + i), at(-60e3)));
  assert.equal((await org([...stale, row(LIVE, at(864e5))]).core.paylinkFacts(STORE, ACC, CART)).active, true);
});

test('cart protection reads current active links by cart, independent of store eligibility', async () => {
  const links = [row(PAST, at(-60e3)), { ...row(id18('0pl', 3), at(864e5)), Status: 'Disabled' },
    { ...row(id18('0pl', 4), at(864e5)), CartId: id18('0a6', 2) }];
  const { core, soql } = org(links);
  assert.equal(await core.cartHasActivePayLink(CART), false);
  links.push(row(LIVE, at(864e5)));
  assert.equal(await core.cartHasActivePayLink(CART), true);
  assert.equal(soql().length, 2);
  assert.ok(soql().every((q) => q.startsWith(`SELECT Id, ExpiryTime FROM PaymentLink WHERE CartId = '${CART}'`)));
});

test('an unavailable or malformed Pay Now query cannot prove a cart is editable', async () => {
  const unavailable = Object.assign(new Error('Pay Now read unavailable'), { httpStatus: 404 });
  const failed = createCore({ request: async () => { throw unavailable; } });
  await assert.rejects(failed.cartHasActivePayLink(CART), (error) => error === unavailable);
  for (const response of [{ done: true }, { records: [], done: false }]) {
    const malformed = createCore({ request: async () => response });
    await assert.rejects(malformed.cartHasActivePayLink(CART), /Couldn’t read Pay Now links for the cart/);
  }
});

test('current relay link state is authoritative and a relay denial never falls back to SOQL', async () => {
  let state = { active: true }, failure;
  const calls = [];
  const core = createCore({ request: async (path) => {
    calls.push(path);
    assert.equal(path, cartLinkStatePath(CART));
    if (failure) throw failure;
    return state;
  } });
  assert.equal(await core.cartHasActivePayLink(CART), true);
  state = { active: false };
  assert.equal(await core.cartHasActivePayLink(CART), false);
  state = {};
  await assert.rejects(core.cartHasActivePayLink(CART), /Couldn’t read Pay Now links/);
  for (const status of [401, 403, 500]) {
    failure = Object.assign(new Error('Could not read the cart lock'), { httpStatus: status });
    await assert.rejects(core.cartHasActivePayLink(CART), (error) => error === failure);
  }
  assert.deepEqual(calls, Array(6).fill(cartLinkStatePath(CART)));
});

test('an org without PaymentLink can edit carts when the org schema confirms its absence', async () => {
  let features = { paymentLinks: false };
  const missing = Object.assign(new Error('PaymentLink unavailable'), { httpStatus: 404 });
  const core = createCore({ request: async (path) => {
    if (path === SOM_FEATURES) return features;
    throw missing;
  } });
  assert.equal(await core.cartHasActivePayLink(CART), false);
  for (const response of [{ paymentLinks: true }, {}]) {
    features = response;
    await assert.rejects(core.cartHasActivePayLink(CART), (error) => error === missing);
  }
});

test('the relay scopes cart batches before dispatch and queries active links by distinct authorized carts', () => {
  const actions = readFileSync(new URL('../../../../org/service-app/force-app/main/default/classes/SomServiceActions.cls', import.meta.url), 'utf8');
  const guards = readFileSync(new URL('../../../../org/service-app/force-app/main/default/classes/SomServicePayNow.cls', import.meta.url), 'utf8');
  const entry = actions.slice(actions.indexOf('static List<Object> cartAction('), actions.indexOf('static Map<String, Object> runCart('));
  assert.match(entry, /guardCartBatch\(name, calls\)[\s\S]*runCart\(name, params, scope, closedCarts\)/);
  assert.match(guards, /data\.mutationCarts\(requested\)[\s\S]*data\.activeLinkCarts\(authorized\)/);
  assert.match(guards, /FROM WebCart WHERE Id IN :ids/);
  assert.match(guards, /FROM PaymentLink WHERE CartId IN :ids[\s\S]*GROUP BY CartId/);
});

test('native Pay Now uses the method set for the selected store without advertising card tokenization', async () => {
  const nativeSet = id18('0WN', 1), otherStore = id18('0ZE', 2);
  const { request } = org([]);
  let discoveries = 0, methodSets = { [STORE]: nativeSet };
  const core = createCore({
    nativePayNowStores: async () => {
      discoveries++;
      return methodSets;
    },
    request: async (path, post) => {
      if (path === '/sobjects/WebStore/describe') return { fields: f('Id', 'Name', 'Type') };
      const q = decodeURIComponent(path);
      if (/FROM WebStore ORDER BY/.test(q)) {
        assert.ok(discoveries > 0, 'Native discovery should start alongside store reads');
        return { records: [
          { Id: STORE, Name: 'Native Pay Now', Type: 'B2B' }, { Id: otherStore, Name: 'Other Store', Type: 'B2B' },
        ] };
      }
      if (/FROM StoreIntegratedService/.test(q)) return { records: [] };
      return request(path, post);
    },
  });
  const { stores } = await core.route('/api/cs/stores');
  assert.deepEqual(stores.map(({ payment, payLink }) => [payment, payLink]), [[false, true], [false, false]]);
  assert.equal((await core.paylinkFacts(STORE, ACC, CART)).paymentMethodSetId, nativeSet);
  assert.equal((await core.paylinkFacts(otherStore, ACC, CART)).storeOffers, false);
  assert.equal(discoveries, 1, 'The store list and both cart checks share discovery');

  methodSets = {};
  const refreshed = await core.route('/api/cs/stores');
  assert.equal(refreshed.stores[0].payLink, false);
  assert.equal((await core.paylinkFacts(STORE, ACC, CART)).paymentMethodSetId, null);
  assert.equal(discoveries, 2, 'A store reload replaces the cached result');
});

test('a failed native discovery keeps existing stores and is retried by the next cart check', async () => {
  const { request } = org([]);
  let discoveries = 0;
  const nativeSet = id18('0WN', 1);
  const core = createCore({
    nativePayNowStores: async () => {
      if (++discoveries === 1) throw Object.assign(new Error('Relay response details'), { code: 503 });
      return { [STORE]: nativeSet };
    },
    request: async (path, post) => {
      if (path === '/sobjects/WebStore/describe') return { fields: f('Id', 'Name', 'Type') };
      const q = decodeURIComponent(path);
      if (/FROM WebStore ORDER BY/.test(q)) return { records: [{ Id: STORE, Name: 'Card Store', Type: 'B2B' }] };
      if (/FROM StoreIntegratedService/.test(q)) return { records: [{ StoreId: STORE }] };
      return request(path, post);
    },
  });
  const { stores } = await core.route('/api/cs/stores');
  assert.deepEqual(stores.map(({ payment, payLink }) => [payment, payLink]), [[true, true]]);
  assert.equal((await core.paylinkFacts(STORE, ACC, CART)).paymentMethodSetId, nativeSet);
  assert.equal(discoveries, 2);
});

test('Salesforce app runtime reads only the scoped state from the Service Apex endpoint', async () => {
  const path = cartLinkStatePath(CART);
  const platform = createPlatformRuntime({
    createCore: ({ request }) => ({ route: () => request(path) }),
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/ui-api/session/csrf')) {
        return { status: 200, ok: true, json: async () => ({ csrfToken: 't1' }) };
      }
      assert.equal(url, path);
      assert.equal(opts.method ?? 'GET', 'GET');
      assert.equal(opts.body, undefined);
      return { status: 200, ok: true, json: async () => ({ active: true }) };
    },
  });
  assert.deepEqual(await platform.route('/api/cs/cart-lock-test'), { active: true });
});

test('native Pay Now discovery reports the relay status and correlation without response details', async () => {
  const reports = [];
  const operation = '/paynow/stores';
  const platform = createPlatformRuntime({
    createCore: ({ nativePayNowStores }) => ({ route: nativePayNowStores }),
    loadActions: async () => ({ createActions: () => ({}) }),
    onRequest: (event) => reports.push(event),
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/ui-api/session/csrf')) {
        return { status: 200, ok: true, json: async () => ({ csrfToken: 't1' }) };
      }
      assert.deepEqual(JSON.parse(opts.body), { method: 'GET', path: operation });
      return { status: 200, ok: true, headers: new Headers({ 'X-SFDC-Request-ID': 'trace-123' }),
        json: async () => ({ status: 500, body: [{ message: 'Discovery unavailable' }] }) };
    },
  });
  platform.enableActions();
  await assert.rejects(platform.route('/api/cs/stores'), { code: 500 });
  const [{ status, requestId, rows, ...details }] = reports.filter((record) => record.path === operation);
  assert.deepEqual({ status, requestId, rows, method: details.method }, { status: 500, requestId: 'trace-123', rows: null, method: 'POST' });
  assert.ok(!JSON.stringify(reports).includes('Discovery unavailable'));
});
