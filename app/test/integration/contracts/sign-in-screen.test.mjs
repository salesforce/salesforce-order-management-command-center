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
// Only an expired sign-in and a blocked org's refusal show the sign-in screen: authFail() in service/ui.js, isAuthFailure() in
// console-banner.js. The gate refuses two writes with 409, a conflict with what's already there: another hold while one from
// the last minutes is on no order (om-actions-payments.js), and a second refund of what was charged too much while the first
// is on its way (om-actions-money.js). Those reach the panel in their own words, in every mode. An org the deployment blocks
// (CONFIG.blocked in om-config.js) is refused on every sign-in path with blockedRefusal() (om-http.js), and that still shows
// the sign-in screen. These tests block their own made-up org, whatever the deployment's copy of om-config.js says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { installDom } from "../../support/fake-dom.mjs";
import { relayChecked } from "../../support/apex-source.mjs";
import { createActions } from "../../../public/service-center/actions/om-actions.js";
import { errorBody, errorFrom, blockedRefusal, BLOCKED_MESSAGE } from "../../../public/shared/transport/om-http.js";
import { createConn } from "../../../sf-conn.mjs";
import { connectorRequest, PROBE } from "../../../tools/artifact-connector.js";
import { CONFIG } from "../../../public/shared/transport/om-config.js";
import { createPlatform } from "../../../public/composition/platform.js";

installDom();
CONFIG.blocked = [/@blocked\.example$/i, /\/\/blocked[.-]/i];
const store = new Map();
globalThis.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { S, hooks, authFail, problem } = await import("../../../public/service-center/ui.js");
const { isAuthFailure } = await import("../../../public/operations-console/console-banner.js");
const { openPanel, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const browser = await import("../../../public/composition/browser.js");

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), ACC = id18('001', 1), OPS1 = id18('0bM', 1), PM1 = id18('03O', 1), GW1 = id18('0b0', 1);
const src = (f) => readFileSync(new URL(f, new URL("../../", import.meta.url)), 'utf8');

// What the page gets for an error, mode by mode. Locally, server.mjs answers the error's code (else 500) with errorBody(e),
// and the service page's fetch reads it back with errorFrom(). In the page (om-browser.js, om-platform.js, the Cowork
// connector), service/app.js's hooks.j and the console's jFetch set the status from the code.
const serverStatus = (e) => (e.code && e.code >= 400 && e.code < 600 ? e.code : 500);
const modes = (e) => ({
  local: errorFrom(errorBody(e), serverStatus(e)),
  'in the page': Object.assign(Object.assign(new Error(e.message), e), { status: e.status ?? e.code }),
});
// problem() as a panel calls it, counting the sign-in screens it opens.
function shown(e) {
  const gates = [];
  hooks.gate = (s) => gates.push(s);
  return { text: problem(e), gates };
}

// The gate with nothing to send: both refusals come before any call.
const gate = (facts) => createActions({ send: relayChecked(async (method, path) => assert.fail(`nothing is sent: ${method} ${path}`)), payments: async () => facts });
const FACTS = { orderSummaryId: OS, accountId: ACC, currency: 'USD', storeId: null, gatewayId: GW1,
  cards: [{ paymentSummaryId: OPS1, paymentMethodId: PM1, gatewayId: GW1, label: 'Visa - 4242' }], money: { missing: 26.4, flags: [{ kind: 'missing', amount: 26.4 }] } };
async function looseHold() {
  const looseHolds = [{ id: id18('0Xc', 9), number: 'PA-0009', amount: 26.4, at: new Date(Date.now() - 3 * 60e3).toISOString() }];
  return gate({ ...FACTS, looseHolds }).run({ op: 'pay.preview', orderSummaryId: OS, amount: 26.4, use: { paymentSummaryId: OPS1 } }).then(() => assert.fail('refused'), (e) => e);
}
async function refundOnItsWay() {
  const facts = { ...FACTS, cards: [], gatewayId: null, money: { missing: 0, excess: 15, flags: [{ kind: 'excess', amount: 15 }] } };
  const actions = createActions({ send: relayChecked(async () => ({ status: 200, body: { backgroundOperationId: id18('0Ba', 1) } })), payments: async () => facts });
  const EXCESS = { op: 'settle.submit', orderSummaryId: OS, excess: 15, amount: 15, existingCredit: true, confirm: true };
  await actions.run(EXCESS);
  return actions.run(EXCESS).then(() => assert.fail('refused'), (e) => e);
}

test('a 409 alone is not a sign-in failure; an expired sign-in and a blocked org’s refusal are', () => {
  for (const e of [{ status: 401 }, { code: 401 }, { status: 409, orgBlocked: true }, blockedRefusal('blocked')]) assert.equal(authFail(e), true, JSON.stringify(e));
  for (const e of [{ status: 409 }, { code: 409 }, { status: 422 }, { status: 403 }, { status: 409, orgBlocked: 'yes' }, null, undefined]) assert.equal(authFail(e), false, JSON.stringify(e));
  for (const e of [{ status: 401 }, { status: 409, orgBlocked: true }]) assert.equal(isAuthFailure(e), true, JSON.stringify(e));
  for (const e of [{ status: 409 }, { status: 422 }, null]) assert.equal(isAuthFailure(e), false, JSON.stringify(e));
  assert.deepEqual([blockedRefusal('x').code, blockedRefusal('x').orgBlocked, blockedRefusal('x').message], [409, true, 'x'], 'still 409: the plugin’s CLI reads that code from sf-conn.mjs');
});

for (const [what, refuse, words] of [
  ['another hold while one from the last minutes is on no order', looseHold, /^A hold of 26\.40 \(PA-0009\) was placed on this customer’s card in the last few minutes and isn’t on any order\./],
  ['a second refund of what was charged too much while the first is on its way', refundOnItsWay, /^The refund of what was charged too much is already on its way/],
]) {
  test(`${what} is refused in its own words in every mode, and the sign-in screen stays shut`, async () => {
    const e = await refuse();
    assert.match(e.message, words);
    assert.notEqual(e.orgBlocked, true);
    for (const [mode, got] of Object.entries(modes(e))) {
      assert.equal(got.message, e.message, mode);
      assert.equal(authFail(got), false, mode);
      assert.equal(isAuthFailure(got), false, mode);
      const { text, gates } = shown(got);
      assert.equal(text, e.message, mode);
      assert.deepEqual(gates, [], `${mode}: no sign-in screen`);
    }
  });
}

test('on the pay panel: the refused hold shows in its own words; a blocked org shows the sign-in screen', async () => {
  const demo = createDemo({ latency: false });
  let answer = null;
  hooks.j = (url, opts) => (url === '/api/cs/action' && answer ? Promise.reject(answer) : demo.route(url, opts));
  hooks.render = () => {}; hooks.go = () => {};
  let short = null;
  for (const acc of ['DACC00000000001', 'DACC00000000002', 'DACC00000000003', 'DACC00000000004', 'DACC00000000005', 'DACC00000000006']) {
    const svc = await demo.route(`/api/service/customer/${acc}`).catch(() => null);
    for (const o of svc?.orders || []) { const d = await demo.route(`/api/cs/order/${o.Id}`); if (!short && d.money?.missing > 0.005) short = { acc, svc, d }; }
  }
  assert.ok(short, 'a sample order is short');
  const preview = async (e) => {
    answer = e;
    const gates = [];
    hooks.gate = (s) => gates.push(s);
    Object.assign(S, { cust: { id: short.acc, svc: short.svc, err: {} }, order: { id: short.d.order.Id, data: short.d, error: null }, panel: null });
    openPanel('pay');
    S.panel.fillId = 'f1';
    approval('f1').preview();
    for (let i = 0; i < 200 && !(S.panel && !S.panel.busy && (S.panel.preview || S.panel.error)); i++) await new Promise((r) => setTimeout(r, 5));
    return { error: S.panel.error, gates };
  };
  const refusal = await looseHold();
  for (const [mode, got] of Object.entries(modes(refusal))) {
    assert.deepEqual(await preview(got), { error: refusal.message, gates: [] }, mode);
  }
  const blocked = 'Alias "om-console" points at someone@blocked.example, an org this deployment refuses to run against. Log in to your OM org instead.';
  for (const [mode, got] of Object.entries(modes(blockedRefusal(blocked)))) {
    assert.deepEqual(await preview(got), { error: blocked, gates: [{ error: blocked }] }, mode);
  }
  Object.assign(S, { cust: null, order: null, panel: null });
});

test('locally, an alias that points at a blocked org is refused with the mark, and both pages show the sign-in screen', async () => {
  const display = { status: 0, result: { instanceUrl: 'https://blocked.my.salesforce.com', username: 'someone@blocked.example', apiVersion: '62.0' } };
  const c = createConn({ alias: 'om-console', run: async (args) => (args[1] === 'display' ? display : { status: 1, message: `unexpected ${args.join(' ')}` }) });
  const e = await c.requireConn().then(() => assert.fail('refused'), (x) => x);
  assert.deepEqual([e.code, e.orgBlocked], [409, true]);
  assert.match(e.message, /an org this deployment refuses to run against/);
  // What server.mjs answers, read back by each page.
  const status = serverStatus(e), body = JSON.parse(JSON.stringify(errorBody(e)));
  assert.deepEqual(body, { error: e.message, orgBlocked: true });
  const service = errorFrom(body, status);
  assert.deepEqual(shown(service).gates, [{ error: e.message }]);
  assert.equal(isAuthFailure(Object.assign(new Error(body.error), { status, kind: body.kind, orgBlocked: body.orgBlocked === true })), true);
  // The pages read it the way this test does.
  assert.match(src('../server.mjs'), /send\(res, e\.code && e\.code >= 400 && e\.code < 600 \? e\.code : 500, errorBody\(e\)\)/);
  assert.match(src('../public/service/app.js'), /throw Object\.assign\(e, \{ status: e\.status \?\? e\.code \}\)/);
  assert.match(src('../public/service/app.js'), /if \(!r\.ok\) throw errorFrom\(/);
  assert.match(src('../public/index.html'), /if \(!r\.ok\) throw Object\.assign\(new Error\(b\.error \|\| r\.statusText\), \{ status: r\.status, kind: b\.kind, orgBlocked: b\.orgBlocked === true \}\)/);
  for (const re of [/if \(PLATFORM\) \{ try \{ return await \(await platformMode\(\)\)\.route\(url, opts\); \} catch \(e\) \{ throw Object\.assign\(e, \{ status: e\.code \}\); \} \}/,
    /if \(BROWSER\) \{ try \{ return await \(await browserAuth\(\)\)\.route\(url, opts\); \} catch \(e\) \{ throw Object\.assign\(e, \{ status: e\.code \}\); \} \}/]) assert.match(src('../public/index.html'), re);
});

test('hosted, a blocked domain and a blocked login are refused with the mark', async () => {
  const e = await browser.login('https://blocked.my.salesforce.com').then(() => assert.fail('refused'), (x) => x);
  assert.deepEqual([e.code, e.orgBlocked, e.message], [409, true, BLOCKED_MESSAGE]);
  // A blocked login on a domain that doesn't look like one: Salesforce redirects back, the page reads who signed in, revokes the
  // token and refuses.
  const was = { location: globalThis.location, history: globalThis.history, fetch: globalThis.fetch };
  const seen = [];
  try {
    globalThis.location = { search: '?code=c1&state=s1', pathname: '/', origin: 'http://localhost:5178', hash: '', replace() {}, assign() {} };
    globalThis.history = { replaceState() {} };
    store.set('omc.pkce', JSON.stringify({ verifier: 'v', state: 's1', domain: 'https://acme.my.salesforce.com', clientId: 'c', back: '' }));
    const json = (b) => ({ ok: true, status: 200, json: async () => b });
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      if (/oauth2\/token$/.test(url)) return json({ access_token: 'T', refresh_token: 'R', instance_url: 'https://acme.my.salesforce.com', id: 'https://login.salesforce.com/id/00D000000000001/005000000000001AAA' });
      if (/\/services\/data\/$/.test(url)) return json([{ version: '62.0' }]);
      if (/\/query\?q=/.test(url)) return json({ records: [{ Username: 'someone@blocked.example' }] });
      if (/oauth2\/revoke$/.test(url)) return json({});
      throw new Error(`unexpected ${url}`);
    };
    const g = await browser.completeLogin().then(() => assert.fail('refused'), (x) => x);
    assert.deepEqual([g.code, g.orgBlocked, g.message], [409, true, 'someone@blocked.example is in an org this deployment refuses to run against.']);
    assert.ok(seen.some((u) => /oauth2\/revoke$/.test(u)), 'the blocked org’s token is revoked');
    assert.equal(store.get('omc.auth'), undefined, 'nothing is kept');
    assert.equal(browser.status().connected, false);
  } finally { Object.assign(globalThis, was); store.clear(); }
  // Both pages show these on the sign-in screen at once (showGate), not through j().
  for (const f of ['../public/index.html', '../public/service/app.js']) assert.match(src(f), /try \{ await b\.completeLogin\(\); \} catch \(e\) \{ return showGate\(\{ error: e\.message \}\); \}/, f);
});

test('in Cowork, a blocked org is refused with the mark, and the console shows the sign-in screen', async () => {
  const answer = (status_code, body, url) => ({ content: [{ type: 'text', text: JSON.stringify({ status_code, body, url }) }] });
  const blocked = connectorRequest(async (t, a) => answer(200, { records: [] }, `https://blocked.my.salesforce.com${a.url}`), { blocked: CONFIG.blocked });
  const e = await blocked(PROBE).then(() => assert.fail('refused'), (x) => x);
  assert.deepEqual([e.code, e.orgBlocked], [409, true]);
  assert.equal(isAuthFailure(modes(e)['in the page']), true);
});

test('inside Salesforce, a blocked app domain signs nothing in', async () => {
  const p = createPlatform({ host: () => 'blocked--c.my.salesforce.app', fetchImpl: async (url) => assert.fail(`nothing is asked: ${url}`) });
  assert.deepEqual(await p.status(), { connected: false, error: BLOCKED_MESSAGE });
});

test('hosted, a kept session is held to the block list as it is now, at load and later', async () => {
  const was = globalThis.fetch, seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return { ok: true, status: 200, json: async () => ({}) }; };
  const kept = (username) => store.set('omc.auth', JSON.stringify({ accessToken: 'T', refreshToken: 'R', instanceUrl: 'https://acme.my.salesforce.com', domain: 'https://acme.my.salesforce.com', clientId: 'c', username, apiVersion: '62.0' }));
  const refusedNow = async (b) => {
    assert.deepEqual(b.status(), { connected: false, error: BLOCKED_MESSAGE });
    const e = await b.route('/api/limits').then(() => assert.fail('refused'), (x) => x);
    assert.deepEqual([e.code, e.orgBlocked, e.message], [409, true, BLOCKED_MESSAGE]);
    assert.equal(store.get('omc.auth'), undefined, 'the kept session is dropped');
    assert.ok(seen.length && seen.every((u) => /oauth2\/revoke$/.test(u)), 'its token is revoked, and nothing else is sent');
  };
  try {
    // Signed in before the org was blocked, then the page is reloaded: the session sessionStorage kept is refused.
    kept('someone@blocked.example');
    await refusedNow(await import("../../../public/composition/browser.js?kept-blocked"));
    // Signed in to an org the list allows, which the deployment blocks while the page is open.
    seen.length = 0; kept('someone@acme.example');
    const b = await import("../../../public/composition/browser.js?kept-allowed");
    assert.equal(b.status().connected, true);
    await withConfig({ blocked: [/@acme\.example$/i] }, () => refusedNow(b));
  } finally { globalThis.fetch = was; store.clear(); }
});

// A deployment's own om-config.js: the hosted sign-in falls back to its domain and consumer key, asks for what it leaves
// empty, and an empty block list refuses nobody on any sign-in path.
async function signIn(domain, clientId, includeScope = false) {
  const was = { location: globalThis.location };
  let went = null;
  try {
    globalThis.location = { search: '', pathname: '/', origin: 'http://localhost:5178', hash: '', assign: (u) => { went = new URL(u); } };
    await browser.login(domain, clientId);
    return { domain: went.origin, clientId: went.searchParams.get('client_id'), ...(includeScope && { scope: went.searchParams.get('scope') }) };
  } finally { Object.assign(globalThis, was); store.clear(); }
}
const withConfig = async (c, fn) => { const was = { ...CONFIG }; Object.assign(CONFIG, c); try { return await fn(); } finally { Object.assign(CONFIG, was); } };

test('hosted, an empty My Domain and consumer key are the deployment’s own', () => withConfig({ domain: 'https://acme.my.salesforce.com', clientId: 'acme-key' }, async () => {
  assert.deepEqual(await signIn('', ''), { domain: 'https://acme.my.salesforce.com', clientId: 'acme-key' });
  assert.deepEqual(await signIn(' https://other.my.salesforce.com/ ', ' other-key '), { domain: 'https://other.my.salesforce.com', clientId: 'acme-key' });
  assert.deepEqual(await signIn('https://other.my.salesforce.com///', 'k'), { domain: 'https://other.my.salesforce.com', clientId: 'acme-key' });
  const slashes = await signIn('https://other.my.salesforce.com' + '/'.repeat(1e5) + 'x', 'k').then(() => assert.fail('refused'), (e) => e);
  assert.equal(slashes.code, 400);
}));

test('hosted, a deployment with no domain or consumer key asks for them', () => withConfig({ domain: '', clientId: '' }, async () => {
  const noDomain = await signIn('', 'k').then(() => assert.fail('asked'), (e) => e);
  assert.deepEqual([noDomain.code, noDomain.message], [400, 'Enter your org\'s My Domain URL, e.g. https://yourdomain.my.salesforce.com']);
  const noKey = await signIn('https://acme.my.salesforce.com', '').then(() => assert.fail('asked'), (e) => e);
  assert.deepEqual([noKey.code, noKey.message], [400, 'Enter the consumer key of your org\'s External Client App']);
  assert.deepEqual(await signIn('https://acme.my.salesforce.com', 'k'), { domain: 'https://acme.my.salesforce.com', clientId: 'k' });
}));

test('an empty block list refuses nobody, on every sign-in path', () => withConfig({ blocked: [] }, async () => {
  assert.deepEqual(await signIn('https://blocked.my.salesforce.com', 'k'), { domain: 'https://blocked.my.salesforce.com', clientId: 'k' });
  const display = { status: 0, result: { instanceUrl: 'https://blocked.my.salesforce.com', username: 'someone@blocked.example', apiVersion: '62.0' } };
  const c = createConn({ alias: 'om-console', run: async (args) => (args[1] === 'display' ? display : { status: 0, result: { accessToken: 'T' } }) });
  assert.equal((await c.getConn()).username, 'someone@blocked.example');
  const answer = (status_code, body, url) => ({ content: [{ type: 'text', text: JSON.stringify({ status_code, body, url }) }] });
  await connectorRequest(async (t, a) => answer(200, { records: [] }, `https://blocked.my.salesforce.com${a.url}`), { blocked: CONFIG.blocked })(PROBE);
  const p = createPlatform({ host: () => 'blocked--c.my.salesforce.app', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ username: 'someone@blocked.example' }) }) });
  assert.equal((await p.status()).connected, true);
}));

test('hosted requests Agentforce scopes only when enabled', async () => {
  const domain = 'https://acme.my.salesforce.com';
  const scopes = (agentEnabled) => withConfig({ clientId: 'approved', agentEnabled }, () => signIn(domain, 'override', true));
  assert.deepEqual(await scopes(false), { domain, clientId: 'approved', scope: 'api refresh_token' });
  assert.deepEqual(await scopes(true), { domain, clientId: 'approved', scope: 'api refresh_token chatbot_api sfap_api' });
});
