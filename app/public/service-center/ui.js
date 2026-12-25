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
// Shared state and helpers for OM Service Console's page modules (customer.js, order.js, oobo.js, app.js).
// The page is built with h(), which makes DOM nodes: text always becomes text nodes, so nothing from the org is ever parsed
// as HTML, and links only take http(s), relative or hash URLs. There is no innerHTML anywhere in the app.
import { OPEN, hashOf } from './routes.js';

import { t, locale } from './i18n.js';

export const S = {
  user: null,     // { username, instanceUrl }
  cust: null,     // { id, svc, acct, conv, err: {} } for the open customer
  convFilter: 'all',
  convOpen: new Map(), // conversation id → { loading, entries, error, note, recordUrl }
  order: null,    // { id, data, error }
  rec: null,      // the open record page: { obj, id, data, error, entries }
  rel: null,      // the open order's related records: { id, loading, data, error }
  panel: null,    // the open order action: { kind: 'cancel'|'adjust'|'edit', f, preview, busy, error, result, ... }
  oobo: null,     // the new-order composer for the open customer
};
// Filled in by app.js: render() repaints, j() reads or acts through the mode's transport, gate() shows sign-in, inOrg says
// the page runs inside Salesforce.
// `reloadOrder(id)` reads the open order again (order.js sets it), for the modules order.js imports.
export const hooks = { render: () => {}, j: null, gate: () => {}, instanceUrl: () => null, go: () => {}, inOrg: false, apiAccess: false, checkApiAccess: null, apiAccessNote: null, reloadOrder: null };

// ---------- the full app ----------
// Inside Salesforce, a Multi-Framework app's session can't call the Connect REST API (a demo org answers "This session is not
// valid for use with the REST API", and Apex gets the same session). Most of it has Apex the relay runs (change orders,
// carts, exchanges, stock, delivery estimates, product search). Some things don't: New order's Commerce checkout (and Edit's
// new ship-tos, priced through it), an exchange in a B2C Commerce store, whose replacements only the store's own cart pricing
// taxes, and Agentforce's pickup and routing lookups. The relay reaches those through a named credential once the agent allows it
// (hooks.apiAccess); until then they open in the full app (OM Service Console run by app/server.mjs, signed in with the sf CLI, where
// everything works), or the agent allows access and checks again.
export const FULL_APP = 'http://localhost:5178/service/';
const NEEDS = {
  new: { why: 'handoff.why.new' },
  pickup: { why: 'handoff.why.pickup' },
  routing: { why: 'handoff.why.routing' },
  exchange: { when: (d) => d?.store?.type === 'B2CE', why: 'handoff.why.exchange' },
  shipto: { why: 'handoff.why.shipto' }, // a new ship-to in Edit (ship-checkout.js)
};
// d: the order, for a hand-off that depends on its store. Nothing hands off once the agent has allowed API access.
export const handOff = (kind, d) => !!hooks.inOrg && !hooks.apiAccess && Object.hasOwn(NEEDS, kind) && (!NEEDS[kind].when || NEEDS[kind].when(d));
// Where an agent allows it: their personal settings, External Credentials (OM Service Console API access → Allow Access).
const SETTINGS = () => `${String(hooks.instanceUrl() || '').replace('.my.salesforce.com', '.lightning.force.com')}/lightning/settings/personal/ExternalCredentials/home`;
// The card shown instead: why, and a link to the same screen (the same #/… route) in the full app. handOffParts() is the same
// in pieces, for a card of Agentforce's.
export function handOffParts(kind, hash) {
  return { what: t('handoff.what', { why: t(NEEDS[kind].why) }),
    body: [h('p', { class: 'pn-banner' }, t('handoff.oneTime')),
      hooks.apiAccessNote ? h('p', { class: 'muted small' }, hooks.apiAccessNote) : null],
    foot: [h('a', { class: 'small', href: FULL_APP + hash, target: '_blank', rel: 'noopener' }, t('handoff.fullApp')), h('span', { class: 'spacer' }),
      h('button', { class: 'ghost', onclick: () => hooks.checkApiAccess?.() }, t('handoff.checkAgain')),
      h('a', { class: 'go', href: SETTINGS(), target: '_blank', rel: 'noopener' }, t('handoff.allow'))] };
}
export function handOffCard(kind, label, hash, close = null) {
  return shell({ label, title: label, tone: 'away', close, ...handOffParts(kind, hash) });
}

// Every action card's shell (order.js frame() draws the full one): a head with the title, what it does and ✕, its body, and
// a footer with the buttons, the main one last. `tone` marks a card that's done ('done'), can't go on ('stop') or hands
// off ('away'). Its title is an h3 under the screen's h2; a card straight under the page's h1 passes level: 2.
export function shell({ label = null, title, sub = null, what = null, close = null, tone = null, body, foot = null, level = 3 }) {
  return h('section', { class: ['card', 'panel', tone && `pn-${tone}`], 'aria-label': label || title },
    h('div', { class: 'panel-head' }, h('div', h(`h${level}`, title, sub ? h('span', { class: 'muted' }, ` · ${sub}`) : null), what ? h('p', { class: 'muted small' }, what) : null), close),
    body, foot ? h('div', { class: 'pv-foot' }, foot) : null);
}
// A numbered step inside a card: the same heading wherever an agent fills something in.
export const stepAt = (level, n, label, ...body) => h('div', { class: 'pn-step' }, h(`h${level}`, { class: 'pn-h' }, h('span', { class: 'pn-n', 'aria-hidden': 'true' }, String(n)), label), body);
export const step = (n, label, ...body) => stepAt(4, n, label, ...body);
// The review step, once a preview matches the inputs: its parts side by side where there's room (what changes, then where the
// money goes), and anything that blocks the submit under them.
export const review = (parts, blocked = null) => [h('div', { class: 'pv-box', role: 'status' }, h('div', { class: 'pv-parts' }, parts)),
  blocked ? h('p', { class: 'err', role: 'alert' }, blocked) : null];
export const reviewPart = (title, ...body) => h('div', { class: 'pv-part' }, title ? h('h5', title) : null, body);
// The footer under a review: the customer's agreement, Close, Preview again, and Submit, the one primary button, which stays
// off until they've agreed. `next(k)` rings the agreement ('confirm') or Submit ('submit') in a change Agentforce filled in.
export const agreeBar = ({ text, agreed, blocked = null, busy, setAgreed, close, preview, submit, verb, next = () => null }) => [
  h('label', { class: ['chk pv-agree', next('confirm')] }, h('input', { type: 'checkbox', checked: agreed, disabled: !!blocked, onchange: (e) => setAgreed(e.target.checked) }), ` ${text}`),
  h('button', { class: 'ghost', onclick: close }, t('common.close')),
  h('button', { disabled: !!busy, onclick: preview }, busy === 'preview' ? t('common.previewing') : t('common.previewAgain')),
  h('button', { class: ['primary danger', next('submit')], disabled: !agreed || !!busy || !!blocked, onclick: submit }, busy === 'submit' ? t('common.submitting') : verb)];

// ---------- DOM ----------
const isProps = (v) => v && typeof v === 'object' && !(v instanceof Node) && !Array.isArray(v);
const SAFE_URL = /^(?:https?:\/\/[^/]|[?#]|\.{0,2}\/(?!\/))/i;
const URL_CONTROL = /[\p{Cc}\\]/u; // A browser can strip control characters and treat backslashes as slashes.
function setDomAttribute(el, key, value) {
  const attr = key.toLowerCase();
  if (attr.startsWith('on')) {
    if (typeof value === 'function') el.addEventListener(attr.slice(2), value);
    return;
  }
  if (attr === 'href' || attr === 'src') {
    const url = String(value);
    if (SAFE_URL.test(url) && !URL_CONTROL.test(url)) el.setAttribute(attr, url);
    return;
  }
  el.setAttribute(key, value === true ? '' : String(value));
}
function setDomProperty(el, key, value) {
  switch (key) {
    case 'class':
      el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : value;
      return;
    case 'data':
      for (const [name, data] of Object.entries(value)) {
        if (data != null) el.dataset[name] = data;
      }
      return;
    case 'style':
      // The in-org CSP may refuse inline style attributes, so set each property through the CSSOM.
      for (const [name, style] of Object.entries(value)) {
        if (style != null) el.style.setProperty(name, String(style));
      }
      return;
    case 'value':
      el.value = value;
      return;
    case 'checked':
    case 'disabled':
    case 'selected':
      el[key] = !!value;
      return;
    default:
      setDomAttribute(el, key, value);
  }
}
export function h(tag, props, ...kids) {
  if (!isProps(props)) { kids.unshift(props); props = {}; }
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value != null && value !== false) setDomProperty(el, key, value);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) if (k != null && k !== false && k !== '') el.append(k instanceof Node ? k : document.createTextNode(String(k)));
}
export const mount = (el, ...kids) => { el.replaceChildren(); add(el, kids); };
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
// A link to a record inside the app, when the app can show it (routes.js OPEN); otherwise the text on its own.
export const recLink = (obj, id, text, props = {}) => (S.cust && OPEN.has(obj) && id ? h('a', { href: hashOf.record(S.cust.id, obj, id), ...props }, text) : text);

// ---------- formatting ----------
export const r2 = (n) => Math.round(Number(n) * 100) / 100;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let currency = 'USD';
export const setCurrency = (c) => { currency = /^[A-Z]{3}$/.test(c || '') ? c : 'USD'; };
// One formatter per currency, kept: toLocaleString with options builds a new one each call, which a page of a big order's
// lines feels.
// Keyed by the locale too: the user's Salesforce locale (i18n.js) replaces the browser's once they've signed in.
const formats = new Map();
const fmt = (key, opts) => { const k = `${locale() || ''}|${key}`; return formats.get(k) || formats.set(k, new Intl.NumberFormat(locale(), opts)).get(k); };
export const money = (v, cur = currency) => (v == null || v === '' || Number.isNaN(Number(v)) ? '—' : fmt(`m:${cur}`, { style: 'currency', currency: cur }).format(Number(v)));
export const money0 = (v) => (v == null ? '—' : fmt(`m0:${currency}`, { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(v)));
// Short amounts for chart labels: $2.8K, $198.
export const moneyShort = (v) => (v == null ? '—' : fmt(`mc:${currency}`, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(Number(v)));
export const num = (v) => (v == null ? '—' : fmt('n', {}).format(Number(v)));
export const pct = (v) => (v == null ? '—' : fmt('p', { style: 'percent', maximumFractionDigits: 1 }).format(Math.round(v * 1000) / 1000));
// A tax rate kept as a percent (8.25) as the user's locale writes it: "8.25%".
export const ratePct = (v) => (v == null ? '—' : fmt('p2', { style: 'percent', maximumFractionDigits: 2 }).format(Math.round(v * 100) / 10000));
// How long ago, "5m ago", or how old, "5m" (an open case's age): the same steps, each its own words in every language.
const since = (d, keys) => {
  if (!d) return '';
  const m = Math.round((Date.now() - new Date(d)) / 60000);
  if (Number.isNaN(m)) return '';
  return m < 1 ? t('time.justNow') : m < 60 ? t(keys[0], { n: m }) : m < 1440 ? t(keys[1], { n: Math.round(m / 60) })
    : m < 60 * 24 * 60 ? t(keys[2], { n: Math.round(m / 1440) }) : t(keys[3], { n: Math.round(m / 43200) });
};
export const ago = (d) => since(d, ['time.minutesAgo', 'time.hoursAgo', 'time.daysAgo', 'time.monthsAgo']);
export const age = (d) => since(d, ['time.minutes', 'time.hours', 'time.days', 'time.months']);
// A date without a time ("2026-09-28") is that day wherever the agent is: new Date() would read it as midnight UTC, the day
// before in the Americas. Anything with a time is read as it is. Every format follows the user's Salesforce locale (locale()).
export const asDate = (v) => (/^\d{4}-\d\d-\d\d$/.test(String(v)) ? new Date(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10)) : new Date(v));
const dateAs = (opts) => (d) => (d ? asDate(d).toLocaleDateString(locale(), opts) : '');
export const date = dateAs({ month: 'short', day: 'numeric', year: 'numeric' }); // Sep 28, 2026
export const shortDate = dateAs({ month: 'short', day: 'numeric' }); // Sep 28
export const weekday = dateAs({ weekday: 'short', month: 'short', day: 'numeric' }); // Mon, Sep 28
// A moment with its time zone named (a pickup time: the store and the customer may be in different zones from the agent).
export const dateTimeZone = (d) => (d ? asDate(d).toLocaleString(locale(), { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : '');
export const dateTime = (d) => (d ? asDate(d).toLocaleString(locale(), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
export const monthYear = (d) => new Date(d).toLocaleDateString(locale(), { month: 'long', year: 'numeric' });
// Chat lines carry offsets ("1m 20s"); other entries carry timestamps.
export const stamp = (v) => (!v ? '' : /^\d{4}-\d\d-\d\d/.test(v) ? new Date(v).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : v);
// API values in capitals (ORDERED, IN_PROGRESS) read as words; values already in mixed case ("Waiting to Fulfill") stay as they are.
export const title = (s) => { const t = String(s ?? ''); return /[a-z]/.test(t) ? t : t.toLowerCase().replace(/_/g, ' ').replace(/(^|\s)\w/g, (m) => m.toUpperCase()); };
export const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
export const plural = (n, w, ws = w + 's') => `${num(n)} ${n === 1 ? w : ws}`;
// Status colour: done, failed, still moving, or neutral.
export const tone = (s) => (/cancel|reject|fail|declin/i.test(s || '') ? 'bad' : /fulfill|deliver|closed|complete|resolved|shipped|ended|replied/i.test(s || '') ? 'ok'
  : /wait|alloc|pick|progress|approved|created|ordered|working|new|open|activ/i.test(s || '') ? 'run' : 'idle');
export const pill = (s) => (s ? h('span', { class: `pill ${tone(s)}` }, title(s)) : null);
// The console's status colours (order, fulfilment, exception and shipment statuses), for the timeline's status dots.
const STATUS_COLORS = { Draft: 'var(--st1)', Created: 'var(--st1)', Approved: 'var(--st2)', 'Waiting to Fulfill': 'var(--st2)', Allocated: 'var(--st2)', Assigned: 'var(--st2)', Pickpack: 'var(--st3)',
  Fulfilling: 'var(--st3)', 'Partially Fulfilled': 'var(--st3)', Shipped: 'var(--st4)', Fulfilled: 'var(--st-done)', Delivered: 'var(--st-done)', Closed: 'var(--st-done)', Cancelled: 'var(--st-fail)',
  Canceled: 'var(--st-fail)', Rejected: 'var(--st-fail)', Submitted: 'var(--st2)', Received: 'var(--st4)', New: 'var(--st1)', Triaged: 'var(--st2)', Paused: 'var(--st3)', Resolved: 'var(--st-done)',
  'In Transit': 'var(--st3)', 'Out for Delivery': 'var(--st4)', Working: 'var(--st2)' };
export const statusColor = (s) => STATUS_COLORS[s] || 'var(--st-o1)';
// Newest first by a record's date fields (the first one it has).
export const byDate = (...keys) => (a, b) => String(keys.map((k) => b[k]).find(Boolean) || '').localeCompare(String(keys.map((k) => a[k]).find(Boolean) || ''));


// ---------- data ----------
export const j = (url, opts) => hooks.j(url, opts);
// The order page's related lists: the order's own record, read when its details open and again after a change (record-actions.js
// drops them after a record page's write).
export async function loadRelated(orderId) {
  if (S.rel?.id === orderId) return;
  const related = { id: orderId, loading: true, data: null, error: null };
  S.rel = related; // called from a render, which shows the loading state
  try { const d = await j(`/api/cs/record/OrderSummary/${orderId}`); if (S.rel === related) Object.assign(related, { data: d, loading: false }); }
  catch (e) { if (S.rel === related) Object.assign(related, { error: problem(e), loading: false }); }
  if (S.rel === related) hooks.render();
}
export const dropRelated = (id = null) => { if (!id || S.rel?.id === id) S.rel = null; };
export const act = (body) => j('/api/cs/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// An expired sign-in, or a blocked org refused (blockedRefusal() in om-http.js). Never a 409 alone: the gate refuses a write as a conflict
// with 409 (a hold already on the customer's card, a refund already on its way), and that's for the panel to say.
export const authFail = (e) => e?.status === 401 || e?.code === 401 || e?.orgBlocked === true;
// No answer at all, as opposed to Salesforce saying no: a write's outcome is then unknown, so it must not be offered again as is.
// A bad gateway (502) is as unknown as a timeout; a 503 isn't here, as the gate answers it when it sent nothing.
export const unsure = (e) => e?.unsure === true || [502, 504].includes(e?.status) || [502, 504].includes(e?.code) || e instanceof TypeError || /took too long|failed to fetch|network/i.test(e?.message || '');
// An error message for the page; a dead session shows the sign-in screen instead.
export function problem(e) {
  if (authFail(e)) hooks.gate({ error: e.message });
  // Inside Salesforce, the agent's API access is gone (never allowed, or revoked): the screens that need it hand off again.
  if (e?.authorize && hooks.apiAccess) setTimeout(() => hooks.checkApiAccess?.(true));
  return e?.message || t('common.somethingWrong');
}

// Repaint the page without losing the agent's place (keepFocus).
export const rerender = () => keepFocus(() => hooks.render());
// Enter or Space on something that has to stay a row or a card does what a click does (a <button> needs none of this).
export const onKey = (f) => (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f(); } };
// Re-render without losing the agent's place: the focused field (by its data-key) gets focus and caret back.
export function keepFocus(fn) {
  const a = document.activeElement, key = a?.dataset?.key;
  let start = null, end = null;
  try { start = a?.selectionStart ?? null; end = a?.selectionEnd ?? null; } catch {}
  fn();
  if (!key) return;
  const b = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  if (!b || b === a) return;
  b.focus();
  try { if (start != null) b.setSelectionRange(start, end); } catch {}
}
// Where focus goes once the page is drawn again when the control that had it went away (the ✕ on a new row, a search hit once
// it's added): the first of `keys` (data-keys; a null is skipped) that's drawn. The element focused, or null when none is there.
export const focusKey = (...keys) => { const el = keys.filter(Boolean).map((key) => document.querySelector(`[data-key="${key}"]`)).find(Boolean) || null; el?.focus(); return el; };

let toastTimer = null;
export function toast(text, kind = 'ok') {
  const el = $('#toast');
  el.className = `toast ${kind}`; el.textContent = text;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hide'), 4200);
}

// The numbers a preview or submit came back with, as label/value rows for the agent. Positive grand totals lower the order.
// Each row's third item says which it is, for a caller that keeps some of them: its label is in the user's language.
export function moneyRows(kind, b, orderTotal, { taxSent = false } = {}) {
  if (!b) return [];
  const rows = [], raise = b.grandTotal < 0, by = Math.abs(b.grandTotal), tax = Math.abs(b.tax);
  if (by < 0.005) rows.push([t('preview.orderTotal'), t('preview.noChange'), 'total']);
  else rows.push([raise ? t('preview.totalUp') : t('preview.totalDown'), [money(by), tax >= 0.005 ? h('span', { class: 'muted' }, ` ${t('preview.inclTax', { tax: money(tax) })}`) : null], 'totalBy']);
  if (orderTotal != null && by >= 0.005) rows.push([t('preview.newTotal'), money(r2(orderTotal - b.grandTotal)), 'newTotal']);
  if (b.excess > 0) rows.push([t('preview.refundToCustomer'), h('b', { class: 'good' }, money(b.excess)), 'refund']);
  else if (!raise && by >= 0.005) rows.push([t('common.refund'), h('span', { class: 'muted' }, t('preview.noRefundNeeded')), 'noRefund']);
  if (b.required > 0) rows.push([t('preview.customerOwes'), h('b', { class: 'warn' }, money(b.required)), 'owes']);
  // A change order works no tax out itself: unless it changes tax lines (`taxSent`, the store's tax), its tax stays as it was.
  if (kind === 'edit' && by >= 0.005 && tax < 0.005 && !taxSent) rows.push([t('common.tax'), h('span', { class: 'muted' }, t('preview.taxUnchanged')), 'tax']);
  return rows;
}
export const rowsTable = (rows) => h('dl', { class: 'money' }, rows.map(([k, v]) => h('div', h('dt', k), h('dd', v))));
