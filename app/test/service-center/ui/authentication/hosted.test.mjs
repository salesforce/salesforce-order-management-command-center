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
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPlaywright } from '../../../../tools/browser-kit.mjs';
import { staticSite } from '../../../../tools/shared/static-site.mjs';
import { PUBLIC_SOURCES } from '../../../../public/source-layout.js';
import { fakeOrg } from '../../../support/fake-org.mjs';
import { CUSTOMER } from '../../../support/service-center/navigation.mjs';
import { authOptions, holdResponse, json, openAuthSession, signedOut, USER } from '../../../support/service-center/authentication.mjs';

const pw = await loadPlaywright(), options = authOptions(pw);
const org = 'https://fixture.my.salesforce.com';
const hasOperations = Object.hasOwn(PUBLIC_SOURCES, 'index.html');
const packageCallback = hasOperations ? '/' : '/service/';
const authorizePath = '/services/oauth2/authorize', tokenPath = '/services/oauth2/token';
const revokePath = '/services/oauth2/revoke';
const userId = '005000000000001AAA';
const secondUserId = '005000000000002AAA', secondUser = 'second-agent@example.invalid';
const agentOrigin = 'https://api.salesforce.com';
const agentApi = '/einstein/ai-agent/v1';
const agentId = '0Xx000000000004CAA';

const api = '/services/data/v68.0';
const customerName = 'Avery Chen';
const signInFailed = 'Sign-in was not completed. Try again.';

async function hostedRead(fixture, address) {
  const resource = address.pathname.slice(api.length) + address.search;
  if (!/^\/(?:query\?q=|sobjects\/\w+\/describe$)/.test(resource)) return;
  try { return json(await fixture.request(resource)); }
  catch (error) {
    if (error.httpStatus === 404) return json([{ errorCode: 'NOT_FOUND' }], 404);
    throw error;
  }
}

async function standaloneServer(t, prefix) {
  const output = mkdtempSync(join(tmpdir(), 'om-service-only-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  staticSite(fileURLToPath(new URL('../../../../public/', import.meta.url)), output, { serviceOnly: true });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const relative = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : '../';
    const file = resolve(output, relative.endsWith('/') || !relative ? relative + 'index.html' : relative);
    if (file.startsWith(output + sep)) {
      try {
        const body = readFileSync(file);
        res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
        return res.end(body);
      } catch (e) {
        if (e.code !== 'ENOENT' && e.code !== 'EISDIR') throw e;
      }
    }
    res.writeHead(404);
    return res.end();
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return { url: `http://localhost:${server.address().port}`, stop: () => server.close() };
}

async function openHosted(t, name, path, exchange, { prefix, outcome, callbackError, revocation = null, agent } = {}) {
  const serviceOnly = prefix !== undefined;
  const server = serviceOnly ? await standaloneServer(t, prefix) : undefined;
  const fixture = fakeOrg({
    objects: agent ? ['Account', 'BotDefinition'] : ['Account'],
    schema: { BotDefinition: [{ name: 'Id' }, { name: 'DeveloperName' }] },
    queries: [
      [new RegExp(` FROM Account WHERE Id = '${CUSTOMER}'`, 'i'), [{ Id: CUSTOMER, Name: customerName }]],
      [new RegExp(`^SELECT Username FROM User WHERE Id = '${userId}'$`), [{ Username: USER }]],
      [new RegExp(`^SELECT Username FROM User WHERE Id = '${secondUserId}'$`), [{ Username: secondUser }]],
      [/FROM BotDefinition/, [{ Id: agentId }]],
    ],
  });
  return openAuthSession(t, pw, name, {
    path, server,
    async handle(call) {
      const { address, path, method, request, origin } = call;
      if (agent && call.local && method === 'GET' && path === '/shared/transport/om-config.js') {
        return { contentType: 'text/javascript', body: 'export const CONFIG = { blocked: [], clientId: "", domain: "", agentEnabled: true };' };
      }
      if (agent && address.origin === agentOrigin) return agent.handle(call);
      if (address.origin !== org) return;
      const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
      const reply = (value, status) => ({ ...json(value, status), headers });
      if (method === 'OPTIONS' && path.startsWith('/services/')) return { status: 204, headers };
      if (method === 'GET' && path === authorizePath) {
        const callback = new URL(address.searchParams.get('redirect_uri'));
        assert.equal(callback.origin, origin);
        assert.equal(callback.pathname, serviceOnly ? prefix + 'service/' : packageCallback);
        if (callbackError || outcome === 'cancel') {
          callback.searchParams.set('error', 'access_denied');
          callback.searchParams.set('error_description', callbackError || 'Fixture sign-in canceled');
        } else callback.searchParams.set('code', 'fixture-code');
        callback.searchParams.set('state', outcome === 'mismatch' ? 'unmatched' : address.searchParams.get('state'));
        return { status: 302, headers: { location: callback.href } };
      }
      if (method === 'POST' && path === tokenPath) return { ...await exchange.respond(), headers };
      if (method === 'POST' && path === revokePath) return { ...await (revocation ? revocation.respond() : json({})), headers };
      const authorization = request.headers().authorization;
      if (authorization !== 'Bearer fixture-access' && !(agent && authorization === 'Bearer fixture-second-access')) return;
      if (method === 'GET' && path === '/services/data/') return reply([{ version: '68.0' }]);
      if (method === 'GET' && path.startsWith(api + '/')) {
        const response = await hostedRead(fixture, address);
        return response && { ...response, headers };
      }
      if (method === 'POST' && path === api + '/composite') {
        const { compositeRequest } = request.postDataJSON();
        const compositeResponse = await Promise.all(compositeRequest.map(async ({ method, url, referenceId }) => {
          assert.equal(method, 'GET', 'the hosted customer screen only batches reads');
          assert.ok(url.startsWith(api + '/'));
          const response = await hostedRead(fixture, new URL(url, org));
          assert.ok(response, `Unexpected composite read: ${url}`);
          return { referenceId, httpStatusCode: response.status, body: response.json };
        }));
        return reply({ compositeResponse });
      }
    },
  });
}

for (const fails of [false, true]) {
  test(`Service hosted OAuth ${fails ? 'returns token errors to the Service sign-in gate' : 'returns from the shared callback and survives reload'}`, options, async (t) => {
    const exchange = holdResponse(t);
    const revocation = fails ? null : holdResponse(t);
    const hash = fails ? '#/' : `#/c/${CUSTOMER}`;
    const path = '/service/?auth=browser&lang=fr' + hash;
    const s = await openHosted(t, fails ? 'service-oauth-denied' : 'service-oauth-return', path, exchange, { revocation });
    const { page } = s;
    await signedOut(page);
    assert.equal(await page.locator('#customUrl').isVisible(), false);
    await page.locator('#bDomain').fill(org);
    await page.locator('#bClient').fill('fixture-client');
    await page.locator('[data-env=borg]').click();
    await exchange.started;
    assert.equal(new URL(page.url()).pathname, packageCallback);
    assert.equal(await page.locator('#app').isVisible(), false);
    const authorize = s.calls.find((call) => call.path === authorizePath).address.searchParams;
    const token = new URLSearchParams(s.calls.find((call) => call.path === tokenPath).request.postData());
    assert.equal(authorize.get('redirect_uri'), s.url + packageCallback);
    assert.equal(token.get('redirect_uri'), s.url + packageCallback);
    assert.equal(token.get('code'), 'fixture-code');

    exchange.release(fails ? json({ error_description: 'Fixture token exchange denied' }, 400)
      : json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', instance_url: org, id: org + '/id/org/' + userId }));
    await page.waitForURL(s.url + path);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.pkce')), null);
    if (fails) {
      await signedOut(page, signInFailed);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
    } else {
      const customer = page.locator('#idbar').getByRole('heading', { name: customerName, exact: true });
      await customer.waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'), 'fr');
      assert.equal(await page.locator('#orgName').innerText(), USER);
      assert.equal(await page.locator('#console').isVisible(), hasOperations);
      if (hasOperations) assert.equal(new URL(await page.locator('#console').getAttribute('href'), page.url()).pathname, '/');
      await page.reload();
      await customer.waitFor();
      assert.equal(page.url(), s.url + path);
      assert.equal(await page.locator('#orgName').innerText(), USER);
      await page.evaluate(() => {
        sessionStorage.setItem('omsvc.verified', '{"sample":"checked"}');
        sessionStorage.setItem('other.preference', 'kept');
      });
      await page.locator('#logout').click();
      await revocation.started;
      await signedOut(page);
      assert.equal(await customer.count(), 0);
      assert.deepEqual(await page.evaluate(() => ({
        auth: sessionStorage.getItem('omc.auth'),
        serviceKeys: Object.keys(sessionStorage).filter((key) => key.startsWith('omsvc.')),
        unrelated: sessionStorage.getItem('other.preference'),
      })), { auth: null, serviceKeys: [], unrelated: 'kept' });
      assert.equal(page.url(), s.url + path);
      const revokeAnswer = page.waitForResponse((response) => new URL(response.url()).pathname === revokePath);
      revocation.release(json({ error: 'Fixture revocation unavailable' }, 503));
      assert.equal((await revokeAnswer).status(), 503);
      await signedOut(page);
    }
    assert.deepEqual(s.calls.filter(({ method, path }) => method === 'POST' && path !== api + '/composite').map(({ path }) => path), fails ? [tokenPath] : [tokenPath, revokePath]);
    s.assertHealthy();
  });
}

async function openHostedAgent(t, name, { initialStart } = {}) {
  const tokens = ['fixture-access', 'fixture-second-access'];
  const sessionIds = ['fixture-first-session', 'fixture-second-session'];
  const replies = ['First fixture reply.', 'Second fixture reply.'];
  const exchanges = tokens.values();
  const exchange = { respond: () => {
    const access_token = exchanges.next().value;
    assert.ok(access_token, 'only two fixture OAuth exchanges are expected');
    const id = access_token === tokens[0] ? userId : secondUserId;
    return json({ access_token, instance_url: org, id: org + '/id/org/' + id, scope: 'api chatbot_api sfap_api' });
  } };
  const revocation = holdResponse(t);
  const sessionStarts = [], messages = [];
  const agent = {
    async handle({ request, method, path, origin }) {
      const headers = {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'authorization,content-type,x-session-end-reason',
        'access-control-allow-methods': 'POST,DELETE,OPTIONS',
      };
      const reply = (value, status) => ({ ...json(value, status), headers });
      if (method === 'OPTIONS' && path.startsWith(agentApi + '/')) return { status: 204, headers };
      const index = tokens.findIndex((token) => request.headers().authorization === `Bearer ${token}`);
      assert.notEqual(index, -1);
      const sessionId = sessionIds[index];
      const sessionPath = `${agentApi}/sessions/${sessionId}`;
      if (method === 'POST' && path === `${agentApi}/agents/${agentId}/sessions`) {
        sessionStarts.push(sessionId);
        if (index === 0 && initialStart) return { ...await initialStart.respond(), headers };
        return reply({ sessionId });
      }
      if (method === 'POST' && path === sessionPath + '/messages') {
        messages.push({ sessionId, sequence: request.postDataJSON().message.sequenceId });
        return reply({ messages: [{ message: replies[index] }] });
      }
      if (method === 'DELETE' && path === sessionPath) return { status: 204, headers };
    },
  };
  const s = await openHosted(t, name, '/service/?auth=browser&lang=en#/', exchange, { agent, revocation });
  const { page } = s;
  const launcher = page.locator('#agentBtn'), panel = page.locator('#agentPanel');
  const message = panel.getByRole('textbox', { name: 'Message' });
  async function signIn() {
    await page.locator('#bDomain').fill(org);
    await page.locator('#bClient').fill('fixture-client');
    await page.locator('[data-env=borg]').click();
    await launcher.waitFor();
  }
  async function send(text) {
    await message.fill(text);
    await message.press('Enter');
  }
  const teardownPaths = () => s.calls
    .filter(({ method, path }) => method === 'DELETE' || (method === 'POST' && path === revokePath))
    .map(({ path }) => path);
  await signedOut(page);
  await signIn();
  await launcher.click();
  return { ...s, launcher, panel, message, signIn, send, sessionIds, sessionStarts, messages, replies, revocation, teardownPaths };
}

test('Service hosted disconnect removes the Agentforce chat and signs back in with a fresh session', options, async (t) => {
  const s = await openHostedAgent(t, 'service-oauth-agent-disconnect');
  const { page, launcher, panel, message, signIn, send, sessionIds, sessionStarts, messages, replies, revocation, teardownPaths } = s;
  await send('First fixture question');
  await panel.getByText(replies[0], { exact: true }).waitFor();
  await message.fill('Unsaved fixture draft');
  await page.locator('#logout').click();
  await revocation.started;
  await signedOut(page);
  assert.equal(await panel.count(), 0);
  assert.equal(await launcher.count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
  assert.deepEqual(teardownPaths(), [`${agentApi}/sessions/${sessionIds[0]}`, revokePath]);
  revocation.release(json({}));

  await signIn();
  assert.equal(await page.locator('#orgName').innerText(), secondUser);
  assert.equal(await launcher.count(), 1);
  assert.equal(await panel.count(), 1);
  await launcher.click();
  assert.equal(await message.inputValue(), '');
  assert.equal(await panel.getByText(replies[0], { exact: true }).count(), 0);
  assert.equal(await panel.getByText('First fixture question', { exact: true }).count(), 0);
  await send('Second fixture question');
  await panel.getByText(replies[1], { exact: true }).waitFor();
  assert.deepEqual(sessionStarts, sessionIds);
  assert.deepEqual(messages, sessionIds.map((sessionId) => ({ sessionId, sequence: 1 })));
  s.assertHealthy();
});

test('Service hosted disconnect ends an Agentforce session still starting before revoking OAuth', options, async (t) => {
  const initialStart = holdResponse(t);
  const s = await openHostedAgent(t, 'service-oauth-agent-pending-start', { initialStart });
  const { page, launcher, panel, send, sessionIds, sessionStarts, messages, revocation, teardownPaths } = s;

  await send('Question waiting for a fixture session');
  await initialStart.started;
  await page.locator('#logout').click();
  await signedOut(page);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
  assert.equal(await launcher.count(), 0);
  assert.equal(await panel.count(), 0);
  assert.deepEqual(teardownPaths(), []);

  initialStart.release(json({ sessionId: sessionIds[0] }));
  await revocation.started;
  assert.deepEqual(teardownPaths(), [`${agentApi}/sessions/${sessionIds[0]}`, revokePath]);
  assert.deepEqual(sessionStarts, [sessionIds[0]]);
  assert.deepEqual(messages, []);
  assert.equal(await panel.count(), 0);
  revocation.release(json({}));
  s.assertHealthy();
});

test('Service hosted OAuth shows generic text after Salesforce returns an authorization error', options, async (t) => {
  const path = '/service/?auth=browser&lang=en#/';
  const exchange = holdResponse(t);
  const s = await openHosted(t, 'service-oauth-callback-denied', path, exchange, { callbackError: 'Fixture authorization was denied' });
  const { page } = s;
  await signedOut(page);
  await page.locator('#bDomain').fill(org);
  await page.locator('#bClient').fill('fixture-client');
  await page.locator('[data-env=borg]').click();
  await signedOut(page, signInFailed);
  assert.equal(page.url(), s.url + path);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.loginError')), null);
  assert.deepEqual(s.calls.map(({ path }) => path), [authorizePath]);
  s.assertHealthy();
});

test('Service browser DOM helper applies properties and accepts explicit URLs and function handlers', options, async (t) => {
  const s = await openAuthSession(t, pw, 'service-dom-urls', { path: '/service/?demo=1&lang=en', handle() {} });
  const values = await s.page.evaluate(async () => {
    const { h } = await import('/service/ui.js');
    const hrefs = ['https://example.invalid/item', '/service/', '../service/', '#/example', '?demo=1', '//example.invalid/item'];
    let clicks = 0;
    const button = h('button', { ONCLICK: () => clicks++, onfocus: 'fixture handler' });
    const input = h('input', {
      class: ['field', false, 'editable'],
      data: { item: 'fixture', active: false, omitted: null },
      style: { '--fixture-size': 0, '--fixture-omitted': null },
      value: 0,
      checked: 1,
      disabled: 0,
      required: true,
      title: null,
      hidden: false,
    });
    const label = h('label', h('strong', 'Quantity'), [' ', 0, null, false, '']);
    button.click();
    return {
      hrefs: hrefs.map((href) => h('a', { href }).getAttribute('href')),
      src: h('div', { SRC: '//example.invalid/item' }).getAttribute('src'),
      focusHandler: button.getAttribute('onfocus'),
      clicks,
      classes: input.className,
      data: { ...input.dataset },
      styles: ['--fixture-size', '--fixture-omitted'].map((name) => input.style.getPropertyValue(name)),
      value: input.value,
      checked: input.checked,
      disabled: input.disabled,
      selected: h('option', { selected: 1 }).selected,
      attributes: ['required', 'title', 'hidden', 'value', 'checked'].map((name) => input.getAttribute(name)),
      label: [label.firstElementChild.tagName, label.textContent],
    };
  });
  assert.deepEqual(values, {
    hrefs: ['https://example.invalid/item', '/service/', '../service/', '#/example', '?demo=1', null],
    src: null,
    focusHandler: null,
    clicks: 1,
    classes: 'field editable',
    data: { item: 'fixture', active: 'false' },
    styles: ['0', ''],
    value: '0',
    checked: true,
    disabled: false,
    selected: true,
    attributes: ['', null, null, null, null],
    label: ['STRONG', 'Quantity 0'],
  });
  s.assertHealthy();
});

for (const [name, prefix, outcome] of [
  ['at the host root', '/', 'success'],
  ['under a hosting subpath', '/preview/v1/', 'success'],
  ['after cancellation', '/preview/v1/', 'cancel'],
  ['after a state mismatch', '/', 'mismatch'],
]) {
  test(`Service-only hosted OAuth restores the deep link ${name}`, options, async (t) => {
    const exchange = holdResponse(t);
    const callbackPath = prefix + 'service/';
    const path = `${callbackPath}?auth=browser&lang=fr#/c/${CUSTOMER}`;
    const { page, url, calls, assertHealthy } = await openHosted(t, name, path, exchange, { prefix, outcome });
    await signedOut(page);
    await page.locator('#bDomain').fill(org);
    await page.locator('#bClient').fill('fixture-client');
    await page.locator('[data-env=borg]').click();
    if (outcome === 'success') {
      await exchange.started;
      const authorize = calls.find((call) => call.path === authorizePath).address.searchParams;
      const token = new URLSearchParams(calls.find((call) => call.path === tokenPath).request.postData());
      assert.equal(authorize.get('redirect_uri'), url + callbackPath);
      assert.equal(token.get('redirect_uri'), url + callbackPath);
      assert.equal(authorize.get('code_challenge_method'), 'S256');
      assert.equal(authorize.get('code_challenge'), createHash('sha256').update(token.get('code_verifier')).digest('base64url'));
      exchange.release(json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', instance_url: org, id: org + '/id/org/' + userId }));
      await page.locator('#idbar').getByRole('heading', { name: customerName, exact: true }).waitFor();
    } else {
      const error = outcome === 'cancel' ? signInFailed : 'Sign-in could not be verified (state mismatch). Try again.';
      await signedOut(page, error);
      assert.equal(calls.filter((call) => call.path === tokenPath).length, 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.auth')), null);
    }
    assert.equal(page.url(), url + path);
    assert.equal(await page.locator('html').getAttribute('lang'), 'fr');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('omc.pkce')), null);
    assertHealthy();
  });
}

test('Service-only hosting on localhost signs in from a clean Service URL and has no Operations link', options, async (t) => {
  const exchange = holdResponse(t);
  const path = '/service/';
  const { page, url, calls, assertHealthy } = await openHosted(t, 'standalone-service-clean-url', path, exchange, { prefix: '/' });
  await signedOut(page);
  assert.equal(page.url(), url + path);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await page.locator('#bDomain').waitFor();
  assert.equal(await page.locator('#customUrl').isVisible(), false);
  assert.equal(calls.some((call) => call.path.startsWith('/api/')), false, 'no local sign-in API request');
  await page.locator('#bDomain').fill(org);
  await page.locator('#bClient').fill('fixture-client');
  await page.locator('[data-env=borg]').click();
  await exchange.started;
  exchange.release(json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', instance_url: org, id: org + '/id/org/' + userId }));
  await page.locator('#fq').waitFor();
  assert.equal(page.url(), url + path);
  assert.equal(await page.locator('#console').count(), 0, 'Service-only UI has no Operations link');
  assertHealthy();
});
