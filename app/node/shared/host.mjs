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
// Salesforce Order Management Operations Console — local app. Zero dependencies; auth comes from the sf CLI.
// Uses its own org alias (default "om-console") and never sets or reads the global default org,
// so it cannot collide with any other org you have authorized.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes } from 'node:crypto';
import { sourcePath, deploymentName, canonicalDocument, PUBLIC_SOURCES, APP_URL, legacyModule } from '../../public/source-layout.js';
import { connectionChanged, createConn } from './sf-conn.mjs';
import { createLocalSession } from './local-session.mjs';
import { SERVICE_DOCUMENT_HEADERS } from './service-security.mjs';
import { createAgent, agentMessage } from '../../public/shared/agent/om-agent.js';
import { errorBody } from '../../public/shared/transport/om-http.js';
import { createMeter } from '../../public/shared/transport/om-meter.js';

const FONT_TYPE = 'font/woff2';
const LOGIN_URLS = { production: 'https://login.salesforce.com', sandbox: 'https://test.salesforce.com' };
export function loginArguments(env, customUrl, alias) {
  let url = Object.hasOwn(LOGIN_URLS, env) ? LOGIN_URLS[env] : null;
  if (env === 'custom') {
    if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.my\.salesforce\.com\/?$/i.test(customUrl || '')) throw Object.assign(new Error('Custom URL must be an https://….my.salesforce.com domain'), { code: 400 });
    url = customUrl.replace(/\/$/, '');
  }
  if (!url) throw Object.assign(new Error('Unknown login environment'), { code: 400 });
  return ['org', 'login', 'web', '--alias', alias, '--instance-url', url];
}

// Resolve declared assets before any request arrives. A request can select an entry, never construct a file path.
const PUBLIC_FILES = new Map();
for (const [legacy, source] of Object.entries(PUBLIC_SOURCES)) {
  const entry = { source, file: fileURLToPath(new URL('public/' + source, APP_URL)) };
  PUBLIC_FILES.set(legacy, entry);
  PUBLIC_FILES.set(source, entry);
}
export async function readPublic(name, encoding) {
  const entry = PUBLIC_FILES.get(name);
  if (!entry) throw Object.assign(new Error('Not found'), { code: 404 });
  const body = await readFile(entry.file, encoding);
  if (!entry.source.endsWith('.html')) return body;
  const text = canonicalDocument(String(body), deploymentName(entry.source), name);
  return encoding ? text : Buffer.from(text);
}

// Local order and record approvals are kept only in this server process. Store a keyed digest, not the request
// (which can contain card data), and consume a matching key before dispatching a write.
const APPROVAL_LIFETIME_MS = 5 * 60_000;
const MAX_PENDING_APPROVALS = 128;
function previewApprovals(actions) {
  const operations = new Set(actions?.operations);
  const previews = new Map();
  const secret = randomBytes(32);
  const sorted = (value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value;
  function fingerprint(operation, inputs, conn) {
    if (!conn?.username || !conn?.instanceUrl) throw Object.assign(new Error('Sign in again before approving this action.'), { code: 401 });
    const canonical = JSON.stringify([operation, conn.username, conn.instanceUrl, inputs], (_key, value) => sorted(value));
    return createHmac('sha256', secret).update(canonical).digest('hex');
  }

  async function run(body, conn) {
    const match = typeof body?.op === 'string' && /^([a-z]+)\.(preview|submit)$/.exec(body.op);
    if (!match) return actions.run(body);
    const [, family, phase] = match;
    // Customer creation has its own duplicate check and explicit Create anyway review.
    if (family === 'customer' || !operations.has(`${family}.preview`) || !operations.has(`${family}.submit`)) return actions.run(body);
    const { op, confirm, approvalToken, ...inputs } = body;
    const digest = fingerprint(family, inputs, conn);
    if (phase === 'submit') {
      const saved = previews.get(approvalToken);
      if (confirm !== true || saved?.digest !== digest || saved.expires <= Date.now()) {
        throw Object.assign(new Error('Preview and confirm this action again before submitting.'), { code: 409 });
      }
      previews.delete(approvalToken);
      return actions.run({ ...inputs, op, confirm });
    }
    const preview = await actions.run({ ...inputs, op });
    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    for (const [key, saved] of previews) if (saved.expires <= now) previews.delete(key);
    if (previews.size >= MAX_PENDING_APPROVALS) previews.delete(previews.keys().next().value);
    previews.set(token, { digest, expires: now + APPROVAL_LIFETIME_MS });
    return { ...preview, approvalToken: token };
  }
  return { run, clear: () => previews.clear() };
}

function announceLocalSession(url, alias) {
  console.log(`Salesforce Order Management Operations Console (org alias: ${alias})\nOpen this local session URL: ${url}`);
}

export function startHost({ createCore, createActions, profile = 'combined', port = Number(process.env.PORT || 5178),
  connectionFactory = createConn, announce = announceLocalSession }) {
const PORT = port;
const ALIAS = process.env.OM_ORG_ALIAS || 'om-console';
const session = createLocalSession();
// ---------- sf CLI auth ----------
let loginProc = null;
let loggingOut = false;
let connectionKey = randomBytes(32);
const connectionBusy = () => Boolean(loginProc) || loggingOut;
const connectionProof = (c) => c?.username && c?.instanceUrl
  ? createHmac('sha256', connectionKey).update(JSON.stringify([c.username, c.instanceUrl])).digest('base64url') : undefined;
const sfc = connectionFactory({ alias: ALIAS, onConnect: () => core.reset() });
const { sf, getConn, requireConn, api, send: sendRest, fetchRetry } = sfc;

// Every REST call the console makes is counted here for the Limits view (/api/meter), tagged with the page that asked for it.
// The meter lives in this process, so it can't broadcast to tabs or persist: the page polls /api/meter instead.
const meter = createMeter({ storage: null, bc: null });
const callers = new AsyncLocalStorage();
const SOURCES = [[/^\/api\/dashboard/, 'dashboard'], [/^\/api\/console/, 'console'], [/^\/api\/(?:service|cs)\//, 'service']];
/**
 * A read through the connection, counted for the Limits view.
 * @param {string} p The request path.
 * @param {*} [post] A read-only POST body.
 * @returns {Promise<*>} What `api` answers.
 */
async function meteredApi(p, post) {
  const t0 = Date.now(), source = callers.getStore();
  const note = (status, body) => meter.record({ t: t0, path: p, method: post === undefined ? 'GET' : 'POST', ms: Date.now() - t0, status, source, rows: Array.isArray(body?.records) ? body.records.length : null });
  try { const body = await api(p, post); note(200, body); return body; }
  catch (e) { note(e.httpStatus || 0); throw e; }
}

// Every read query lives in om-core.js and om-reads.js so the browser-only build runs exactly the same ones.
const core = createCore({ request: meteredApi, instanceUrl: () => sfc.current()?.instanceUrl, apiVersion: () => sfc.current()?.apiVersion });

// The customer service app's writes (app/public/service): only the operations om-actions.js allows, each checked there.
const actions = createActions?.({ send: (method, path, body, scope) => sendRest(method, path, body, true, scope), version: () => sfc.current()?.apiVersion, policy: (id, o) => core.policyFacts(id, o), raiseLines: (id, lines) => core.raiseLines(id, lines), bundles: (id, of) => core.bundleFacts(id, of),
  fulfillmentOrderState: (id) => core.fulfillmentOrderState(id),
  reshipFacts: (ids) => core.reshipFacts(ids),
  payments: (id) => core.paymentFacts(id), products: (store, account, sku) => core.productFacts(store, account, sku), pictures: (id, store, account) => core.pictureFacts(id, store, account),
  paylinks: { facts: (store, account, cart) => core.paylinkFacts(store, account, cart), get: (id) => core.paylinkRead(id), active: (cart) => core.cartHasActivePayLink(cart) } });
const approvals = actions && previewApprovals(actions);

// ---------- Agentforce ----------
// The Agent API takes an agent token, not the sf session; the bootstrap endpoint swaps one for the other
// (as @salesforce/agents does). The token is cached until it expires and never sent to the page.
let agentTok = null; // { token, exp, from }
/**
 * The Agent API token, swapped from the sf session and cached until it expires.
 * @returns {Promise<string>} Never sent to the page; throws a 401, 503 or 404 error with a `kind`.
 */
async function agentToken() {
  const c = await requireConn();
  if (agentTok && agentTok.from === c.accessToken && Date.now() < agentTok.exp) return agentTok.token;
  const r = await fetchRetry(`${c.instanceUrl}/agentforce/bootstrap/nameduser`, { headers: { Cookie: `sid=${c.accessToken}`, Accept: 'application/json' } });
  const b = await r.json().catch(() => ({}));
  const token = b.access_token || b.accessToken || b.token;
  if (r.status === 401) throw Object.assign(new Error('Your session has expired'), { code: 401, kind: 'auth' });
  if (!r.ok || typeof token !== 'string') throw Object.assign(new Error(`Agentforce isn't available right now (token HTTP ${r.status})`), { code: 503, kind: 'unavailable' });
  let exp = Date.now() + 10 * 60 * 1000;
  try { const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); if (claims.exp) exp = claims.exp * 1000 - 60 * 1000; } catch {}
  agentTok = { token, exp, from: c.accessToken };
  return token;
}

// One client per org and agent, so message sequence numbers carry across requests.
let agentClient = null; // { key, client }
/**
 * The Agentforce client for this org and agent.
 * @returns {Promise<{start: Function, send: Function, end: Function}>} One client per org and agent, so sequence numbers carry across requests.
 */
async function agent() {
  const c = await requireConn();
  const { agent: info } = await core.route('/api/agent/info');
  if (!info) throw Object.assign(new Error("Agentforce isn't set up in this org"), { code: 404, kind: 'missing' });
  const key = `${c.instanceUrl} ${info.id}`;
  if (agentClient?.key !== key) {
    agentClient = { key, client: createAgent({
      token: agentToken, instanceUrl: c.instanceUrl, agentId: info.id,
      onUnauthorized: async (used) => { if (used === agentTok?.token) { agentTok = null; await getConn(true); } },
    }) };
  }
  return agentClient.client;
}

/**
 * Read a request's JSON body.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [max] Largest body in bytes.
 * @returns {Promise<object>} `{}` for no body; rejects with 413 when too large and 400 for bad JSON.
 */
function readJson(req, max = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > max) { reject(Object.assign(new Error('Request too large'), { code: 413 })); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { code: 400 })); } });
    req.on('error', reject);
  });
}

// ---------- HTTP ----------
/**
 * Answer a request.
 * @param {import('node:http').ServerResponse} res
 * @param {number} code HTTP status.
 * @param {*} body An object (sent as JSON) or text.
 * @param {string} [type] Content type; never cached.
 */
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
  return true;
}

/**
 * Handler of `GET /api/status`.
 * @returns {Promise<{alias: string, connected: boolean, username?: string, instanceUrl?: string, connection?: string, loginInProgress: boolean, error: string|null}>}
 */
async function status() {
  const key = connectionKey;
  let c = null, error = null;
  try { if (!connectionBusy()) c = await getConn(true); } catch (e) { error = e.message; }
  if (key !== connectionKey || connectionBusy()) c = null;
  return { alias: ALIAS, connected: !!c, username: c?.username, instanceUrl: c?.instanceUrl, connection: connectionProof(c), loginInProgress: !!loginProc, error };
}

/**
 * Handler of `POST /api/login`: start `sf org login web`.
 * @param {string} env 'production', 'sandbox' or 'custom'.
 * @param {string|null} customUrl The My Domain address when `env` is 'custom'.
 * @returns {void} Does nothing while a login is running; throws a 400 error for an unknown environment.
 */
function startLogin(env, customUrl) {
  if (loginProc) return;
  if (loggingOut) throw connectionChanged();
  const args = loginArguments(env, customUrl, ALIAS);
  approvals?.clear();
  connectionKey = randomBytes(32);
  // Deliberately no --set-default / --set-default-dev-hub: other projects' default orgs stay untouched.
  loginProc = spawn('sf', args, { stdio: 'ignore', shell: false });
  loginProc.on('exit', () => { loginProc = null; sfc.clear(); });
}

function serveProfile(res, u, asset) {
  if (profile === 'service-center' && (u.pathname === '/' || u.pathname === '/index.html')) {
    res.writeHead(302, { Location: '/service/' + u.search }); return res.end();
  }
  const canonical = sourcePath(asset);
  if (profile === 'operations-console' && (canonical.startsWith('service-center/') || canonical.startsWith('composition/') || u.pathname.startsWith('/service'))) return send(res, 404, { error: 'Not found' });
  if (profile === 'service-center' && canonical.startsWith('operations-console/')) {
    return send(res, 404, { error: 'Not found' });
  }
}
async function serveCanonical(res, u, asset) {
  if (Object.values(PUBLIC_SOURCES).includes(asset)) {
    if (asset.endsWith('.html')) { res.writeHead(307, { Location: '/' + deploymentName(asset) + u.search }); return res.end(); }
    const type = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', txt: 'text/plain; charset=utf-8', woff2: FONT_TYPE }[asset.split('.').at(-1)];
    if (type) {
      const body = await readPublic(asset);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': ['geo.js', 'world.js', 'cities.js'].includes(asset.split('/').at(-1)) ? 'max-age=86400' : 'no-store' });
      return res.end(body);
    }
  }
}
async function serveServiceAssets(res, u) {
  // Service Console, the customer service app, is its own page under /service/ and shares the modules above it.
  if (u.pathname === '/service') { res.writeHead(301, { Location: '/service/' + u.search }); return res.end(); }
  if (u.pathname === '/service/' || u.pathname === '/service/index.html') {
    for (const [name, value] of Object.entries(SERVICE_DOCUMENT_HEADERS)) res.setHeader(name, value);
    return send(res, 200, await readPublic('service/index.html', 'utf8'), 'text/html; charset=utf-8');
  }
  // The design study (service/designs/) is a set of static prototypes with sample data only.
  if (u.pathname === '/service/designs') { res.writeHead(301, { Location: '/service/designs/' }); return res.end(); }
  const sv = u.pathname.match(/^\/service\/((?:designs\/)?(?:[\w-]+\.(js|css|html|woff2|txt))?)$/);
  if (sv && sv[1] && (sv[1].startsWith('designs/') || sv[2] !== 'html')) {
    const name = sv[1].endsWith('/') ? `${sv[1]}index.html` : sv[1];
    const type = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', html: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', woff2: FONT_TYPE }[sv[2] || 'html'];
    try { const body = await readPublic('service/' + name); res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); return res.end(body); }
    catch { return send(res, 404, { error: 'Not found' }); }
  }
}
async function serveOtherAssets(res, u, asset) {
  // Only browser scripts: legacy flat URLs and scoped source trees. Node, tests and tooling are never served.
  const js = Object.hasOwn(PUBLIC_SOURCES, asset) && u.pathname.match(/^\/((?:(?:operations-console|service-center|shared)\/(?:[\w-]+\/)*)?[\w-]+\.js)$/);
  if (js) {
    let body;
    try { body = await readPublic(js[1]); } catch { return send(res, 404, { error: 'Not found' }); }
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': ['geo.js', 'world.js', 'cities.js'].includes(js[1]) ? 'max-age=86400' : 'no-store' });
    return res.end(body);
  }
  // The design tokens both apps link, and the page that shows them (design/).
  if (u.pathname === '/tokens.css') {
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(await readPublic('tokens.css'));
  }
  if (u.pathname === '/design') { res.writeHead(301, { Location: '/design/' }); return res.end(); }
  if (u.pathname === '/design/' || u.pathname === '/design/index.html') {
    return send(res, 200, await readPublic('design/index.html', 'utf8'), 'text/html; charset=utf-8');
  }
}
async function servePublic(req, res, u) {
  const asset = u.pathname.slice(1);
  const entry = u.pathname === '/' || u.pathname === '/index.html';
  if (req.method === 'GET' && entry) res.setHeader('Referrer-Policy', 'no-referrer');
  if (serveProfile(res, u, asset)) return true;
  if (req.method !== 'GET') return false;
  const facade = Object.hasOwn(PUBLIC_SOURCES, asset) && asset.endsWith('.js') && legacyModule(asset);
  if (facade) return send(res, 200, facade, 'text/javascript; charset=utf-8');
  if (await serveCanonical(res, u, asset)) return true;
  if (entry) return send(res, 200, await readPublic('index.html', 'utf8'), 'text/html; charset=utf-8');
  if (await serveServiceAssets(res, u)) return true;
  return serveOtherAssets(res, u, asset);
}
async function serveAuth(req, res, u) {
  if (req.method === 'GET' && u.pathname === '/api/status') return send(res, 200, await status());
  if (req.method === 'POST' && u.pathname === '/api/login') {
    startLogin(u.searchParams.get('env') || 'production', u.searchParams.get('url'));
    return send(res, 202, { started: true });
  }
  if (req.method === 'POST' && u.pathname === '/api/logout') {
    if (connectionBusy()) throw connectionChanged();
    loggingOut = true;
    connectionKey = randomBytes(32);
    try { await sf(['org', 'logout', '--target-org', ALIAS, '--no-prompt']); }
    finally { approvals?.clear(); sfc.clear(); loggingOut = false; }
    return send(res, 200, { ok: true });
  }
}
async function serveAgent(req, res, u) {
  // Agent calls: the one exception to read-only, limited to the three Agent API calls om-agent.js allows.
  if (req.method === 'POST' && u.pathname === '/api/agent/session') return send(res, 200, { sessionId: await (await agent()).start() });
  if (req.method === 'POST' && u.pathname === '/api/agent/message') {
    const { sessionId, text } = agentMessage(await readJson(req));
    return send(res, 200, await (await agent()).send(sessionId, text));
  }
  const em = req.method === 'DELETE' && u.pathname.match(/^\/api\/agent\/session\/([^/]+)$/);
  if (em) { await (await agent()).end(em[1]); return send(res, 200, { ok: true }); }
}
function actionConnectionProof(req, conn) {
  const proof = req.headers['x-om-connection'];
  if (proof == null && req.headers['x-om-source'] !== 'service') return null;
  if (!proof || connectionBusy() || proof !== connectionProof(conn)) throw connectionChanged();
  return proof;
}
function reportLocalReadFailure(body, error) {
  const operation = body?.op;
  if (typeof operation !== 'string' || !/^(reship|fostatus)\.(preview|submit)$/.test(operation) || error?.code !== 503 || !error.cause) return;
  const causeStatus = [error.cause.httpStatus, error.cause.status, error.cause.code].find(Number.isInteger) ?? null;
  console.warn(JSON.stringify({ event: 'service.action-state-read-failed', operation, causeStatus }));
}
async function runLocalAction(body, conn, proof) {
  const key = connectionKey;
  const active = () => key === connectionKey && !connectionBusy();
  const run = () => approvals.run(body, conn);
  try { return await (sfc.withConnection ? sfc.withConnection(conn, run, active) : run()); }
  catch (e) {
    if (proof && e?.unsure !== true && (!active() || proof !== connectionProof(sfc.current ? sfc.current() : conn))) throw connectionChanged();
    reportLocalReadFailure(body, e);
    throw e;
  }
}
async function serveAction(req, res, u) {
  // Customer service actions: the app's only writes. The body is never logged (it can carry card details for the gateway).
  if (req.method === 'POST' && u.pathname === '/api/cs/action') {
    if (!actions) return send(res, 404, { error: 'Not found' });
    const body = await readJson(req, 512 * 1024); // a 2,000-line cancel is about 100 KB
    const conn = await requireConn();
    return send(res, 200, await runLocalAction(body, conn, actionConnectionProof(req, conn)));
  }
}
async function serveReads(req, res, u) {
  // The server's own call log for the Limits view: reads memory only, makes no call to the org.
  if (req.method === 'GET' && u.pathname === '/api/meter') {
    const since = Number(u.searchParams.get('since'));
    return send(res, 200, { now: Date.now(), entries: meter.entries(Number.isFinite(since) ? since : 0) });
  }
  if (req.method === 'GET' && u.pathname.startsWith('/api/')) {
    await requireConn();
    const source = req.headers['x-om-source'] === 'service' ? 'service' : SOURCES.find(([re]) => re.test(u.pathname))?.[1];
    return send(res, 200, await callers.run(source, () => core.route(u.pathname + u.search)));
  }
}

function requestUrl(req) {
  const { host } = req.headers;
  if (!host || !req.url?.startsWith('/') || req.url.startsWith('//')) return null;
  if (/[/\\\s?#@]/.test(host)) return null;
  try {
    const origin = new URL(`http://${host}`);
    const url = new URL(req.url, origin);
    return url.origin === origin.origin ? url : null;
  }
  catch { return null; }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = requestUrl(req);
    if (!u) return send(res, 400, { error: 'Invalid request URL' });
    if (session.open(req, res, u)) return;
    const denial = session.apiDenial(req, u);
    if (denial) return send(res, denial[0], { error: denial[1] });
    if (await servePublic(req, res, u)) return;
    if (await serveAuth(req, res, u)) return;
    if (await serveAgent(req, res, u)) return;
    if (await serveAction(req, res, u)) return;
    if (await serveReads(req, res, u)) return;
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    // A save the org's duplicate rules refused also names the records it matched (a new customer in Service Console); a payment
    // says whether the card was declined, the hold released, or its outcome unknown (errorBody in om-http.js).
    send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, errorBody(e));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  announce(session.launchUrl(server.address().port), ALIAS);
});
return server;
}
