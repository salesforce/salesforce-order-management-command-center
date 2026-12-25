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
import { once } from 'node:events';
import http from 'node:http';
import { loginArguments, readPublic, startHost } from '../../../node/shared/host.mjs';
import { createCore as command } from '../../../public/operations-console/data/core.js';
import { createCore as service } from '../../../public/service-center/data/core.js';
import { shareUrls, startShare } from '../../../node/shared/share.mjs';

async function launch(t, options) {
  let opening;
  const server = startHost({ ...options, port: 0, announce: (url) => { opening = new URL(url); } });
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  opening.hostname = '127.0.0.1';
  const base = opening.origin;
  const boot = await fetch(opening);
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get('cache-control'), 'no-store');
  assert.equal(boot.headers.get('referrer-policy'), 'no-referrer');
  const setCookie = boot.headers.get('set-cookie');
  assert.match(setCookie, /; Path=\/api\/; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  assert.ok(cookie.startsWith(`omcLocalSession-${opening.port}=`));
  const proof = (await boot.text()).match(/setItem\('omc\.localSession', "([A-Za-z0-9_-]{43})"\)/)?.[1];
  assert.ok(proof);
  const auth = { cookie, 'x-om-local-session': proof };
  const get = (url, init = {}) => {
    const headers = new Headers(auth);
    if (init.method && init.method !== 'GET') {
      headers.set('origin', base);
      headers.set('content-type', 'application/json');
    }
    for (const [key, value] of new Headers(init.headers)) headers.set(key, value);
    return fetch(base + url, { ...init, headers });
  };
  return { opening, base, auth, get };
}

test('local request meter attributes Service routes and reads of shared routes from the Service page', async (t) => {
  const { get } = await launch(t, {
    createCore: ({ request }) => ({ route: (url) => request(`/fixture${url}`) }),
    connectionFactory: () => ({ requireConn: async () => null, api: async () => ({ records: [] }) }),
  });
  for (const [path, options] of [
    ['/api/cs/me'], ['/api/service/customer/001000000000001AAA'],
    ['/api/account/001000000000001AAA', { headers: { 'X-OM-Source': 'service' } }], ['/api/dashboard'],
  ]) assert.equal((await get(path, options)).status, 200, path);
  const { entries } = await (await get('/api/meter')).json();
  assert.deepEqual(entries.map(({ source }) => source), ['service', 'service', 'service', 'dashboard']);
});

const connectionFactory = () => ({ current: () => null, sf: async () => ({ status: 1 }), requireConn: async () => { throw Object.assign(new Error('Sign in'), { code: 401 }); }, getConn: async () => null });
test('login command arguments permit only the declared environments and HTTPS Salesforce domains', () => {
  const fixed = ['org', 'login', 'web', '--alias', 'fixture', '--instance-url'];
  for (const [env, url] of [['production', 'https://login.salesforce.com'], ['sandbox', 'https://test.salesforce.com']]) {
    assert.deepEqual(loginArguments(env, 'ignored', 'fixture'), [...fixed, url]);
  }
  assert.deepEqual(loginArguments('custom', 'https://fixture.my.salesforce.com/', 'fixture'), [...fixed, 'https://fixture.my.salesforce.com']);
  assert.deepEqual(loginArguments('custom', 'https://fixture--test.sandbox.my.salesforce.com', 'fixture'), [...fixed, 'https://fixture--test.sandbox.my.salesforce.com']);
  for (const url of ['--help', 'http://fixture.my.salesforce.com', 'https://fixture.my.salesforce.com;echo bad', 'https://fixture.my.salesforce.com\necho bad',
    'https://fixture.my.salesforce.com/--help', 'https://fixture.my.salesforce.com?x=1', 'https://fixture.my.salesforce.com.evil.invalid', 'https://user@fixture.my.salesforce.com']) {
    assert.throws(() => loginArguments('custom', url, 'fixture'), { code: 400 }, url);
  }
  for (const env of ['constructor', '__proto__', '--help', 'unknown']) assert.throws(() => loginArguments(env, null, 'fixture'), { code: 400 }, env);
  assert.throws(() => loginArguments('custom', 'https://login.salesforce.com', 'fixture'), { code: 400 });
});
test('the public reader only accepts declared asset names, including their canonical aliases', async () => {
  const legacy = await readPublic('tokens.css'), canonical = await readPublic('shared/ui/tokens.css');
  assert.ok(Buffer.isBuffer(legacy)); assert.deepEqual(legacy, canonical);
  assert.equal(await readPublic('tokens.css', 'utf8'), canonical.toString());
  for (const name of ['source-layout.js', '../server.mjs', '/etc/passwd', 'service/../../server.mjs', 'shared/ui/../ui/tokens.css', '%2e%2e/server.mjs', 'constructor', '__proto__']) {
    await assert.rejects(readPublic(name), { code: 404, message: 'Not found' }, name);
  }
});
async function host(t, createCore, profile) {
  return (await launch(t, { createCore, profile, connectionFactory })).get;
}
test('Command host serves canonical and legacy assets with stable document URLs and no Service access', async (t) => {
  const get = await host(t, command, 'operations-console');
  const page = await get('/?demo=1');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /operations-console\/transport\/browser.js/);
  for (const path of ['/?code=fixture', '/index.html?code=fixture']) {
    const callback = await get(path);
    assert.equal(callback.status, 200);
    assert.equal(callback.headers.get('referrer-policy'), 'no-referrer');
    await callback.text();
  }
  const alias = await get('/console-kit.js?fresh=1', { redirect: 'manual' });
  assert.equal(alias.status, 200);
  assert.match(await alias.text(), /export \* from "\.\/operations-console\/console-kit\.js"/);
  const script = await get('/operations-console/console-kit.js');
  assert.equal(script.status, 200); assert.match(script.headers.get('content-type'), /javascript/);
  for (const asset of ['/tokens.css', '/shared/ui/tokens.css']) assert.equal((await get(asset)).status, 200, asset);
  for (const asset of ['/service/', '/service-center/app.js', '/om-actions.js', '/om-core.js', '/source-layout.js', '/node/shared/host.mjs', '/test/support/fake-org.mjs', '/.secrets/netrc', '/%2e%2e%2fserver.mjs']) assert.equal((await get(asset)).status, 404, asset);
  assert.equal((await get('/api/cs/action', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  assert.equal((await get('/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const refused = await new Promise((resolve, reject) => {
    http.get(new URL('/api/status', page.url), { headers: { host: 'attacker.invalid' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(refused, 403);
});
test('Service standalone host retains its /service document and auth callback path', async (t) => {
  const get = await host(t, service, 'service-center');
  const root = await get('/?demo=1', { redirect: 'manual' });
  assert.equal(root.status, 302); assert.equal(root.headers.get('location'), '/service/?demo=1');
  const callback = await get('/?code=fixture', { redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/service/?code=fixture');
  assert.equal(callback.headers.get('referrer-policy'), 'no-referrer');
  const page = await get('/service/?demo=1');
  assert.equal(page.status, 200); assert.match(await page.text(), /service-center\/app.js/);
  for (const path of ['/service/', '/service/index.html']) {
    const response = await get(path);
    assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  }
  const stylesheet = await get('/service/archivo.css');
  assert.match(stylesheet.headers.get('content-type'), /^text\/css/);
  const fontNames = [...(await stylesheet.text()).matchAll(/url\("(archivo[^"]*\.woff2)"\)/g)].map(([, file]) => file);
  assert.deepEqual(fontNames, ['archivo-vietnamese.woff2', 'archivo-latin-ext.woff2', 'archivo.woff2']);
  for (const file of fontNames) {
    const font = await get('/service/' + file);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get('content-type'), 'font/woff2');
    assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString('ascii'), 'wOF2');
  }
  assert.match(await (await get('/service/archivo-OFL.txt')).text(), /SIL Open Font License/);
  assert.equal((await get('/service-center/app.js')).status, 200);
  assert.equal((await get('/operations-console/console-kit.js')).status, 404);
  assert.equal((await get('/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const post = await get('/?demo=1', { method: 'POST', redirect: 'manual' });
  assert.equal(post.status, 302); assert.equal(post.headers.get('location'), '/service/?demo=1');
});
test('split host handlers preserve API guards, reads, action validation, logout and error status', async (t) => {
  const calls = [];
  const { base, auth, get } = await launch(t, {
    createCore: () => ({ reset() {}, route: async (url) => {
      if (url === '/api/refused') throw Object.assign(new Error('Refused'), { code: 422 });
      if (url === '/api/agent/info') return { agent: null };
      return { url };
    } }),
    createActions: () => ({ run: async (body) => { calls.push(body); return { ok: true }; } }),
    connectionFactory: () => ({ current: () => null, getConn: async () => null, requireConn: async () => null,
      sf: async (args) => { calls.push(args); }, clear: () => calls.push('clear') }),
  });
  const invalidHost = await new Promise((resolve, reject) => {
    http.get(base + '/api/status', { headers: { host: 'localhost:invalid' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(invalidHost, 400);
  for (const headers of [{}, { cookie: auth.cookie }, { 'x-om-local-session': auth['x-om-local-session'] }]) {
    assert.equal((await fetch(base + '/api/meter', { headers })).status, 401);
    assert.equal((await fetch(base + '/api/logout', { method: 'POST', headers: { ...headers, origin: base } })).status, 401);
  }
  assert.equal((await fetch(base + '/api/logout', { method: 'POST', headers: auth })).status, 403);
  for (const path of ['/api/login', '/api/logout', '/api/agent/session', '/api/agent/message', '/api/cs/action']) {
    assert.equal((await get(path, { method: 'POST', headers: { origin: 'https://other.example' } })).status, 403, path);
    assert.equal((await get(path, { method: 'POST', headers: { 'content-type': 'text/plain' } })).status, 415, path);
  }
  assert.deepEqual(await (await get('/api/example?q=1')).json(), { url: '/api/example?q=1' });
  assert.equal((await get('/api/refused')).status, 422);
  assert.equal((await get('/api/agent/session', { method: 'POST' })).status, 404);
  assert.equal((await get('/api/meter')).status, 200);
  for (const query of ['env=constructor', 'env=custom&url=--help', 'env=custom&url=https%3A%2F%2Fevil.invalid']) {
    assert.equal((await get('/api/login?' + query, { method: 'POST' })).status, 400, query);
  }
  assert.equal((await get('/console-kit.js', { method: 'POST' })).status, 404);
  const action = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
  assert.equal((await get('/api/cs/action', { ...action, headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await get('/api/cs/action', { ...action, headers: { ...action.headers, origin: 'http://attacker.invalid' } })).status, 403);
  assert.equal((await get('/api/cs/action', { ...action, headers: { ...action.headers, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.deepEqual(calls, []);
  assert.equal((await get('/api/cs/action', { ...action, headers: { ...action.headers, origin: base } })).status, 200);
  assert.deepEqual(calls, [{}]);
  assert.equal((await get('/api/logout', { method: 'POST' })).status, 200);
  assert.deepEqual(calls.slice(1), [['org', 'logout', '--target-org', process.env.OM_ORG_ALIAS || 'om-console', '--no-prompt'], 'clear']);
});
test('two local listeners retain independent cookies and origin proofs on the same hostname', async (t) => {
  const config = { createCore: () => ({}), connectionFactory };
  const [first, second] = await Promise.all([launch(t, config), launch(t, config)]);
  const cookie = `${first.auth.cookie}; ${second.auth.cookie}`;
  for (const [current, other] of [[first, second], [second, first]]) {
    const opened = await fetch(current.opening, { headers: { accept: 'application/json' } });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get('cache-control'), 'no-store');
    assert.equal(opened.headers.get('set-cookie').split(';')[0], current.auth.cookie);
    assert.equal((await opened.json()).originProof, current.auth['x-om-local-session']);
    assert.equal((await current.get('/api/status', { headers: { cookie } })).status, 200);
    assert.equal((await current.get('/api/status', { headers: { cookie: other.auth.cookie } })).status, 401);
    assert.equal((await current.get('/api/status', { headers: { cookie, 'x-om-local-session': other.auth['x-om-local-session'] } })).status, 401);
  }
});

test('share wildcard addresses are announced as concrete browser URLs', () => {
  const interfaces = {
    loopback: [{ family: 'IPv4', address: '127.0.0.1' }, { family: 'IPv6', address: '::1', scopeid: 0 }],
    network: [
      { family: 'IPv4', address: '192.0.2.10' },
      { family: 'IPv6', address: '2001:db8::10', scopeid: 0 },
      { family: 'IPv6', address: 'fe80::10', scopeid: 1 },
    ],
  };
  assert.deepEqual(shareUrls('::', 5179, interfaces), [
    'http://127.0.0.1:5179', 'http://[::1]:5179', 'http://192.0.2.10:5179', 'http://[2001:db8::10]:5179',
  ]);
  assert.deepEqual(shareUrls('0.0.0.0', 5179, interfaces), ['http://127.0.0.1:5179', 'http://192.0.2.10:5179']);
  assert.deepEqual(shareUrls('::1', 5179, interfaces), ['http://[::1]:5179']);
  assert.deepEqual(shareUrls('::', 5179, {}), ['http://[::1]:5179']);
});

test('the share host serves demo assets and never exposes an org API or source infrastructure', async (t) => {
  const originalHost = process.env.SHARE_HOST;
  delete process.env.SHARE_HOST;
  const server = startShare({ port: 0 });
  if (originalHost !== undefined) process.env.SHARE_HOST = originalHost;
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  assert.equal(server.address().address, '127.0.0.1');
  const get = (url, options) => fetch(`http://127.0.0.1:${server.address().port}${url}`, options);
  const redirect = await get('/', { redirect: 'manual' });
  assert.equal(redirect.status, 302); assert.equal(redirect.headers.get('location'), '/?demo=1');
  const page = await get('/?demo=1');
  assert.equal(page.status, 200); assert.match(await page.text(), /operations-console\/transport\/browser.js/);
  const alias = await get('/console-state.js');
  assert.equal(alias.status, 200); assert.match(await alias.text(), /export \* from/);
  for (const name of ['/operations-console/console-state.js', '/tokens.css']) assert.equal((await get(name)).status, 200, name);
  for (const name of ['/source-layout.js', '/node/shared/host.mjs', '/test/support/fake-org.mjs', '/%2e%2e%2fserver.mjs']) assert.equal((await get(name)).status, 404, name);
  const servicePage = await get('/service/index.html');
  assert.equal(servicePage.status, 200);
  assert.equal(servicePage.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.equal(servicePage.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await get('/service/archivo.woff2')).headers.get('content-type'), 'font/woff2');
  const api = await get('/api/status');
  assert.equal(api.status, 404); assert.match(await api.text(), /not connected to an org/);
});
