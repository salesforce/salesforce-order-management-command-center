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
// The customer's page (#/c/<id>): where their order is. Most people get in touch to ask that, so one order fills the page
// as a parcel tracker: its stage, what went wrong and the fix, each package with its carrier, tracking and date, and the
// cases about it. Beside it, everything else open: other orders in flight, exceptions on older orders, cases not about an
// order (duplicates folded). Above it, who the customer is: a few badges, then cards for their value (with spend by year),
// the last 12 months, returns and service.
// The last 90 days (horizons.js) follow, showing only what isn't already on the page.
// The rules (stages, late, in flight, which order leads) are in track.js.
import { S, hooks, h, mount, j, money, money0, moneyShort, num, pct, ago, monthYear, problem, weekday, shortDate, rerender } from './ui.js';
import { t } from './i18n.js';
import { recent } from './horizons.js';
import { STAGES, stageName, DELIVERED, orderState, pickOrder, reasonOf, failed, foldCases, trackingUrl, trend, usual, contact } from './track.js';
import { hashOf } from './routes.js';

const go = (hash) => () => hooks.go(hash);
const link = (text, hash) => h('a', { href: hash }, text);
const when = (o) => o.OrderedDate || o.CreatedDate;
// The order the agent picked in the side rail, for this customer only.
const chosen = { cust: null, order: null };

export function renderCustomer(el) {
  const c = S.cust;
  if (c.err.svc && !c.svc) return mount(el, h('div', { class: 'err' }, c.err.svc));
  if (!c.svc) return mount(el, h('div', { class: 'tk-top' }, h('section', { class: 'tk-card' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' })),
    h('aside', { class: 'tk-rail' }, h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' }))));
  if (chosen.cust !== c.id) Object.assign(chosen, { cust: c.id, order: null });
  const cases = openCases(c), states = (c.svc.orders || []).map((o) => orderState(o, cases));
  const lead = pickOrder(states, chosen.order);
  mount(el,
    profile(c),
    h('div', { class: 'tk-top' },
      lead ? card(c, lead) : h('section', { class: 'tk-card empty' }, h('p', t('tracker.noOrdersAsk')), h('button', { class: 'primary', onclick: go(hashOf.newOrder(c.id)) }, t('tracker.startOrder'))),
      rail(c, states, lead, cases)),
    payLinks(c),
    recent(c, shown(states, lead)));
}
// Their Pay Now links, newest first (the address of a link isn't listed: it's shown once, when the link is made).
function payLinks(c) {
  const list = c.links?.available ? c.links.links : [];
  if (!list.length) return null;
  const done = (x) => (/paid|complet/i.test(x) ? 'good' : x === 'Active' ? '' : 'muted');
  return h('section', { class: 'tk-card paylinks', 'aria-labelledby': 'tk-paylinks' }, h('h3', { id: 'tk-paylinks' }, t('customer.payLinks')),
    h('ul', { class: 'tk-list' }, list.map((x) => h('li', h('b', x.number || '—'), ' ', h('span', { class: done(x.status) }, x.status || ''), ' ',
      h('span', { class: 'muted small' }, x.status === 'Active' ? t('customer.payLinkExpires', { when: shortDate(x.expires) }) : shortDate(x.created))))));
}
// The orders the card and the rail show, so the background doesn't list them again.
const inRail = (states, lead) => states.filter((s) => s !== lead && s.inFlight);
const shown = (states, lead) => new Set([lead, ...inRail(states, lead)].filter(Boolean).map((s) => s.order.Id));
const openCases = (c) => (c.cases?.cases || c.svc.attention?.cases || []).filter((x) => !x.IsClosed);

// ---------- the tracker card ----------
function card(c, st) {
  const o = st.order, base = hashOf.order(c.id, o.Id), ship = o.shipTo, items = o.items || [];
  const count = items.reduce((n, i) => n + (Number(i.ordered) || 0) - (Number(i.canceled) || 0), 0);
  return h('section', { class: ['tk-card', st.exceptions.length && 'bad'], 'aria-labelledby': 'tk-order' },
    h('header', { class: 'tk-head' },
      h('div', h('h2', { id: 'tk-order' }, h('a', { href: base }, t('tracker.order', { number: o.OrderNumber })), h('span', { class: 'amt' }, ` · ${money(o.GrandTotalAmount)}`)),
        h('p', { class: 'muted' }, [t('tracker.placed', { date: shortDate(when(o)) }), count > 0 && t('common.nItems', { n: count }), ship?.method && (ship.city ? t('tracker.methodTo', { method: ship.method, place: `${ship.city}${ship.state ? `, ${ship.state}` : ''}` }) : ship.method)].filter(Boolean).join(' · '))),
      h('span', { class: `pill ${st.pill[0]}` }, st.pill[1])),
    track(st),
    st.split ? h('p', { class: 'tk-split' }, !(st.packages.length - st.done) ? t('tracker.splitDone', { split: st.split }) : st.stage >= 2 ? t('tracker.splitMoving', { split: st.split, n: st.packages.length - st.done }) : t('tracker.splitHeld', { split: st.split, n: st.packages.length - st.done })) : null,
    st.exceptions.map((g) => problemBlock(c, o, g)),
    st.late.map((p) => lateBlock(o, p)),
    h('h3', t('tracker.packages')),
    st.packages.length ? h('ul', { class: 'tk-pk' }, st.packages.map((p) => pkgRow(c, p))) : h('p', { class: 'muted' }, t('tracker.nothingOnRecord')),
    st.cases.length ? [h('h3', t('tracker.casesAbout')), h('ul', { class: 'tk-cases' }, st.cases.map((x) => caseRow(c, x)))] : null,
    h('div', { class: 'task-acts tk-acts' },
      h('button', { onclick: go(hashOf.action(c.id, o.Id, 'edit')) }, t('tracker.edit')), h('button', { onclick: go(hashOf.action(c.id, o.Id, 'cancel')) }, t('common.cancel')), h('button', { onclick: go(hashOf.action(c.id, o.Id, 'adjust')) }, t('tracker.adjustPrice')),
      link(t('tracker.orderDetails'), base), link(t('tracker.activity'), hashOf.order(c.id, o.Id, 'activity')), link(t('tracker.timeline'), hashOf.order(c.id, o.Id, 'timeline'))));
}

function track(st) {
  const at = st.stage, stuck = !!st.exceptions.length, late = !stuck && !!st.late.length;
  return h('div', { class: ['track', 'tk-track', stuck && 'stuck', late && 'stuck'], role: 'img', 'aria-label': stuck ? t('tracker.stepStuck', { stage: stageName(at), step: String(at + 1), total: String(STAGES.length) }) : late ? t('tracker.stepLate', { stage: stageName(at), step: String(at + 1), total: String(STAGES.length) }) : t('tracker.step', { stage: stageName(at), step: String(at + 1), total: String(STAGES.length) }) },
    STAGES.map((key, i) => h('div', { class: i < at || (i === at && at === DELIVERED) ? 'done' : i === at ? 'here' : null }, h('i'), t(key))));
}

function problemBlock(c, o, g) {
  const base = hashOf.order(c.id, o.Id), why = reasonOf(g);
  return h('div', { class: 'tk-alert bad', role: 'group', 'aria-label': failed(g.category) },
    h('div', { class: 'tk-alert-top' }, h('b', failed(g.category)), g.count > 1 ? h('span', { class: 'count' }, t('tracker.raised', { n: g.count })) : null),
    h('p', why || t('tracker.noReason'), ' ', h('span', { class: 'muted' }, [g.at && t('tracker.lastRaised', { when: ago(g.at) }), g.severity && t('tracker.severity', { severity: String(g.severity).toLowerCase() })].filter(Boolean).join(', ') + '.')),
    h('div', { class: 'task-acts' },
      h('button', { class: 'primary', onclick: go(base) }, t('tracker.seeWhy')),
      h('button', { onclick: go(hashOf.action(c.id, o.Id, 'cancel')) }, t('tracker.cancelItems')),
      g.id ? link(g.count > 1 ? t('tracker.newestException') : t('tracker.exceptionDetails'), hashOf.record(c.id, 'ProcessException', g.id)) : null));
}

function lateBlock(o, p) {
  const url = trackingUrl(p), what = [p.carrier, p.tracking].filter(Boolean).join(' ') || (p.number ? t('tracker.shipmentN', { number: p.number }) : t('tracker.shipment')) || t('tracker.aPackage');
  const was = p.kind === 'shipment' ? (p.status ? t('tracker.stillStatus', { status: String(p.status).toLowerCase() }) : t('tracker.stillOnWay')) : t('tracker.notShippedYet');
  return h('div', { class: 'tk-alert warn' },
    h('p', h('b', t('tracker.daysLate', { n: p.late })), t('tracker.lateDetail', { what, date: shortDate(p.due || o.shipTo?.latest), was })),
    url ? h('div', { class: 'task-acts' }, h('a', { href: url, target: '_blank', rel: 'noopener' }, `${t('tracker.trackWith', { carrier: p.carrier || t('tracker.theCarrier') })} ↗`)) : null);
}

const itemsText = (items) => (items?.length ? items.map((i) => `${i.name || t('common.item')}${Number(i.quantity) > 1 ? ` ×${num(i.quantity)}` : ''}`).join(', ') : null);
function pkgRow(c, p) {
  const what = itemsText(p.items);
  if (p.kind === 'unrouted') return h('li', { class: 'tk-row placed' }, h('i', { class: 'dot', 'aria-hidden': 'true' }),
    h('div', h('b', t('tracker.notSent')), what ? h('span', { class: 'muted' }, what) : null), h('span', { class: 'when muted' }, '—'));
  if (p.kind === 'fo') return h('li', { class: ['tk-row', p.noTracking ? 'sent' : 'prep'] }, h('i', { class: 'dot', 'aria-hidden': 'true' }),
    h('div', h('b', p.noTracking ? (p.from ? t('tracker.sentFrom', { place: p.from }) : t('tracker.sent')) : p.from ? t('tracker.preparingAt', { place: p.from }) : t('tracker.preparing')),
      h('span', { class: 'muted' }, link(p.number ? t('tracker.fulfillmentN', { number: p.number }) : t('tracker.fulfillmentOrder'), hashOf.record(c.id, 'FulfillmentOrder', p.id)), what ? ` · ${what}` : '')),
    h('span', { class: 'when muted' }, p.at ? (p.noTracking ? shortDate(p.at) : t('tracker.since', { date: shortDate(p.at) })) : ''));
  const url = trackingUrl(p), track = p.tracking ? (url ? h('a', { href: url, target: '_blank', rel: 'noopener', title: t('tracker.opensCarrier') }, `${p.tracking} ↗`) : p.tracking) : t('tracker.noTrackingNumber');
  const whenText = p.done ? t('tracker.delivered', { date: shortDate(p.delivered || p.at) }) : p.late ? t('tracker.dueLate', { date: shortDate(p.due), n: p.late }) : p.due ? t('tracker.arrives', { date: weekday(p.due) }) : p.at ? t('tracker.shipped', { date: shortDate(p.at) }) : stageName(p.stage);
  return h('li', { class: ['tk-row', p.done ? 'done' : p.late ? 'late' : 'moving'] }, h('i', { class: 'dot', 'aria-hidden': 'true' }),
    h('div', h('b', p.carrier || t('tracker.carrierUnknown'), ' ', h('span', { class: 'trk' }, track)),
      h('span', { class: 'muted' }, link(p.number ? t('tracker.shipmentN', { number: p.number }) : t('tracker.shipment'), hashOf.record(c.id, 'Shipment', p.id)), p.from ? ` · ${t('tracker.from', { place: p.from })}` : '', what ? ` · ${what}` : '')),
    h('span', { class: ['when', p.late && 'warn'] }, whenText));
}

const caseOpen = new Map(); // case Id → { loading, entries, error }
function caseRow(c, x) {
  const o = caseOpen.get(x.Id);
  return h('li', { class: 'tk-case' },
    h('div', { class: 'tk-case-top' }, h('b', x.Subject ? t('tracker.caseSubject', { number: x.CaseNumber, subject: x.Subject }) : t('tracker.caseN', { number: x.CaseNumber })), h('span', { class: 'pill run' }, x.Status || t('tracker.open'))),
    h('p', { class: 'muted' }, [x.Priority && t('tracker.priority', { priority: x.Priority }), t('tracker.opened', { when: ago(x.CreatedDate) }), x.Owner?.Name && t('tracker.with', { owner: x.Owner.Name })].filter(Boolean).join(', ') + '.'),
    o ? h('div', { class: 'task-more' }, o.loading ? h('div', { class: 'sk line' }) : o.error ? h('div', { class: 'err' }, o.error)
      : o.entries?.length ? h('div', { class: 'transcript' }, o.entries.map((e) => h('div', { class: 'msg them' }, h('div', { class: 'who-line' }, h('b', e.who || ''), ' ', h('span', { class: 'muted' }, e.at ? ago(e.at) : '')), h('div', { class: 'text' }, e.text))))
      : h('p', { class: 'muted' }, t('tracker.noComments'))) : null,
    h('div', { class: 'task-acts' }, h('button', { 'aria-expanded': String(!!o), onclick: () => readCase(x) }, o ? t('tracker.hideCase') : t('tracker.readCase')),
      link(t('tracker.caseDetails'), hashOf.record(c.id, 'Case', x.Id))));
}
async function readCase(x) {
  if (caseOpen.has(x.Id)) { caseOpen.delete(x.Id); return rerender(); }
  caseOpen.set(x.Id, { loading: true }); rerender();
  try { caseOpen.set(x.Id, { entries: (await j(`/api/cs/conversation/case/${x.Id}`)).entries }); }
  catch (e) { caseOpen.set(x.Id, { error: problem(e) }); }
  rerender();
}

// ---------- the side rail ----------
// One line for where an order is, for the rail.
function where(st) {
  if (st.exceptions.length) return failed(st.exceptions[0].category);
  if (st.late.length) return t('tracker.lateDays', { n: st.late[0].late });
  const last = st.packages.filter((p) => p.done).map((p) => p.delivered || p.at).filter(Boolean).sort().pop();
  if (!st.packages.some((p) => !p.done)) return last ? t('tracker.delivered', { date: shortDate(last) }) : t('tracker.placed', { date: shortDate(when(st.order)) });
  return t('tracker.whereStage', { stage: st.stage ? stageName(st.stage) : t('tracker.notSentShort'), when: ago(when(st.order)) });
}

function rail(c, states, lead, cases) {
  const others = inRail(states, lead).sort((a, b) => String(when(b.order)).localeCompare(String(when(a.order))));
  const loaded = new Set(states.map((s) => s.order.Id));
  // Exceptions on orders the customer read didn't load (older than its 10): they still need someone.
  const older = (c.exc?.groups || []).filter((g) => g.open && g.order?.id && !loaded.has(g.order.id));
  const loose = foldCases(cases.filter((x) => !x.order?.id || !loaded.has(x.order.id)));
  const pick = (s) => () => { chosen.order = s.order.Id; rerender(); };
  return h('aside', { class: 'tk-rail', 'aria-label': t('tracker.everythingElse') },
    h('section', h('h3', t('tracker.otherInFlight')),
      others.length ? h('ul', { class: 'tk-list' }, others.slice(0, 6).map((s) => h('li', h('button', { class: 'tk-pick', onclick: pick(s), title: t('tracker.showInTracker') },
        h('span', h('b', s.order.OrderNumber), h('span', { class: 'muted' }, where(s))), h('span', { class: `pill ${s.pill[0]}` }, s.pill[1])))))
        : h('p', { class: 'muted' }, t('tracker.none')),
      others.length > 6 ? h('p', { class: 'small' }, link(t('tracker.moreInFlight', { n: others.length - 6 }), hashOf.tab(c.id, 'orders'))) : null,
      lead && lead.order.Id !== pickOrder(states)?.order.Id ? h('p', { class: 'small' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); chosen.order = null; rerender(); } }, t('tracker.backToAttention'))) : null),
    older.length ? h('section', h('h3', t('tracker.olderExceptions')), h('ul', { class: 'tk-list' }, older.slice(0, 4).map((g) => h('li', h('a', { class: 'tk-pick', href: hashOf.order(c.id, g.order.id) },
      h('span', h('b', g.order.number || t('common.order')), h('span', { class: 'muted' }, t('tracker.failedAgo', { what: failed(g.category), when: ago(g.at) }))), g.count > 1 ? h('span', { class: 'count' }, `×${num(g.count)}`) : null)))),
      older.length > 4 ? h('p', { class: 'small' }, link(t('tracker.nMore', { n: older.length - 4 }), hashOf.tab(c.id, 'exceptions'))) : null) : null,
    h('section', h('h3', t('tracker.openCases')),
      loose.length ? h('ul', { class: 'tk-list' }, loose.slice(0, 4).map((x) => x.fold
        ? h('li', h('a', { class: 'tk-pick fold', href: hashOf.tab(c.id, 'cases'), title: t('tracker.allTheirCases') },
          h('span', h('b', x.subject), h('span', { class: 'muted' }, `${t('tracker.alike', { n: x.cases.length })}${x.owner ? ` · ${x.owner}` : ''}${x.oldest ? ` · ${t('tracker.oldest', { when: ago(x.oldest) })}` : ''}`)), h('span', { class: 'count' }, `×${num(x.cases.length)}`)))
        : h('li', h('a', { class: 'tk-pick', href: hashOf.record(c.id, 'Case', x.Id) },
          h('span', h('b', x.Subject || t('tracker.caseN', { number: x.CaseNumber })), h('span', { class: 'muted' }, `${t('tracker.caseN', { number: x.CaseNumber })} · ${ago(x.CreatedDate)}`)), h('span', { class: 'pill run' }, x.Status || t('tracker.open')))))) : h('p', { class: 'muted' }, t('tracker.noLooseCases')),
      loose.length > 4 ? h('p', { class: 'small' }, link(t('tracker.nMore', { n: loose.length - 4 }), hashOf.tab(c.id, 'cases'))) : null));
}

// ---------- who they are ----------
// What the identity bar above doesn't say: since when, their loyalty points and where they order, as badges by the heading.
// Then a card each for what they're worth (with spend by year), the last 12 months, returns and service. A card says in
// words what its figure doesn't (standing, why they return, how they get in touch), and is left out when its data isn't there.
const SAID = { chat: 'tracker.said.chat', messaging: 'tracker.said.message', email: 'tracker.said.email', call: 'tracker.said.call' };
function profile(c) {
  const a = c.svc.account, biz = a?.IsPersonAccount === false, first = biz ? a.Name : String(a?.Name || t('tracker.they')).split(' ')[0];
  const v = c.acct?.value, m = c.acct?.loyalty?.members?.[0], since = v?.first || a?.CreatedDate, points = m?.points?.[0]?.PointsBalance;
  const where = usual(c.svc.orders || []);
  const badges = [
    since ? [null, biz ? t('tracker.bizSince', { date: monthYear(since) }) : t('tracker.customerSince', { date: monthYear(since) })] : null,
    m ? ['tier', points ? t('tracker.memberPoints', { program: m.Program?.Name || t('tracker.loyalty'), points }) : t('tracker.member', { program: m.Program?.Name || t('tracker.loyalty') })] : null,
    where ? [null, where[0], where[1]] : null].filter(Boolean);
  const cards = c.err.acct ? [service(c)] : !c.acct ? [1, 2, 3, 4].map(() => h('div', { class: 'tk-stat' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line w60' }), h('div', { class: 'sk line' })))
    : [worth(c), lately(v), returned(c.acct.returns), service(c)];
  return h('section', { class: 'tk-who', 'aria-labelledby': 'tk-who' },
    h('div', { class: 'tk-who-hd' }, h('h2', { id: 'tk-who' }, t('tracker.about', { name: first })), badges.map(([k, label, tip]) => h('span', { class: ['badge', k], title: tip }, label))),
    c.err.acct ? h('p', { class: 'muted' }, t('tracker.valueUnavailable', { error: c.err.acct })) : null,
    h('div', { class: 'tk-stats' }, cards.filter(Boolean)));
}
// One card: what it's about, its figure (with a unit after it, smaller), then the rest.
const stat = (label, figure, unit, ...rest) => h('div', { class: 'tk-stat' }, h('h3', label), h('p', { class: 'n' }, figure, unit ? h('small', ` ${unit}`) : null), ...rest);

// Lifetime value, and spend by year as columns: this year's in the accent, the peak, the low and this year labelled.
function worth(c) {
  const v = c.acct.value, ys = c.years?.years || [];
  if (!v) return null;
  const tr = trend(ys), top = Math.max(1, ...ys.map((y) => y.amount)), now = ys.at(-1), few = ys.length <= 8;
  return stat(t('tracker.lifetimeValue'), money0(v.spend), null,
    h('p', v.orders ? t('tracker.ordersAverage', { n: v.orders, average: money0(v.aov) }) : t('tracker.noOrdersYet')),
    ys.length > 1 ? h('ul', { class: 'tk-cols', 'aria-label': t('tracker.spendByYear') }, ys.map((y, i) => {
      const so = y === now, label = tr?.marks.includes(y.year), yr = String(y.year), amt = money0(y.amount);
      return h('li', { class: y === now ? 'cur' : null, title: so ? t('tracker.yearTitleSoFar', { year: yr, amount: amt, n: y.orders }) : t('tracker.yearTitle', { year: yr, amount: amt, n: y.orders }) },
        h('span', { class: 'bar' }, label ? h('span', { 'aria-hidden': 'true' }, moneyShort(y.amount)) : null,
          h('i', { style: { height: `${Math.max(2, Math.round((y.amount / top) * 46))}px` } })),
        // Past eight years, only the first and this year are named under their columns.
        h('span', { 'aria-hidden': 'true' }, few || i === 0 || y === now ? y.year : '·'),
        h('span', { class: 'vh' }, so ? t('tracker.yearSpendSoFar', { year: yr, amount: amt }) : t('tracker.yearSpend', { year: yr, amount: amt })));
    })) : null,
    tr ? h('p', tr.say) : null);
}

// The last 12 months: spend, orders and the last one, and where that puts them among this year's shoppers.
function lately(v) {
  const n = v?.last12;
  if (!n) return null;
  const rk = v.rank?.spend, ahead = rk?.pos ? (rk.of - rk.pos) / Math.max(1, rk.of - 1) : null;
  return stat(t('tracker.last12'), money0(n.amount), null,
    h('p', n.n ? (v.last ? t('tracker.ordersLast', { n: n.n, when: ago(v.last) }) : t('tracker.orders', { n: n.n })) : (v.last ? t('tracker.noOrdersLast', { when: ago(v.last) }) : t('tracker.noOrdersAtAll'))),
    rk?.pos ? [h('div', { class: 'tk-rank', 'aria-hidden': 'true', title: t('tracker.aheadOf', { ahead: Math.max(0, rk.of - rk.pos), n: rk.of - 1 }) }, h('i', { style: { width: `${Math.round(ahead * 100)}%` } })),
      h('p', rk.pos <= 3 ? t('tracker.rankTop', { of: rk.of }) : t('tracker.rank', { rank: `#${num(rk.pos)}${rk.capped ? '+' : ''}`, of: rk.of }))] : null);
}

// Returns: the share of spend, how many, and their top reasons as bars.
function returned(r) {
  if (!r) return null;
  if (!r.n) return stat(t('common.returns'), t('common.none'), null, h('p', t('tracker.neverReturned')));
  const why = (r.reasons || []).slice(0, 3), most = Math.max(1, ...why.map((x) => x.n));
  return stat(t('common.returns'), r.rate != null ? pct(r.rate) : num(r.n), r.rate != null ? t('tracker.ofSpend') : t('tracker.returnUnit', { n: r.n }),
    h('p', why[0] ? t('tracker.returnsReason', { n: r.n, reason: why[0].key }) : t('tracker.returns', { n: r.n })),
    why.length > 1 ? h('ul', { class: 'tk-why', 'aria-label': t('tracker.whyReturn') }, why.map((x) => h('li', { title: t('tracker.returnedLines', { n: x.n }) },
      h('span', x.key), h('i', { style: { width: `${Math.max(2, Math.round((x.n / most) * 100))}%` } }), h('span', num(x.n))))) : null);
}

function subjectText(value) {
  const text = String(value);
  let end = text.length;
  while (end > 0 && (text[end - 1] === '.' || text[end - 1].trim() === '')) end--;
  return text.slice(0, end);
}

// Service: open cases, how they get in touch, and their last conversation.
function service(c) {
  const cases = c.acct?.cases, items = c.conv?.items || [], talk = items.find((x) => SAID[x.kind]), how = contact(items);
  if (!cases && !how) return null;
  return stat(t('tracker.service'), cases ? num(cases.open) : '—', t('tracker.openCaseUnit', { n: cases?.open }),
    how ? h('p', how) : null,
    // A chat's or a call's title is its channel ("Chat", "Inbound call"); only a real subject is worth quoting.
    talk ? h('p', talk.kind === 'email' && talk.title ? t('tracker.lastTalkSubject', { channel: t(SAID[talk.kind]), when: ago(talk.at), subject: subjectText(talk.title) }) : t('tracker.lastTalk', { channel: t(SAID[talk.kind]), when: ago(talk.at) })) : null,
    cases?.open ? h('p', { class: 'tk-go' }, link(t('tracker.seeCases'), hashOf.tab(c.id, 'cases'))) : null);
}
