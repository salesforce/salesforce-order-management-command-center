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
// OM Service Console: a customer service app for Order Management. One page: find a customer, see who they are and what they've
// talked to us about, then work their orders (Edit, Cancel, Adjust) or place a new one on their behalf, with every change
// previewed on screen first. It runs the same three ways as the Salesforce Order Management Operations Console, and picks the mode from where it's served:
//   ?demo=1 → sample data in the page (demo.js), nothing leaves the browser
//   localhost → app/server.mjs (sf CLI sign-in), unless ?auth=browser or a browser sign-in is under way
//   any other host → OAuth PKCE in this tab (om-browser.js), signing in through the console's registered callback
//   *.my.salesforce.app → inside Salesforce (om-platform.js): reads through SomConsoleRead, actions through SomServiceActions
// Reads are om-core.js routes; the only writes are POST /api/cs/action, run by om-actions.js (or the Apex class in-org).
import { S, hooks, $, $$, h, mount, problem, dropRelated } from './ui.js';
import { clearCustomerSession, loadCustomer, renderIdBar } from './customer.js';
import { loadOrder, openPanel, closePanel, renderWork, ACTIONS } from './order.js';
import { openNew, closeNew, renderNew } from './oobo.js';
import { renderCustomer } from './tracker.js';
import { openPayNow } from './paynow-demo.js';
import { loadRecord, renderRecord } from './record.js';
import { dropHistory } from './history.js';
import { RECORD_ACTION_KEYS, openRecordAction } from './record-actions.js';
import { renderFind, openFind, prefill, setSamples, clearFindSession } from './find.js';
import { mountServiceAgent } from './agent.js';
import { CONFIG } from '../shared/transport/om-config.js';
import { DEMO, PLATFORM, BROWSER, SERVICE_ONLY } from '../shared/transport/om-mode.js';
import { errorFrom } from '../shared/transport/om-http.js';
import { ID, hashOf, route } from './routes.js';
import { setLanguage, translateDom, t } from './i18n.js';

const P = new URLSearchParams(location.search);
const LANG = P.get('lang');
const embedded = P.get('embed') === '1';
// ?embed=1: framed on an Order Summary record page (the Order Console component, org/service-app), whose page has its own
// header. The top bar goes: its search, the console's link, Disconnect and the platform's session banner docked in it.
if (embedded) document.documentElement.classList.add('embed');

// ---------- data access ----------
// The shared modules sit one folder up; the in-org build puts them next to this file and rewrites these paths.
let demo = null, omb = null, plat = null;
const live = !DEMO && !PLATFORM;
let liveActions = false;
const demoOrg = async () => (demo ||= (await import('./demo.js')).createDemo());
const browserAuth = async () => (omb ||= await import('./transport/browser.js').then((m) => { m.enableActions(); return m; }));
const platform = async () => (plat ||= await import('./transport/platform.js').then((m) => { const p = m.platform(); p.enableActions(); return p; }));
hooks.j = async (url, opts = {}) => {
  if (live && url === '/api/cs/action' && !liveActions) {
    throw Object.assign(new Error(t('app.liveUnavailable')), { code: 403 });
  }
  try {
    if (DEMO) return await (await demoOrg()).route(url, opts);
    if (PLATFORM) return await (await platform()).route(url, opts);
    if (BROWSER) return await (await browserAuth()).route(url, opts);
  } catch (e) { throw Object.assign(e, { status: e.status ?? e.code }); }
  const headers = new Headers(opts.headers);
  headers.set('X-OM-Source', 'service');
  headers.set('X-OM-Local-Session', localStorage.getItem('omc.localSession') || '');
  if (opts.method && opts.method !== 'GET') headers.set('Content-Type', 'application/json');
  if (url === '/api/cs/action' && S.user?.connection) headers.set('X-OM-Connection', S.user.connection);
  const r = await fetch(url, { ...opts, headers }), b = await r.json().catch(() => ({}));
  if (b.kind === 'local-connection-changed') {
    liveActions = false;
    location.reload();
  }
  if (!r.ok) throw errorFrom({ error: r.statusText, ...b }, r.status);
  return b;
};
hooks.gate = (s) => {
  showGate(s);
  const disposeAgent = detachAgent();
  if (disposeAgent) finishDisconnect(disposeAgent);
};
hooks.inOrg = PLATFORM;
// Inside Salesforce: has this agent allowed OM Service Console's API access (the named credential checkout goes through)?
hooks.checkApiAccess = async (quiet = false) => {
  if (!PLATFORM) return;
  const was = hooks.apiAccess;
  if (!quiet) { hooks.apiAccessNote = t('app.checking'); render(); }
  try { hooks.apiAccess = !!(await hooks.j('/api/cs/api-access')).authorized; hooks.apiAccessNote = hooks.apiAccess || quiet ? null : t('app.notAllowed'); }
  catch { hooks.apiAccess = false; hooks.apiAccessNote = quiet ? null : t('app.cantCheck'); }
  if (hooks.apiAccess !== was) onRoute(); else render(); // a screen that handed off opens here once access is allowed
};
hooks.render = () => render();
hooks.go = (hash) => { if (location.hash === hash) onRoute(); else location.hash = hash; };

// ---------- routing ----------
// The screen the address names (routes.js lists the addresses).
const parse = () => route(location.hash, { actions: ACTIONS, recordActions: RECORD_ACTION_KEYS });
let screen = '', paynowOpen = null;
function onRoute() {
  if ($('#app').classList.contains('hide')) return;
  const r = parse();
  if (r.paynow) { closePanel(); closeNew(); S.order = null; S.rec = null; S.cust = null; S.tab = null; paynowOpen = r.paynow; return render(); }
  paynowOpen = null;
  if (!r.acc) { closePanel(); closeNew(); S.order = null; S.rec = null; S.cust = null; S.tab = null; openFind(r.find); render(); return focusFind(); }
  if (S.cust?.id !== r.acc) { closePanel(); closeNew(); S.order = null; loadCustomer(r.acc); }
  if (r.view === 'new') { closePanel(); S.order = null; openNew(r.acc); }
  else if (S.oobo) closeNew();
  if (!r.rec) S.rec = null; else { if (S.rec?.obj !== r.rec.obj || S.rec.id !== r.rec.id) loadRecord(r.rec.obj, r.rec.id); openRecordAction(r.rec.action); }
  if (r.order) { if (S.order?.id !== r.order) { closePanel(); loadOrder(r.order); } S.order.view = r.orderView; openPanel(r.action, r.target); }
  else if (r.view !== 'new') { closePanel(); S.order = null; S.tab = r.tab; }
  render();
  // A new screen starts at the top; opening an action on the same order keeps the agent's place.
  const now = `${r.acc}/${r.order || ''}/${r.order ? r.orderView : r.rec ? `${r.rec.obj}.${r.rec.id}` : r.tab || r.view || ''}`;
  if (now !== screen && !r.action && !r.rec?.action) window.scrollTo({ top: 0 });
  // The link or button that led here was redrawn away or hidden, which drops focus to the page; start the keyboard on the new screen.
  const a = document.activeElement;
  if (now !== screen && (!a || a === document.body || !a.isConnected || a.closest('.hide'))) $('#work').focus({ preventScroll: true });
  screen = now;
}
window.addEventListener('hashchange', onRoute);

// ---------- rendering ----------
function render() {
  const open = !!S.cust;
  $('#home').classList.toggle('hide', open);
  $('#shell').classList.toggle('hide', !open);
  $('.top .search').classList.toggle('hide', !open); // the start screen is the search
  if (!open && paynowOpen) { screen = ''; $('#home').classList.remove('hide'); openPayNow($('#home'), paynowOpen); document.title = 'OM Service Console'; return; }
  if (!open) { screen = ''; renderFind($('#home')); document.title = 'OM Service Console'; hooks.agentChanged?.(); return; }
  renderIdBar();
  const w = $('#work');
  if (S.oobo) renderNew(w); else if (S.rec) renderRecord(w); else if (S.order || S.tab) renderWork(w); else renderCustomer(w);
  const name = S.cust.svc?.account?.Name || S.cust.acct?.account?.Name, rec = S.rec?.data && S.rec.data.obj !== 'Account' ? `${S.rec.data.label} ${S.rec.data.title || ''}`.trim() : null;
  document.title = [rec, name, 'OM Service Console'].filter(Boolean).join(' · ');
  hooks.agentChanged?.(); // Agentforce's context row follows the screen
}
const focusFind = () => { const f = $('#fq'); if (f && document.activeElement !== f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } };

// ---------- the header's search box ----------
// On a customer's screens it's the way back to Find a customer: what's typed carries over to the big field.
const q = $('#q');
q.addEventListener('input', () => { const t = q.value; q.value = ''; prefill(t); hooks.go(hashOf.find()); });
// Skip to content: past the header to the screen (a plain #hash would change the route).
$('#skip').addEventListener('click', (e) => {
  e.preventDefault();
  const to = $('#app').classList.contains('hide') ? $('#gate') : S.cust ? $('#work') : $('#fq') || $('#home');
  if (to.tagName !== 'INPUT') to.tabIndex = -1;
  to.focus();
});
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); (S.cust ? q : $('#fq'))?.focus(); }
  if (e.key === 'Escape' && !typing && S.panel && S.order && S.cust) hooks.go(hashOf.order(S.cust.id, S.order.id));
});

// ---------- sign-in ----------
function showGate(s = {}) {
  liveActions = false;
  $('#bClient').hidden = !!CONFIG.clientId;
  $('#app').classList.add('hide'); $('#gate').classList.remove('hide');
  $('#gateErr').classList.toggle('hide', !s.error); $('#gateErr').textContent = s.error || '';
  $('#gateWait').classList.toggle('hide', !s.loginInProgress);
}
function renderConnectionMode() {
  const mode = $('#mode');
  mode.classList.toggle('demo', DEMO);
  mode.classList.toggle('live', live);
  const enable = $('#liveActions');
  enable.classList.toggle('hide', !live || liveActions);
  if (!live) {
    mode.textContent = t(DEMO ? 'app.mode.demo' : 'app.mode.platform');
    enable.disabled = true;
    return;
  }
  let org;
  try { org = new URL(S.user?.instanceUrl).hostname; }
  catch { org = null; }
  mode.textContent = t(org ? 'app.liveOrg' : 'app.liveUnknown', { org });
  mode.title = t(BROWSER ? 'app.mode.hosted' : 'app.mode.local');
  enable.disabled = !org;
  if (embedded) {
    const banner = $('#liveEmbed');
    mount(banner, mode, enable);
    banner.classList.remove('hide');
  }
}
function showApp() {
  $('#gate').classList.add('hide'); $('#app').classList.remove('hide');
  $('#orgName').textContent = S.user?.username || '';
  renderConnectionMode();
  $('#logout').textContent = DEMO ? t('app.connect') : t('app.disconnect');
  $('#logout').classList.toggle('hide', PLATFORM); // Salesforce owns the session there
  // The read-only console is only included in the combined static export.
  if (SERVICE_ONLY) $('#console')?.remove();
  else {
    const keep = new URLSearchParams([...P].filter(([k]) => k === 'demo' || k === 'auth'));
    $('#console').setAttribute('href', PLATFORM ? '/app/c__SOM_Console' : `../${keep.size ? `?${keep}` : ''}`);
  }
}
$('#liveActions').addEventListener('click', () => {
  if (!live || $('#liveActions').disabled) return;
  liveActions = true;
  $('#liveActions').classList.add('hide');
  $('#mode').focus();
});
// The language: ?lang= when it's given, else the signed-in user's Salesforce language and locale, else the browser's (demo mode,
// and the sign-in screen before anyone has signed in). The page's static text follows it (translateDom).
async function useLanguage(me = null) {
  await setLanguage(LANG ? { language: LANG } : me?.language ? me : { language: navigator.language });
  translateDom();
  aliasNote();
}
// The sign-in screen's note names the sf CLI alias in bold, inside a sentence that's one key (word order differs by language).
let alias = 'om-console';
const aliasNote = () => mount($('#aliasNote'), t('page.noteAlias', { alias: h('b', { id: 'aliasName' }, alias) }));
// Reading the user's settings is one more call before the first screen, so the page remembers the language it last showed
// here (like the theme: no username kept) and shows that at once, reads in the background, and switches only when the user's
// setting turns out different. Only the first visit waits for the read.
const LANG_KEY = 'omc.lang';
async function userLanguage(user) {
  if (LANG) return useLanguage();
  let seen = null;
  try { seen = JSON.parse(localStorage.getItem(LANG_KEY) || 'null'); } catch {}
  // Started after the remembered pack has loaded, so the pack never waits behind a slow read.
  const read = () => hooks.j(`/api/cs/me?username=${encodeURIComponent(user?.username || '')}`).catch(() => null).then(async (me) => {
    if (S.user !== user || !me?.language) return; // unknown: the browser's language, set at boot, stays
    try { localStorage.setItem(LANG_KEY, JSON.stringify({ language: me.language, locale: me.locale })); } catch {}
    if (seen?.language === me.language && seen?.locale === me.locale) return;
    await useLanguage(me);
    // The first screen went up in the remembered language: draw it again (Agentforce's panel keeps its words until a reload).
    if (seen && S.user === user && !$('#app').classList.contains('hide')) { showApp(); render(); }
  });
  if (seen?.language) {
    await useLanguage(seen);
    if (S.user === user) read();
  } else await read();
}
let agentPanel = null, disconnecting = null;
function startAgent() {
  if (agentPanel || (BROWSER && !DEMO && CONFIG.agentEnabled !== true)) return;
  const pending = mountServiceAgent({ demo: DEMO, current: () => agentPanel === pending })
    .catch((e) => console.warn('Agentforce panel didn’t load:', e));
  agentPanel = pending;
}
function detachAgent() {
  const pending = agentPanel;
  agentPanel = null;
  return pending && ((endSession) => pending.then((dispose) => dispose?.(endSession)));
}
function finishDisconnect(cleanup) {
  const pending = Promise.resolve(disconnecting).then(() => cleanup())
    .catch(() => console.warn(t('app.disconnectIncomplete')));
  disconnecting = pending;
  void pending.then(() => { if (disconnecting === pending) disconnecting = null; });
}
async function start() {
  const user = S.user;
  if (!DEMO) await userLanguage(user);
  if (S.user !== user) return;
  showApp();
  // Agentforce (Agentforce, bottom right): asks about what's on screen, takes the agent places and fills in changes (agent.js).
  startAgent();
  // ?order=<Id> or ?account=<Id> opens straight to a record (a link from a Case or Account page).
  const order = P.get('order'), account = P.get('account');
  if (ID.test(order || '') && !location.hash) {
    try {
      const d = await hooks.j(`/api/cs/order/${order}`);
      if (S.user === user && d.order?.AccountId) location.hash = hashOf.order(d.order.AccountId, order);
    } catch (e) { if (S.user === user) problem(e); }
  } else if (ID.test(account || '') && !location.hash) location.hash = hashOf.customer(account);
  onRoute();
}
async function boot() {
  await useLanguage();
  if (DEMO) { await demoOrg(); setSamples(() => demo.customers()); S.user = { username: t('app.demoUser') }; return start(); }
  if (PLATFORM) {
    $$('#gate .opts, #gate .note').forEach((el) => el.classList.add('hide'));
    const p = await platform(), s = await p.status();
    if (!s.connected) return showGate(s);
    S.user = s; hooks.instanceUrl = () => s.instanceUrl; dockSessionBanner();
    start();
    return hooks.checkApiAccess(true);
  }
  if (BROWSER) {
    $$('.browser-only').forEach((el) => el.classList.remove('hide')); $$('.cli-only').forEach((el) => el.classList.add('hide'));
    const b = await browserAuth();
    try { await b.completeLogin(); } catch (e) { return showGate({ error: e.message }); }
    const err = b.takeLoginError(), s = b.status();
    if (!s.connected) return showGate({ ...s, error: err || s.error });
    S.user = s; hooks.instanceUrl = () => s.instanceUrl;
    return start();
  }
  const s = await hooks.j('/api/status');
  alias = s.alias || 'om-console'; aliasNote();
  if (!s.connected) return showGate(s);
  S.user = s; hooks.instanceUrl = () => s.instanceUrl;
  start();
}
$$('#gate [data-env]').forEach((b) => b.addEventListener('click', async () => {
  await disconnecting;
  const env = b.dataset.env;
  // The configured callback finishes sign-in after the Salesforce redirect.
  if (BROWSER) {
    try { await (await browserAuth()).login(env === 'borg' ? $('#bDomain').value : undefined, env === 'borg' ? $('#bClient').value : undefined); }
    catch (e) { showGate({ error: e.message }); }
    return;
  }
  try {
    const url = $('#customUrl').value.trim();
    await hooks.j(`/api/login?env=${encodeURIComponent(env)}${env === 'custom' ? `&url=${encodeURIComponent(url)}` : ''}`, { method: 'POST' });
    $('#gateErr').classList.add('hide'); $('#gateWait').classList.remove('hide');
    const poll = setInterval(async () => {
      const s = await hooks.j('/api/status').catch(() => ({}));
      if (s.connected) { clearInterval(poll); S.user = s; hooks.instanceUrl = () => s.instanceUrl; start(); }
      else if (!s.loginInProgress) { clearInterval(poll); showGate({ ...s, error: s.error || t('app.signInIncomplete') }); }
    }, 2000);
  } catch (e) { showGate({ error: e.message }); }
}));
function clearServiceView() {
  // Clear the view even if the browser cannot reach Salesforce to revoke the OAuth token.
  closePanel();
  closeNew();
  clearCustomerSession();
  clearFindSession();
  dropRelated();
  dropHistory();
  Object.assign(S, { user: null, order: null, rec: null, tab: null, agentFocus: null, agentLook: null });
  for (const selector of ['#home', '#idbar', '#work', '#orgName']) $(selector).replaceChildren();
  document.title = 'OM Service Console';
  showGate({});
}

$('#logout').addEventListener('click', () => {
  if (DEMO) { location.href = location.pathname; return; }
  const disposeAgent = detachAgent();
  if (!BROWSER) liveActions = false;
  clearServiceView();
  finishDisconnect(async () => {
    if (BROWSER) return (await browserAuth()).logout(disposeAgent);
    try { await disposeAgent?.(); }
    finally { await hooks.j('/api/logout', { method: 'POST' }).catch(() => null); }
  });
});
// Inside Salesforce the platform adds its session bar (<sf-session-banner>) across the top; dock it in the header instead.
function dockSessionBanner() {
  const dock = () => { const b = document.querySelector('body > sf-session-banner'); if (!b) return false; $('.top .org').prepend(b); document.body.classList.add('banner-docked'); return true; };
  if (dock()) return;
  const mo = new MutationObserver(() => { if (dock()) mo.disconnect(); });
  mo.observe(document.body, { childList: true });
  setTimeout(() => mo.disconnect(), 10000);
}

// ---------- theme (shared with the Salesforce Order Management Operations Console through localStorage) ----------
function setTheme(t) {
  if (!/^(standard|slds-light|slds-dark|sf-light|sf-dark)$/.test(t)) t = 'standard';
  if (t === 'standard') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = t;
  try { localStorage.setItem('omc.theme', t); } catch {}
  $$('[data-theme-v]').forEach((b) => { b.classList.toggle('on', b.dataset.themeV === t); b.setAttribute('aria-checked', String(b.dataset.themeV === t)); });
}
$$('.theme-ctl').forEach((ctl) => {
  const btn = $('.theme-btn', ctl), menu = $('.theme-menu', ctl);
  btn.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.classList.toggle('hide') === false; btn.setAttribute('aria-expanded', String(open)); });
  $$('[data-theme-v]', menu).forEach((b) => b.addEventListener('click', () => { setTheme(b.dataset.themeV); menu.classList.add('hide'); btn.setAttribute('aria-expanded', 'false'); }));
});
document.addEventListener('click', () => $$('.theme-menu').forEach((m) => m.classList.add('hide')));
setTheme(document.documentElement.dataset.theme || 'standard');

boot().catch((e) => showGate({ error: e.message }));
