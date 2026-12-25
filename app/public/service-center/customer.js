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
// One customer: loading everything about them at once, the identity bar every customer screen shows, the summary written
// from their data (for the clipboard and the badges), and their conversations, expandable in place. The customer page
// itself is tracker.js. Data comes from /api/service/customer/:id, /api/account/:id and the /api/cs/* reads, together.
import { S, hooks, h, mount, $, j, money0, num, pct, ago, monthYear, stamp, initials, pill, problem } from './ui.js';
import { orderState } from './track.js';
import { hashOf } from './routes.js';
import { t } from './i18n.js';

export async function loadCustomer(id) {
  const customer = { id, svc: null, acct: null, conv: null, cases: null, exc: null, years: null, links: null, err: {} };
  S.cust = customer;
  S.convOpen.clear();
  hooks.render();
  const take = (k, p) => p.then((v) => { if (S.cust === customer) { customer[k] = v; hooks.render(); } })
    .catch((e) => { if (S.cust === customer) { customer.err[k] = problem(e); hooks.render(); } });
  await Promise.all([take('svc', j(`/api/service/customer/${id}`)), take('acct', j(`/api/account/${id}`)), take('conv', j(`/api/cs/conversations/${id}`)),
    take('cases', j(`/api/cs/cases/${id}`)), take('exc', j(`/api/cs/exceptions/${id}`)), take('years', j(`/api/cs/years/${id}`)), take('links', j(`/api/cs/paylinks/${id}`))]);
  if (S.cust === customer && customer.svc) remember(customer.svc.account);
}
// After a change, only the parts that moved: orders and open items (the 360) and the value figures.
export async function refreshCustomer() {
  const c = S.cust; if (!c) return;
  const [svc, acct, cases, exc, years, links] = await Promise.all([`/api/service/customer/${c.id}`, `/api/account/${c.id}`, `/api/cs/cases/${c.id}`, `/api/cs/exceptions/${c.id}`, `/api/cs/years/${c.id}`, `/api/cs/paylinks/${c.id}`]
    .map((u) => j(u).catch(() => null)));
  if (S.cust !== c) return;
  if (svc) c.svc = svc; if (acct) c.acct = acct; if (cases) c.cases = cases; if (exc) c.exc = exc; if (years) c.years = years; if (links) c.links = links;
  hooks.render();
}

export function clearCustomerSession() {
  S.cust = null;
  S.convOpen.clear();
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith('omsvc.')) sessionStorage.removeItem(key);
    }
  } catch { /* Storage may be unavailable in the browser. */ }
}

// Who the agent has checked they're talking to (Find a customer's two checks), opened without checking, or created on this
// call (Find's Create a new customer: the agent just took their details). This tab only, Ids only.
const VKEY = 'omsvc.verified';
const vread = () => { try { return JSON.parse(sessionStorage.getItem(VKEY) || '{}'); } catch { return {}; } };
export const identity = (id) => vread()[id] || null; // 'checked' | 'skipped' | 'created' | null
// The identity bar's chip for each: confirmed and created need no more checks; the others link back to Find's checks.
export const idChip = (how) => (how === 'checked' ? { cls: 'ok', text: t('customer.identityConfirmed'), link: false } : how === 'created' ? { cls: 'ok', text: t('customer.createdOnCall'), link: false }
  : { cls: 'warn', text: how === 'skipped' ? t('customer.openedWithoutChecking') : t('customer.identityNotChecked'), link: true });
export function setIdentity(id, how) {
  const all = vread(); all[id] = how;
  try { sessionStorage.setItem(VKEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-50)))); } catch {}
}

// Recently opened customers, for the start screen. This tab only (sessionStorage), and only names, places and Ids.
export const recent = () => { try { return JSON.parse(sessionStorage.getItem('omsvc.recent') || '[]'); } catch { return []; } };
function remember(a) {
  if (!a?.Id) return;
  const list = [{ accountId: a.Id, name: a.Name, city: a.BillingCity ?? null, state: a.BillingState ?? null }, ...recent().filter((r) => r.accountId !== a.Id)].slice(0, 6);
  try { sessionStorage.setItem('omsvc.recent', JSON.stringify(list)); } catch {}
}

// ---------- the summary ----------
// A few plain sentences an agent can read in five seconds, then badges. Each part is left out when its data isn't there.
export function brief(c) {
  const a = c.svc?.account || c.acct?.account, v = c.acct?.value, r = c.acct?.returns, m = c.acct?.loyalty?.members?.[0], items = c.conv?.items || [];
  if (!a) return { lines: [], badges: [] };
  const biz = a.IsPersonAccount === false, first = biz ? a.Name : String(a.Name || t('customer.thisCustomer')).split(' ')[0];
  const lines = [], badges = [];
  const since = v?.first || a.CreatedDate, where = a.BillingCity ? `${a.BillingCity}${a.BillingState ? `, ${a.BillingState}` : ''}` : null;
  const when = since ? monthYear(since) : '';
  lines.push([biz ? (since ? (where ? t('customer.brief.bizSinceWhere', { first, when, where }) : t('customer.brief.bizSince', { first, when })) : where ? t('customer.brief.bizWhere', { first, where }) : t('customer.brief.biz', { first }))
    : since ? (where ? t('customer.brief.personSinceWhere', { first, when, where }) : t('customer.brief.personSince', { first, when })) : where ? t('customer.brief.personWhere', { first, where }) : t('customer.brief.person', { first })]);
  const tier = m?.tiers?.[0]?.LoyaltyTier?.Name, points = m?.points?.[0]?.PointsBalance;
  if (m) {
    const program = m.Program?.Name || t('customer.loyaltyProgram');
    lines.push([tier ? (points ? t('customer.brief.tierMemberPoints', { tier: h('b', tier), program, points }) : t('customer.brief.tierMember', { tier: h('b', tier), program }))
      : points ? t('customer.brief.memberPoints', { program, points }) : t('customer.brief.member', { program })]);
    if (tier) badges.push(['tier', tier]);
  }
  if (v) {
    const rk = v.rank?.spend;
    lines.push([t('customer.brief.value', { orders: t('customer.brief.nOrders', { n: v.orders }), amount: h('b', money0(v.spend)),
      average: v.aov ? t('customer.brief.onAverage', { average: money0(v.aov) }) : '',
      rank: rk?.pos ? (rk.pos <= 3 ? t('customer.brief.rankTop', { of: rk.of }) : t('customer.brief.rank', { rank: `#${num(rk.pos)}${rk.capped ? '+' : ''}`, of: rk.of })) : '',
      last: v.last ? t('customer.brief.lastOrdered', { when: ago(v.last) }) : '' })]);
    if (rk?.pos && rk.pos <= Math.max(10, Math.ceil(rk.of * 0.01))) badges.push(['good', t('customer.badge.topSpender')]);
    const days = v.last ? (Date.now() - new Date(v.last)) / 864e5 : null;
    if (days != null) badges.push(days > 365 ? ['bad', t('customer.badge.lapsed')] : days > 180 ? ['warn', t('customer.badge.cooling')] : ['ok', t('customer.badge.active')]);
    if (since && (Date.now() - new Date(since)) / 864e5 < 90) badges.push(['ok', t('customer.badge.new')]);
  }
  if (r) {
    if (!r.n) { lines.push([t('customer.brief.neverReturned')]); badges.push(['ok', t('customer.badge.neverReturned')]); }
    else {
      const reason = r.reasons?.[0]?.key;
      lines.push([r.rate != null ? (reason ? t('customer.brief.returnsRateReason', { rate: pct(r.rate), reason }) : t('customer.brief.returnsRate', { rate: pct(r.rate) }))
        : reason ? t('customer.brief.returnsTimesReason', { n: r.n, reason }) : t('customer.brief.returnsTimes', { n: r.n })]);
      if (r.rate >= 0.15) badges.push(['warn', t('customer.badge.highReturns')]);
    }
  }
  const open = c.svc?.attention?.cases?.length || 0, exc = c.svc?.attention?.exceptions?.length || 0;
  // In progress: a package not delivered yet, or something open on it, as the customer page's tracker sees it (track.js).
  const openCases = (c.cases?.cases || c.svc?.attention?.cases || []).filter((x) => !x.IsClosed);
  const moving = (c.svc?.orders || []).filter((o) => orderState(o, openCases).inFlight).length;
  const now = [open && t('customer.brief.nOpenCases', { n: open }), exc && t('customer.brief.nExceptions', { n: exc }), moving && t('customer.brief.nInProgress', { n: moving })].filter(Boolean);
  lines.push([now.length ? t('customer.brief.rightNow', { list: now.join(', ') }) : t('customer.brief.nothingOpen')]);
  const last = items[0];
  if (last) {
    const vars = { when: ago(last.at), channel: channel(last).toLowerCase(), subject: String(last.title).replace(/[.\s]+$/, ''), number: last.case?.number };
    lines.push([last.case?.number ? t('customer.brief.lastContactCase', vars) : t('customer.brief.lastContact', vars)]);
  }
  return { lines, badges };
}
const CHANNEL = { chat: 'customer.channel.chat', messaging: 'customer.channel.messaging', email: 'customer.channel.email', call: 'customer.channel.phone', case: 'customer.channel.case' };
const channel = (x) => (x.kind === 'messaging' && x.title && x.title !== 'Messaging' ? x.title : Object.hasOwn(CHANNEL, x.kind) ? t(CHANNEL[x.kind]) : t('customer.channel.contact'));

// The same summary as plain text, for the clipboard (case notes, handovers).
export function briefText(c) {
  const a = c.svc?.account || c.acct?.account;
  return t('customer.briefText', { name: a?.Name || t('common.customer'), text: h('p', brief(c).lines.map((l) => [l, ' '])).textContent.trim() });
}

// ---------- the identity bar ----------
// On every customer screen: who this is, whether the agent checked, and the things they'll reach for from anywhere.
const ICON = { chat: '💬', messaging: '📱', email: '✉️', call: '📞', case: '🗂️' };
export function renderIdBar() {
  const el = $('#idbar'), c = S.cust;
  if (!c) return mount(el);
  const a = c.svc?.account || c.acct?.account;
  if (!a) return mount(el, c.err.svc ? h('div', { class: 'err' }, c.err.svc) : h('div', { class: 'who' }, h('div', { class: 'avatar sk' }), h('div', { class: 'who-main' }, h('div', { class: 'sk line w60' }), h('div', { class: 'sk line w40' }))));
  const b = brief(c), how = identity(c.id), home = !S.order && !S.tab && !S.oobo && !S.rec;
  const contact = [a.PersonEmail, a.Phone || a.PersonMobilePhone, a.BillingCity && `${a.BillingCity}${a.BillingState ? `, ${a.BillingState}` : ''}`].filter(Boolean);
  mount(el,
    h('div', { class: 'avatar', 'aria-hidden': 'true' }, initials(a.Name)),
    h('div', { class: 'who-main' },
      home ? h('h1', a.Name) : h('h1', h('a', { href: hashOf.customer(c.id), title: t('customer.backToPage') }, a.Name)),
      h('div', { class: 'muted' }, contact.join(' · '))),
    b.badges.length ? h('div', { class: 'badges' }, b.badges.map(([k, label]) => h('span', { class: `badge ${k}` }, label))) : null,
    h('div', { class: 'id-acts' },
      ((k) => (k.link ? h('a', { class: `idchip ${k.cls}`, href: hashOf.find(c.id), title: t('customer.checkWho') }, k.text) : h('span', { class: `idchip ${k.cls}` }, k.text)))(idChip(how)),
      h('button', { class: 'ghost', title: t('customer.copyTitle'), onclick: copyBrief }, t('customer.copySummary')),
      h('button', { class: 'primary', onclick: () => hooks.go(hashOf.newOrder(c.id)) }, t('customer.newOrder'))));
}

const KINDS = [['all', 'customer.kind.all'], ['chat', 'customer.kind.chat'], ['messaging', 'customer.kind.messaging'], ['email', 'customer.kind.email'], ['call', 'customer.kind.call'], ['case', 'customer.kind.case']];
// Every conversation, newest first, filterable by kind: the Conversations list (#/c/<id>/conversations).
export function conversations(c) {
  const head = (n) => h('h2', t('customer.conversations'), n != null ? h('span', { class: 'muted' }, ` ${num(n)}`) : null);
  if (c.err.conv) return h('section', { class: 'card' }, head(), h('div', { class: 'err' }, c.err.conv));
  if (!c.conv) return h('section', { class: 'card' }, head(), h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' }));
  const items = c.conv.items, shown = S.convFilter === 'all' ? items : items.filter((x) => x.kind === S.convFilter);
  const count = (k) => items.filter((x) => x.kind === k).length;
  return h('section', { class: 'card conv' }, head(items.length),
    h('div', { class: 'chips', role: 'group', 'aria-label': t('customer.filterConversations') }, KINDS.filter(([k]) => k === 'all' || count(k)).map(([k, key]) =>
      h('button', { class: ['chip', S.convFilter === k && 'on'], 'aria-pressed': String(S.convFilter === k), onclick: () => { S.convFilter = k; hooks.render(); } }, k === 'all' ? t(key) : `${t(key)} ${count(k)}`))),
    shown.length ? h('ol', { class: 'timeline' }, shown.map(convRow)) : h('p', { class: 'muted' }, t('customer.noConversations')));
}
export function convRow(x) {
  const o = S.convOpen.get(x.id);
  return h('li', { class: ['tl', x.open && 'open'] },
    h('button', { class: 'tl-head', 'aria-expanded': String(!!o), onclick: () => toggle(x) },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, ICON[x.kind] || '•'),
      h('span', { class: 'tl-main' }, h('b', x.title), x.ref ? h('span', { class: 'muted' }, ` ${x.ref}`) : null,
        h('span', { class: 'tl-sub' }, [channel(x), x.who, x.case?.number && t('customer.caseNumber', { number: x.case.number })].filter(Boolean).join(' · ')),
        x.snippet ? h('span', { class: 'tl-snip' }, x.snippet) : null),
      h('span', { class: 'tl-when' }, ago(x.at), x.status ? [h('br'), pill(x.status)] : null)),
    o ? h('div', { class: 'tl-body' },
      o.loading ? [h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' })] : o.error ? h('div', { class: 'err' }, o.error)
        : o.entries?.length ? h('div', { class: 'transcript' }, o.entries.map(entry)) : h('p', { class: 'muted' }, o.note || t('customer.noTranscript'))) : null);
}
function entry(e) {
  if (e.kind === 'system') return h('div', { class: 'sys' }, e.text);
  const name = String(S.cust?.svc?.account?.Name || '').toLowerCase(), who = String(e.who || '').toLowerCase();
  const customer = !!who && !!name && (name.startsWith(who) || who.startsWith(name.split(' ')[0]));
  return h('div', { class: ['msg', customer ? 'cust' : 'them'] },
    h('div', { class: 'who-line' }, h('b', e.who || ''), ' ', h('span', { class: 'muted' }, stamp(e.at))),
    e.text ? h('div', { class: 'text' }, e.text) : null,
    e.buttons?.length ? h('div', { class: 'btns' }, e.buttons.map((b) => h('span', { class: 'chip' }, b))) : null);
}

async function toggle(x) {
  if (S.convOpen.has(x.id)) { S.convOpen.delete(x.id); return hooks.render(); }
  if (x.kind === 'call') { S.convOpen.set(x.id, { entries: [], note: t('customer.callNote') }); return hooks.render(); }
  S.convOpen.set(x.id, { loading: true }); hooks.render();
  try { const r = await j(`/api/cs/conversation/${x.kind}/${x.id}`); S.convOpen.set(x.id, { entries: r.entries, note: r.note, recordUrl: r.recordUrl }); }
  catch (e) { S.convOpen.set(x.id, { error: problem(e) }); }
  hooks.render();
}
async function copyBrief(ev) {
  const el = ev.currentTarget;
  try { await navigator.clipboard.writeText(briefText(S.cust)); el.textContent = t('customer.copied'); }
  catch { el.textContent = t('customer.copyFailed'); }
  setTimeout(() => { el.textContent = t('customer.copySummary'); }, 1500);
}
