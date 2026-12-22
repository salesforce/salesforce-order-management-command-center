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
// Shared OAuth/session transport. App profiles inject their read model and optional action adapter.
import { isBlocked, blockedRefusal, BLOCKED_MESSAGE, REQUEST_MS, tooSlow, isTooSlow, readInit, readBody, writeInit, slowWrite, writeAnswer } from './om-http.js';
import { isApexReadPath } from '../data/read-runtime.js';
import { CONFIG } from './om-config.js';
import { createAgent, agentMessage } from '../agent/om-agent.js';
import { createMeter } from './om-meter.js';

export function createBrowser({ createCore, loadActions, meterSource = () => 'console', serviceOnly = false }) {
const DOMAIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(my\.)?salesforce\.com$/i;
// Tokens live in sessionStorage: this tab only, gone when it closes.
const AUTH_KEY = 'omc.auth', PENDING_KEY = 'omc.pkce', ERROR_KEY = 'omc.loginError';

let refused = false; // the kept session was dropped because its org is blocked now
let auth = JSON.parse(sessionStorage.getItem(AUTH_KEY) || 'null'); // { accessToken, refreshToken, instanceUrl, domain, clientId, username, apiVersion, scope }
const save = (a) => { auth = a; if (a) refused = false; a ? sessionStorage.setItem(AUTH_KEY, JSON.stringify(a)) : sessionStorage.removeItem(AUTH_KEY); };
const fail = (message, code = 401) => Object.assign(new Error(message), { code });
const signInFailed = () => fail('Sign-in was not completed. Try again.');
const sessionExpired = () => fail('Your session expired. Sign in again.');
// The original request received a 401, so a failed refresh did not leave the outcome of a write unknown.
const tokenUnavailable = (status) => Object.assign(
  fail('Could not refresh your Salesforce session. Try again.', status === 429 ? 429 : 503), { httpStatus: status });

// Every call this page makes, for the Limits view. Tabs on one origin share it (om-meter.js), so the Limits tab sees the others' calls.
const meter = createMeter();
const note = (p, post, t0, source, status, body) => meter.record({ t: t0, path: p, method: post === undefined ? 'GET' : 'POST', ms: Date.now() - t0, status, source, rows: Array.isArray(body?.records) ? body.records.length : null });

// Keep the registered shared callback for combined deployments. A Service-only static export
// registers its own /service/ page with the External Client App.
const SUB = 'service/';
const pagePath = (p) => p.replace(/index\.html$/, '');
const consolePath = (p) => pagePath(p).replace(/service\/$/, '');
const home = () => consolePath(location.pathname);
const redirectUri = () => location.origin + (serviceOnly ? pagePath(location.pathname) : home());
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
// Trailing slashes off in one pass: /\/+$/ on typed text backtracks over a long run of slashes (Sonar S5852).
const noSlash = (s) => {
  let i = s.length;
  while (s[i - 1] === '/') i--;
  return s.slice(0, i);
};

// An empty domain or consumer key is the deployment's own (CONFIG in om-config.js); with neither there, the screen asks.
async function login(domain, clientId) {
  domain = noSlash(String(domain || '').trim() || CONFIG.domain);
  if (!DOMAIN_RE.test(domain)) throw fail('Enter your org\'s My Domain URL, e.g. https://yourdomain.my.salesforce.com', 400);
  if (isBlocked(CONFIG.blocked, domain)) throw blockedRefusal(BLOCKED_MESSAGE);
  clientId = CONFIG.clientId || String(clientId || '').trim();
  if (!clientId) throw fail('Enter the consumer key of your org\'s External Client App', 400);
  const verifier = random(48), state = random(16);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const callback = redirectUri();
  // Keep the query and hash while sign-in goes to Salesforce and back.
  const sub = !serviceOnly && pagePath(location.pathname).endsWith('/' + SUB);
  const back = (sub ? SUB : '') + location.search + location.hash;
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, domain, clientId, back, callback }));
  location.assign(`${domain}/services/oauth2/authorize?${new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: callback, scope: CONFIG.agentEnabled === true ? 'api refresh_token chatbot_api sfap_api' : 'api refresh_token',
    code_challenge: challenge, code_challenge_method: 'S256', state })}`);
}

async function token(domain, params) {
  let res;
  try {
    res = await fetch(`${domain}/services/oauth2/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params), signal: AbortSignal.timeout(REQUEST_MS) });
  } catch {
    throw tokenUnavailable();
  }
  const body = await res.json().catch(() => null);
  if (!res.ok && [400, 401].includes(res.status) && body?.error === 'invalid_grant') throw sessionExpired();
  if (!res.ok || !body?.access_token) throw tokenUnavailable(res.status);
  return body;
}

function loginDestination(pending) {
  const saved = typeof pending?.back === 'string' ? pending.back : '';
  const toSub = !serviceOnly && saved.startsWith(SUB);
  const suffix = toSub ? saved.slice(SUB.length) : saved;
  // Return paths consist only of the known app path and the original query/hash.
  const path = toSub ? home() + SUB : pagePath(location.pathname);
  const target = location.origin + path + (/^[?#]/.test(suffix) ? suffix : '');
  return { target, reload: toSub || serviceOnly };
}

function restoreLoginPage(target, error) {
  if (error) {
    sessionStorage.setItem(ERROR_KEY, error.message);
  }
  location.replace(target);
  // The callback page stays behind the sign-in gate until the navigation takes over.
  return new Promise(() => {});
}

async function finishCallback(q, pending, callback) {
  if (q.has('error')) {
    throw signInFailed();
  }
  if (!pending?.state || q.get('state') !== pending.state || (pending.callback && pending.callback !== callback)) {
    throw fail('Sign-in could not be verified (state mismatch). Try again.');
  }
  try {
    await finish(q, pending, callback);
  } catch (e) {
    // The OAuth provider's text is not sign-in UI copy. Keep only the app's own org refusal.
    throw e?.orgBlocked === true ? e : signInFailed();
  }
}

// Called on every load: finishes a sign-in if Salesforce just redirected back here with ?code=…
async function completeLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) {
    return false;
  }
  const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  sessionStorage.removeItem(PENDING_KEY);
  const { target, reload } = loginDestination(pending);
  if (!reload) {
    history.replaceState(null, '', target);
  }
  try {
    await finishCallback(q, pending, redirectUri());
  } catch (error) {
    if (reload) {
      return restoreLoginPage(target, error);
    }
    throw error;
  }
  return reload ? restoreLoginPage(target) : true;
}

// A sign-in error carried over to the restored Service page; read once.
function takeLoginError() {
  const m = sessionStorage.getItem(ERROR_KEY);
  sessionStorage.removeItem(ERROR_KEY);
  return m;
}

async function finish(q, pending, callback) {
  const t = await token(pending.domain, { grant_type: 'authorization_code', code: q.get('code'), client_id: pending.clientId, redirect_uri: callback, code_verifier: pending.verifier });
  const base = { accessToken: t.access_token, refreshToken: t.refresh_token || null, instanceUrl: t.instance_url, domain: pending.domain, clientId: pending.clientId, scope: t.scope || '' };
  const headers = { Authorization: `Bearer ${base.accessToken}` };
  // Newest API version the org speaks, then who signed in (the id URL ends in the user Id).
  const versions = await (await fetch(`${base.instanceUrl}/services/data/`, { headers })).json();
  const apiVersion = versions.map((v) => v.version).sort((a, b) => Number(a) - Number(b)).pop() || '62.0';
  const userId = String(t.id || '').split('/').pop();
  const who = await (await fetch(`${base.instanceUrl}/services/data/v${apiVersion}/query?q=${encodeURIComponent(`SELECT Username FROM User WHERE Id = '${userId.replace(/[^a-zA-Z0-9]/g, '')}'`)}`, { headers })).json();
  const username = who.records?.[0]?.Username || userId;
  if (isBlocked(CONFIG.blocked, username, base.instanceUrl)) { await revoke(base); throw blockedRefusal(`${username} is in an org this deployment refuses to run against.`); }
  save({ ...base, apiVersion, username });
  resetCores();
}

// Many panels query at once, so concurrent 401s share one refresh. Salesforce rotates the refresh token, so keep the new one.
let refreshing = null;
function refresh(staleToken) {
  const session = auth;
  if (!session) return Promise.reject(sessionExpired());
  if (session.accessToken !== staleToken) return Promise.resolve(); // another request already refreshed it
  if (!session.refreshToken) {
    clearSession();
    return Promise.reject(sessionExpired());
  }
  if (refreshing?.session === session) return refreshing.promise;
  const promise = renewSession(session).finally(() => {
    if (refreshing?.promise === promise) refreshing = null;
  });
  refreshing = { session, promise };
  return promise;
}

async function renewSession(session) {
  let next;
  try {
    next = await token(session.domain, { grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId });
  } catch (error) {
    if (auth === session && error.code === 401) clearSession();
    throw error;
  }
  if (auth !== session) {
    // Disconnect may race a successful exchange. Revoke the returned token and leave the local session cleared.
    void revoke({ ...session, accessToken: next.access_token, refreshToken: next.refresh_token });
    throw sessionExpired();
  }
  save({ ...session, accessToken: next.access_token, refreshToken: next.refresh_token || session.refreshToken,
    instanceUrl: next.instance_url || session.instanceUrl, scope: next.scope || session.scope });
}

async function fetchRead(url, opts) {
  for (let i = 1; ; i++) { // network blips surface as TypeError; retry those only, never a timeout
    if (!auth) throw sessionExpired();
    try { return await fetch(url, opts); }
    catch (error) {
      if (isTooSlow(error) || opts.signal.aborted) throw tooSlow();
      if (i >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * i));
    }
  }
}

async function request(p, post, source, retry = true) {
  if (!live()) throw notConnected();
  const used = auth.accessToken, opts = readInit(p, post, { Authorization: `Bearer ${used}` }); // a slow query can't hang the page
  const path = post === undefined && isApexReadPath(p) ? p : `/services/data/v${auth.apiVersion}${p}`;
  const t0 = Date.now();
  let res;
  try { res = await fetchRead(auth.instanceUrl + path, opts); }
  catch (error) { note(p, post, t0, source, 0); throw error; }
  if (res.status === 401 && retry) {
    note(p, post, t0, source, 401);
    await refresh(used);
    return request(p, post, source, false);
  }
  const body = await res.json().catch(() => ({}));
  note(p, post, t0, source, res.status, body);
  return readBody(res, body);
}

// Reads are queued and batched by each core. A core bound to the originating view
// keeps both queued and follow-on reads attributed there and avoids mixed-view batches.
const cores = new Map();
const metadataCache = {}; // Shared by the view cores for this signed-in session.
function coreFor() {
  const source = meterSource();
  if (!cores.has(source)) {
    cores.set(source, createCore({
      request: (p, post) => request(p, post, source),
      instanceUrl: () => auth?.instanceUrl,
      apiVersion: () => auth?.apiVersion,
      metadataCache,
    }));
  }
  return cores.get(source);
}
function resetCores() {
  for (const core of cores.values()) core.reset();
}

// A session kept from an earlier load is held to the block list as it is now: an org blocked since it signed in is dropped
// before anything reports it connected or sends a request with it.
function live() {
  if (auth && isBlocked(CONFIG.blocked, auth.username, auth.instanceUrl)) { void revoke(auth); clearSession(); refused = true; }
  return auth;
}
const notConnected = () => (refused ? blockedRefusal(BLOCKED_MESSAGE) : fail('Not connected'));

function status() {
  if (live()) return { connected: true, username: auth.username, instanceUrl: auth.instanceUrl };
  return refused ? { connected: false, error: BLOCKED_MESSAGE } : { connected: false };
}

// Agent calls: the one exception to read-only, limited to the three Agent API calls om-agent.js allows.
// The Agent API takes the browser token directly, but only if it was issued with chatbot_api; sessions from before
// that scope was requested get a "sign in again" error, and the other panels keep working.
const agentError = (message, kind, code) => Object.assign(new Error(message), { kind, code });
let agentClient = null; // { key, client }
async function agent() {
  if (CONFIG.agentEnabled !== true) throw agentError('Agentforce is disabled for this deployment', 'missing', 403);
  if (!String(auth.scope || '').split(/\s+/).includes('chatbot_api')) throw agentError('Sign in again to turn on Agentforce', 'scope', 403);
  const { agent: info } = await coreFor().route('/api/agent/info');
  if (!auth) throw sessionExpired();
  if (!info) throw agentError("Agentforce isn't set up in this org", 'missing', 404);
  const key = `${auth.instanceUrl} ${info.id}`;
  if (agentClient?.key !== key) {
    agentClient = { key, client: createAgent({
      token: () => { if (!auth) throw agentError('Your session expired. Sign in again.', 'auth', 401); return auth.accessToken; },
      instanceUrl: auth.instanceUrl, agentId: info.id,
      onUnauthorized: (used) => refresh(used).catch((error) => {
        throw Object.assign(error, { kind: error.code === 401 ? 'auth' : 'retry' });
      }),
    }) };
  }
  return agentClient.client;
}

async function agentRoute(method, url, body, opts = {}) {
  if (method === 'POST' && url === '/api/agent/session') return { sessionId: await (await agent()).start() };
  if (method === 'POST' && url === '/api/agent/message') {
    let b = {}; try { b = JSON.parse(body || '{}') || {}; } catch {}
    const { sessionId, text } = agentMessage(b);
    return (await agent()).send(sessionId, text);
  }
  const em = method === 'DELETE' && url.match(/^\/api\/agent\/session\/([^/?]+)$/);
  if (em) { await (await agent()).end(em[1], { keepalive: !!opts.keepalive }); return { ok: true }; }
  throw fail('Not found', 404);
}

// OM Service Console's writes. Off unless the service page turns them on, so the read-only console, which shares this module, can't
// reach them. om-actions.js loads only then, and checks every call against its allowlist.
let actions = null;
function enableActions() {
  if (!loadActions) throw fail('Not found', 404);
  const core = coreFor();
  actions ||= loadActions().then((m) => m.createActions({ send: (method, p, body, scope) => send(method, p, body, true, scope), version: () => auth?.apiVersion, payments: (id) => core.paymentFacts(id), policy: (id, o) => core.policyFacts(id, o), raiseLines: (id, lines) => core.raiseLines(id, lines), bundles: (id, of) => core.bundleFacts(id, of),
  fulfillmentOrderState: (id) => core.fulfillmentOrderState(id),
  reshipFacts: (ids) => core.reshipFacts(ids),
  products: (store, account, sku) => core.productFacts(store, account, sku), pictures: (id, store, account) => core.pictureFacts(id, store, account),
  paylinks: { facts: (store, account, cart) => core.paylinkFacts(store, account, cart), get: (id) => core.paylinkRead(id), active: (cart) => core.cartHasActivePayLink(cart) } }));
}
async function send(method, p, body, retry = true, scope = null) {
  if (!live()) throw notConnected();
  const used = auth.accessToken, headers = { Authorization: `Bearer ${used}`, Accept: 'application/json' };
  if (scope?.fulfillmentModifiedAt) headers['If-Unmodified-Since'] = new Date(scope.fulfillmentModifiedAt).toUTCString();
  const opts = writeInit(method, body, headers);
  let res; // a write is sent once: after a network error it may still have gone through
  try { res = await fetch(`${auth.instanceUrl}/services/data/v${auth.apiVersion}${p}`, opts); }
  catch (e) { throw isTooSlow(e) || opts.signal.aborted ? slowWrite() : e; }
  if (res.status === 401 && retry) {
    await refresh(used);
    return send(method, p, body, false, scope);
  }
  return writeAnswer(res);
}
async function actionRoute(body) {
  if (!actions) throw fail('Not found', 404);
  let b; try { b = JSON.parse(body || '{}') || {}; } catch { throw fail('Bad JSON', 400); }
  return (await actions).run(b);
}

// Same routes as server.mjs. Panels swallow their own errors, so a session that died mid-load is reported afterwards.
let endingAgentSessions = false;
async function route(url, opts = {}) {
  if (!live()) throw notConnected();
  const method = String(opts.method || 'GET').toUpperCase();
  const out = method === 'GET' ? await coreFor().route(url) : method === 'POST' && url === '/api/cs/action' ? await actionRoute(opts.body) : await agentRoute(method, url, opts.body, opts);
  // A closing panel may need the handle for a session whose start was already in flight so it can end it.
  if (!auth && !(endingAgentSessions && method === 'POST' && url === '/api/agent/session')) throw sessionExpired();
  return out;
}

async function revoke(session) {
  try {
    await fetch(`${session.domain}/services/oauth2/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: session.refreshToken || session.accessToken }), keepalive: true, signal: AbortSignal.timeout(REQUEST_MS) });
  } catch { /* Local disconnect is independent of the revocation request. */ }
}

function clearSession() {
  try { save(null); } catch { /* Browser storage can be unavailable. */ }
  agentClient = null;
  resetCores();
}

async function logout(disposeAgent) {
  const session = auth;
  clearSession();
  try {
    if (!session) await disposeAgent?.();
    else if (disposeAgent) {
      // Close Agentforce with the departing credentials while local sign-out takes effect immediately.
      const client = createAgent({ token: session.accessToken, instanceUrl: session.instanceUrl, timeoutMs: REQUEST_MS });
      endingAgentSessions = true;
      try { await disposeAgent((id, opts) => client.end(id, opts)); }
      finally { endingAgentSessions = false; }
    }
  } finally {
    if (session) await revoke(session);
  }
}

return { meter, consolePath, login, completeLogin, takeLoginError, status, enableActions, route, logout };
}
