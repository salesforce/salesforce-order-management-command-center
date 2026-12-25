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
// The work area for one customer: their orders, one order in full, and its in-screen actions, each a panel from PANELS:
// Edit, Cancel and Adjust (change.js), and the returns (returns.js), exchanges (exchange.js), fulfillment (fulfillment.js)
// and money (money.js) panels. Every action follows the same steps: choose lines and amounts, Preview (Order Management works
// out the money, or the panel says what will happen where it has no preview), confirm with the customer, Submit. Submit stays
// off until the latest preview matches the inputs exactly, so what's submitted is always what was previewed. The calls
// themselves are POST /api/cs/action (om-actions.js, or SomServiceActions in-org).
import { t, locale } from './i18n.js';
import { S, hooks, h, mount, j, shell, money, num, date, ago, title, pill, problem, r2, setCurrency, rowsTable, toast, byDate, handOff, handOffCard, review, reviewPart, agreeBar, loadRelated, dropRelated, rerender } from './ui.js';
import { refreshCustomer, conversations } from './customer.js';
import { loadHistory, dropHistory, renderHistory } from './history.js';
import { casesView, exceptionsView } from './records.js';
import { itemsCard, moneyCard, paidCard, shipCard, relatedTable, lineThumb } from './order-view.js';
import { select, check, reasonsOf, productSearch, loadStock, discardCart, runPreview, runSubmit } from './panel-kit.js';
import { isFresh, canSubmit } from './submit-rule.js';
import { WHERE_KINDS, MONEY_PANELS, settling, whereRequest, whereMissing, whereTotal, whereMoved, previewedBal, moneyBlock, moneyLines, whereControl } from './money.js';
import { PAY_PANELS } from './pay.js';
import { applyFill, nextPress } from './agent-fill.js';
import { CHANGE_PANELS } from './change.js';
import { customerAddresses, resolveShipRefs } from './ship-tos.js';
import { RETURN_PANELS } from './returns.js';
import { EXCHANGE_PANELS } from './exchange.js';
import { FULFILLMENT_PANELS } from './fulfillment.js';
import { linesTable, BIG } from './lines-table.js';
import { policyCheck, policyRule, POLICY_KINDS, POLICY_ACTIONS } from '../shared/data/om-rules.js';
import { hashOf } from './routes.js';
import { actionsOn, BAR_GROUPS } from './action-catalog.js';

// Every order action is a panel, from its area's file. Each is a set of functions (init, request, missing, controls, table,
// extras, money, block, after, result) taking the panel and the order, and its target when it works on one fulfillment order
// ('fo') or return order ('ro'), with its words (label, verb, what, why) and when it can be done (can).
// `whenDue` panels are left out of the action bar's "Not available" list: they only apply now and then (Finish a refund).
// `again` panels offer another of the same once one is done; `alwaysOpens` ones open their form even where `can` says no.
export const PANELS = { ...CHANGE_PANELS, ...RETURN_PANELS, ...EXCHANGE_PANELS, ...FULFILLMENT_PANELS, ...PAY_PANELS, ...MONEY_PANELS };
export const ACTIONS = Object.keys(PANELS);
const targetOf = (p, d) => { const x = PANELS[p?.kind]; return x?.scope === 'fo' ? (d.fulfillment || []).find((f) => f.id === p.target) || null : x?.scope === 'ro' ? (d.returns || []).find((r) => r.id === p.target) || null : null; };

// ---------- loading ----------
let oseq = 0;
export async function loadOrder(id, { keep = false } = {}) {
  const mine = ++oseq;
  if (!keep || S.order?.id !== id) S.order = { id, data: null, error: null };
  const order = S.order;
  const isCurrent = () => mine === oseq && S.order === order;
  hooks.render();
  try {
    const d = await j(`/api/cs/order/${id}`);
    if (!isCurrent()) return;
    order.data = settling(d); order.error = null; setCurrency(d.order?.CurrencyIsoCode);
    // Edit's new ship-tos take one of the customer's saved addresses by its reference: they're read as soon as an order that
    // Edit is open on opens, so Agentforce has the references (agent.js) before Edit is open.
    if (availableActions(order.data).order.includes('edit')) customerAddresses(S.cust);
    if (S.panel && !S.panel.f) initForm();
  } catch (e) { if (isCurrent()) order.error = problem(e); }
  if (isCurrent()) hooks.render();
}

// ---------- panels ----------
hooks.reloadOrder = (id) => loadOrder(id, { keep: true });
export function openPanel(kind, target = null) {
  if (!kind) return closePanel();
  if (S.panel?.kind === kind && S.panel.orderId === S.order?.id && S.panel.target === target) return;
  S.panel?.fill?.done(null);
  discardCart();
  if (S.order?.lv) Object.assign(S.order.lv, { show: 'all', page: 0, pages: {}, anchor: null }); // the search stays: find a line, then act on it
  S.panel = { kind, target, orderId: S.order?.id, f: null, preview: null, busy: false, error: null, result: null, confirm: false, cart: null, stock: null, fill: null, notes: null };
  if (nextFill) {
    const fill = nextFill; nextFill = null;
    if (fill.kind === kind && fill.target === target && fill.current()) S.panel.fill = fill;
    else fill.done(null);
  }
  if (S.order?.data) initForm();
}
export function closePanel() {
  nextFill?.done(null);
  S.panel?.fill?.done(null);
  discardCart(); S.panel = null;
}
function initForm() {
  const p = S.panel, x = PANELS[p.kind], d = S.order.data, tx = targetOf(p, d);
  p.f = x.scope !== 'order' && !tx ? {} : x.init(d, tx);
  if (WHERE_KINDS.has(p.kind)) p.f.where = { mode: 'back' }; // back to the payment methods, as Order Management splits it
  if (p.fill) takeFill(p);
}

// ---------- a change the agent filled in ----------
// Agentforce proposes values for a newly opened panel. The person runs Preview after reviewing them.
let nextFill = null;
export const FILL_TIMED_OUT = Symbol('fill timed out');
export function fillNext(kind, target, spec, id = null, current = () => true) {
  if (S.panel) return Promise.resolve(null);
  return new Promise((resolve) => {
    nextFill?.done(null);
    const fill = { kind, target, spec, id, current, done(result) {
      clearTimeout(timer);
      if (nextFill === fill) nextFill = null;
      if (S.panel?.fill === fill) S.panel.fill = null;
      resolve(result);
    } };
    const timer = setTimeout(() => fill.done(FILL_TIMED_OUT), 20000);
    nextFill = fill;
  });
}
const addressList = (addressBook) => addressBook && !addressBook.error ? addressBook.list || [] : null;

// A saved address may still be loading. Only complete the fill on the same panel and form.
function resolveFillAddresses(p, addressBook) {
  const f = p.f;
  if (!(f.newShips || []).some((ship) => ship.from) || addressList(addressBook)) return;
  if (addressBook) {
    resolveShipRefs(p, null);
    return;
  }
  customerAddresses(S.cust).then((result) => {
    if (S.panel !== p || p.f !== f) return;
    resolveShipRefs(p, addressList(result));
    rerender();
  });
}

function takeFill(p) {
  const fill = p.fill, d = S.order.data;
  p.fill = null;
  if (!fill) return;
  if (!fill.current()) return fill.done(null);
  const target = targetOf(p, d);
  if (PANELS[p.kind].scope !== 'order' && !target) return fill.done([t('order.notOnOrder')]);

  const addressBook = S.cust?.addr, f = p.f;
  const notes = applyFill(p.kind, f, fill.spec, d, target, { addresses: addressList(addressBook) });
  p.notes = notes.length ? notes : null;
  p.fillId = fill.id;
  if (p.kind === 'edit' && d.store?.id && f.newShips?.length) p.agentPricingPending = true;
  resolveFillAddresses(p, addressBook);
  // The panel searches the order's store. The person picks a result.
  if (f.pq) {
    const text = f.pq;
    f.pq = '';
    productSearch(p, d, text);
  }
  if (f.locationId) loadStock(d, p);
  fill.done(p.notes || []);
}

// The approval card under Agentforce's step (agent.js): the panel it filled in, as it stands. The rows are the panel's own preview,
// and confirm/submit are the panel's own: the same tick, and the same submit(), which sends only a preview that still matches
// the inputs, ticked. Null once that panel is closed or another took its place.
// Where the money goes, for the chat's approval card: the same lines the panel's block shows, so approving there shows them too.
export function moneyRowsFor(p, d, raw, tx, b) {
  const x = PANELS[p.kind];
  if (!WHERE_KINDS.has(p.kind) && !x.bal) return [];
  return moneyLines(d, p.kind, x.bal ? x.bal(d, p, raw, tx, b) : raw.preview, b.where).map(([label, text]) => [label, text || '']);
}
export function approval(fillId) {
  const p = S.panel, d = S.order?.data;
  if (!fillId || !p || p.fillId !== fillId || !d || p.orderId !== d.order.Id) return null;
  const x = PANELS[p.kind], tx = targetOf(p, d), base = { label: x.label, verb: x.verb, order: d.order.OrderNumber, error: p.error, busy: p.busy };
  if (p.result) return { ...base, done: true };
  if (!p.f || handOff(p.kind, d)) return { ...base, waiting: true };
  const b = request(p, d), need = missing(p, d, b), fresh = !need && isFresh(p, b), raw = fresh ? p.preview.raw : null;
  const blocked = raw && x.block ? x.block(d, p, raw, tx) : null;
  return { ...base, need, fresh, blocked, confirm: p.confirm, changed: !fresh && !!p.preview,
    title: fresh ? (x.previewTitle ? x.previewTitle(raw) : t('order.previewTitle')) : null,
    rows: fresh ? [...x.money(d, p, raw, tx, b), ...moneyRowsFor(p, d, raw, tx, b)] : [],
    setConfirm: (on) => { if (S.panel === p && fresh && !blocked) { p.confirm = !!on; rerender(); } },
    preview: () => { if (S.panel === p) preview(); },
    submit: () => { if (S.panel === p) submit(); } };
}

// What can be done to the order right now, as the action bar and the Shipping card's buttons offer it: on the order, on each
// fulfillment order and on each return order. Agentforce is told this, so it proposes only what the screen allows.
export function availableActions(d) {
  if (!d?.managed) return { order: [], fo: [], ro: [] };
  const on = (k, tx) => !!PANELS[k].can(d, tx) && !policyOff(k, d);
  const kinds = (scope) => ACTIONS.filter((k) => PANELS[k].scope === scope);
  return {
    order: kinds('order').filter((k) => on(k)),
    fo: (d.fulfillment || []).map((tx) => ({ t: tx, kinds: kinds('fo').filter((k) => on(k, tx)) })).filter((x) => x.kinds.length),
    ro: (d.returns || []).map((tx) => ({ t: tx, kinds: kinds('ro').filter((k) => on(k, tx)) })).filter((x) => x.kinds.length),
  };
}
export const panelScope = (k) => (PANELS[k] ? PANELS[k].scope : null);
// Why an action can't be done on this order: the order isn't Order Management's, a policy stops it, or there's nothing it can take.
export const panelWhy = (k, d) => (!d?.managed ? t('order.notManaged') : policyOff(k, d) || PANELS[k]?.why);

// ---------- the org's policies ----------
// The store's return, cancel and adjustment policies (POLICY_KINDS in om-rules.js) come with the order. One that blocks takes
// the action off the bar when the order is past it (a cancel's window, or every returnable line past the return window), or
// keeps Preview off when the inputs are (a line past it, or discounts over the limit, counting what agents took off before).
// One that warns says so in the panel, and the agent can go on. Edit's and Swap's lower quantities are a cancel too: a Block
// cancel policy keeps Edit's Preview off, and Swap's until the agent overrides it. The gate (om-actions.js) and, in-org, the
// relay check the same again before anything is sent. Policies the org has but this user can't read refuse what they'd govern, and say why.
// A bundle the page adds comes with the parts its catalog gave (bundleParts: its ProductRelatedComponent rows), so those are
// its real components, which never count against the discount policy; the gate reads the same from the catalog itself.
const componentsOf = (b) => [].concat(b?.add || []).flatMap((a) => (Array.isArray(a?.parts) ? a.parts.map((x) => ({ parentId: a.productId, childId: x?.productId })) : []));
const policyOf = (k, d, b = null) => policyCheck(k, b ? { ...d, components: componentsOf(b) } : d, b, { money });
export const policyOff = (k, d) => { const v = policyOf(k, d); return v?.block ? (v.hidden ? v.breach : `${v.breach} (${v.policy.name || POLICY_KINDS[v.kind].label})`) : null; };
// The order's actions a policy keeps off the bar that would be open without it, with why (the rule and how far past it the
// order is) and the policy's name, for Agentforce (agent.js): an item's quantities are Order Management's, before the policies.
export function policyBlocked(d) {
  if (!d?.managed) return [];
  return ACTIONS.filter((k) => PANELS[k].scope === 'order' && PANELS[k].can(d)).map((k) => ({ k, v: policyOf(k, d) })).filter((x) => x.v?.block)
    .map(({ k, v }) => ({ k, why: v.breach, policy: v.hidden ? null : v.policy.name || POLICY_KINDS[v.kind].label }));
}
function policyNote(p, d) {
  const v = POLICY_ACTIONS[p.kind] ? policyOf(p.kind, d, request(p, d)) : null;
  if (!v) return null;
  const label = POLICY_KINDS[v.kind].label;
  if (v.hidden) return h('div', { class: 'pn-banner warn policy', role: 'alert' }, h('b', `${t('order.policy.cantCheck', { label })} `), v.breach);
  // A breach says the rule itself, so it takes the rule's place. The policy's own name and description follow, quieter.
  const lead = v.breach ? [h('b', `${(v.block ? t('order.policy.notAllowed', { label: label.toLowerCase() }) : t('order.policy.outside', { label: label.toLowerCase() }))} `), v.breach, v.block ? '' : ` ${t('order.policy.goAhead')}`]
    : [h('b', `${label}: `), `${policyRule(v.policy, { money })}.`];
  const about = [v.policy.name, v.policy.description].filter(Boolean).join(' · ');
  // A swap past a Block cancel window goes ahead only when the agent ticks this (policyCheck's `overridable`). It's the
  // person's tick: Agentforce's fill never sets it.
  const override = v.overridable || v.overridden ? check(t('order.policy.override'), !!p.f?.overrideCancel, (on) => { p.f.overrideCancel = on; }) : null;
  return h('div', { class: v.breach ? 'pn-banner warn policy' : 'note policy', role: v.breach ? 'alert' : null },
    h('div', ...lead), about ? h('div', { class: 'muted small' }, about) : null, override);
}

// The panels whose lines each take a reason in Order Management, and the picklist each chooses from. A line given its own
// reason sends it; the rest take the panel's (om-actions.js checks both).
const LINE_REASONS = { cancel: (d) => reasonsOf(d, 'cancel'), adjust: (d) => reasonsOf(d, 'adjust'), return: (d) => reasonsOf(d, 'return'), rma: (d) => d.returnReasons, exchange: (d) => d.returnReasons };
// Where the money goes is part of the request (money.js), so changing it needs another preview.
function request(p, o) {
  const b = reasoned(p, o), w = WHERE_KINDS.has(p.kind) ? whereRequest(p, o) : null;
  return w ? { ...b, where: w } : b;
}
function reasoned(p, o) {
  const b = ownRequest(p, o);
  if (!p.f?.perLine || !LINE_REASONS[p.kind] || !Array.isArray(b?.lines)) return b;
  return { ...b, lines: b.lines.map((l) => (p.f.lineReason?.[l.id] ? { ...l, reason: p.f.lineReason[l.id] } : l)) };
}
// For the tests: what a panel would send, and why Preview would be off.
export const panelRequest = (p, o) => request(p, o);
export const panelMissing = (p, o, b) => missing(p, o, b);
// What the latest preview says the change moves, while it's for these inputs (null before): all of it, and the part that can
// go on as credit (a discount's excess funds beside its credit memo can't).
const movedBy = (p, o, b) => whereMoved(p.kind, previewedBal(p, b));
const creditableBy = (p, o, b) => whereTotal(p.kind, previewedBal(p, b));
const ownRequest = (p, o) => PANELS[p.kind].request(p, o, targetOf(p, o));
// Why Preview is off: the first thing still missing, in plain words, then a policy that blocks it. Null when the request is
// complete. Where the money goes is checked last, once the change itself is complete.
function missing(p, o, b) {
  const v = PANELS[p.kind].missing(p, o, b, targetOf(p, o));
  if (v) return v;
  const c = policyOf(p.kind, o, b);
  if (c?.block) return c.breach;
  return WHERE_KINDS.has(p.kind) ? whereMissing(o, p, movedBy(p, o, b), p.kind, creditableBy(p, o, b)) : null;
}

async function preview() {
  const p = S.panel, o = S.order.data, b = request(p, o);
  if (missing(p, o, b)) return;
  await runPreview(p, b, { current: () => S.panel === p });
}
async function submit() {
  const p = S.panel, o = S.order.data, b = request(p, o), x = PANELS[p.kind];
  if (!canSubmit(p, b) || missing(p, o, b) || x.block?.(o, p, p.preview.raw, targetOf(p, o))) return;
  const currentOrder = () => S.order?.id === o.order.Id;
  await runSubmit(p, b, {
    done: async (r) => {
      if (x.after) r = await x.after(r, o, b); // a follow-up the panel runs (it reports, never throws)
      p.result = b.where ? { ...r, where: b.where } : r; // what was asked for, for the result's credit type
      // A change that left money owed keeps what it sent and the order as it was, for Undo (pay.js, undo.js).
      if (r?.due > 0.005 && (p.kind === 'edit' || p.kind === 'swap')) Object.assign(p, { sent: b, before: o });
      p.preview = null; p.confirm = false; p.f = null;
      discardCart(p, o);
      toast(t('order.toastDone', { label: x.label, number: o.order.OrderNumber }));
      dropHistory(o.order.Id); // the timeline gets the change next time its source order is shown
      dropRelated(o.order.Id); // and so do the related records: a refund or credit memo may have been made
      if (!currentOrder()) return;
      await loadOrder(o.order.Id, { keep: true });
      refreshCustomer();
    },
    failed: (e) => x.afterError?.(p, e),
    reload: () => { if (currentOrder()) loadOrder(o.order.Id, { keep: true }); }, // not waited for, so the panel shows the failure at once
    unsureText: t('order.unsure'),
  });
}

// ---------- rendering ----------
// Everything of one kind for the customer (#/c/<id>/orders, /cases, /exceptions, /conversations), or one order.
// Their page (#/c/<id>, horizons.js) shows what's open and recent and links here for the rest.
const first = (c) => String(c.svc?.account?.Name || c.acct?.account?.Name || t('order.theirPage')).split(' ')[0];
const backTo = (c) => h('button', { class: 'ghost', onclick: () => hooks.go(hashOf.customer(c.id)) }, t('order.backTo', { name: first(c) }));
export function renderWork(el) {
  const c = S.cust;
  if (S.order) return mount(el, workspace(c));
  const os = c.svc?.orders, tab = S.tab || 'orders';
  const count = { orders: os?.length, cases: c.cases?.open, exceptions: c.exc?.groups ? c.exc.groups.filter((g) => g.open).length : null, conversations: c.conv?.items?.length };
  const label = { orders: t('common.orders'), cases: t('common.cases'), exceptions: t('common.exceptions'), conversations: t('order.conversations') };
  const badge = (k) => (count[k] == null ? null : h('span', { class: ['tab-n', ['cases', 'exceptions'].includes(k) && count[k] > 0 && 'hot'] }, num(count[k])));
  mount(el, h('section', { class: 'orders' },
    h('div', { class: 'sec-head' }, backTo(c),
      h('div', { class: 'tabs', role: 'tablist', 'aria-label': t('order.customerRecords') }, Object.keys(label).map((k) =>
        h('button', { role: 'tab', class: tab === k ? 'on' : null, 'aria-selected': String(tab === k), title: k === 'cases' ? t('order.openCasesCount') : k === 'exceptions' ? t('order.openExceptionsCount') : null,
          onclick: () => hooks.go(hashOf.tab(c.id, k)) }, label[k], badge(k))))),
    tab === 'cases' ? (c.err.cases ? h('div', { class: 'err' }, c.err.cases) : !c.cases ? skeleton() : [casesView(c, c.cases.cases), c.cases.truncated ? h('p', { class: 'muted small' }, t('order.newest50')) : null])
      : tab === 'exceptions' ? (c.err.exc ? h('div', { class: 'err' }, c.err.exc) : !c.exc ? skeleton() : exceptionsView(c, c.exc))
      : tab === 'conversations' ? conversations(c)
      : ordersList(c, os)));
}
const skeleton = () => [1, 2, 3].map(() => h('div', { class: 'ocard sk-card' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line' })));

// Newest first, under a heading per month, so an agent can find "the one from March" at a glance.
function ordersList(c, os) {
  if (c.err.svc) return h('div', { class: 'err' }, c.err.svc);
  if (!c.svc) return skeleton();
  if (os === null) return h('p', { class: 'muted' }, t('order.noSummaries'));
  if (!os.length) return h('div', { class: 'empty' }, h('p', t('order.noOrders')), h('button', { class: 'primary', onclick: () => hooks.go(hashOf.newOrder(c.id)) }, t('order.placeFirst')));
  const sorted = [...os].sort(byDate('OrderedDate', 'CreatedDate')), months = [];
  for (const o of sorted) {
    const d = new Date(o.OrderedDate || o.CreatedDate), k = `${d.getFullYear()}-${d.getMonth()}`;
    if (months.at(-1)?.k !== k) months.push({ k, label: d.toLocaleDateString(locale(), { month: 'long', year: 'numeric' }), list: [] });
    months.at(-1).list.push(o);
  }
  return [months.map((m) => h('div', { class: 'month' }, h('h2', { class: 'month-h' }, m.label, h('span', { class: 'muted' }, ` ${t('order.nOrders', { n: m.list.length })}`)),
    h('div', { class: 'ocards' }, m.list.map((o) => orderCard(c, o))))),
    os.length >= 10 ? h('p', { class: 'muted small' }, t('order.recent10')) : null];
}
// An order's money, as its card's tags: what's missing (or billed and not charged), and what's owed back (an open credit memo, or
// charged more than it costs). A refund on its way, or a money read that failed, has none.
function moneyTags(o) {
  const f = Object.fromEntries((o.money?.flags || []).map((x) => [x.kind, x.amount])), short = f.missing || f.uncollected, owed = r2((f.memo || 0) + (f.excess || 0));
  return [short ? h('span', { class: 'kind warn' }, t('order.tagMissing', { amount: money(short) })) : null, owed > 0.005 ? h('span', { class: 'kind' }, t('order.tagRefund', { amount: money(owed) })) : null].filter(Boolean);
}
function orderCard(c, o) {
  const items = o.items || [], first = items.slice(0, 3).map((i) => `${i.name}${i.ordered > 1 ? ` ×${num(i.ordered)}` : ''}`), cash = moneyTags(o);
  return h('button', { class: ['ocard', (o.exceptions?.length || cash.length) && 'flag'], onclick: () => hooks.go(hashOf.order(c.id, o.Id)) },
    h('div', { class: 'oc-top' }, h('span', { class: 'oc-date' }, date(o.OrderedDate || o.CreatedDate)), pill(o.Status), h('span', { class: 'oc-total' }, money(o.GrandTotalAmount))),
    h('div', { class: 'oc-sub' }, h('b', o.OrderNumber), h('span', { class: 'muted' }, ` · ${[o.SalesChannel?.SalesChannelName, o.shipTo?.method, o.shipTo?.city && t('order.shipToCity', { place: `${o.shipTo.city}${o.shipTo.state ? `, ${o.shipTo.state}` : ''}` })].filter(Boolean).join(' · ')}`)),
    items.length ? h('div', { class: 'oc-items' }, first.join(', '), items.length > 3 ? ` ${t('order.more', { n: items.length - 3 })}` : '') : null,
    o.exceptions?.length || cash.length ? h('div', { class: 'oc-flags' }, cash, (o.exceptions || []).map((x) => h('span', { class: 'kind warn' }, `${x.category}${x.count > 1 ? ` ×${num(x.count)}` : ''}`))) : null);
}

// How many things on the order need attention: open exceptions, open cases, and money to sort out (which counts once).
function openCount(d) {
  const exceptions = d.exceptions?.groups?.filter((x) => x.open).length || 0, cases = d.cases?.filter((x) => !x.IsClosed).length || 0;
  const owing = (d.money?.flags || []).some((x) => x.kind !== 'refunding') ? 1 : 0;
  return exceptions + cases + owing;
}
function wsHead(c, d, back) {
  const o = d.order;
  return h('div', { class: 'ws-head' }, back,
    h('div', { class: 'ws-title' }, h('h2', t('order.title', { number: o.OrderNumber })), pill(o.Status),
      h('span', { class: 'muted' }, [o.OrderedDate && t('order.placed', { date: date(o.OrderedDate) }), o.SalesChannel?.SalesChannelName, d.store?.name].filter(Boolean).join(' · '))));
}
function wsTabs(c, d, view) {
  const o = d.order, open = openCount(d);
  return h('div', { class: 'tabs', role: 'tablist', 'aria-label': t('order.orderView') }, [['details', t('common.details')], ['activity', t('order.activity')], ['timeline', t('order.timeline')]].map(([k, tx]) =>
    h('button', { role: 'tab', class: view === k ? 'on' : null, 'aria-selected': String(view === k), onclick: () => hooks.go(hashOf.order(c.id, o.Id, k)) }, tx,
      k === 'details' && open ? h('span', { class: 'tab-n hot', title: t('order.openOnOrder') }, num(open)) : null)));
}
// The order's items: a big order keeps the searchable table.
const itemsView = (c, d) => (d.lines.length > BIG ? h('div', linesTable(d, null)) : itemsCard(c, d));
// Reading the order: its items (pictures, each one's discounts and taxes), then its exceptions and cases, beside what
// they paid and where it ships.
function overview(c, d, head, views) {
  return h('section', { class: 'ws' }, head, views,
    actionBar(c, d, null),
    h('div', { class: 'ov-grid' },
      h('div', { class: 'ov-col' }, itemsView(c, d),
        d.exceptions?.groups?.length ? h('section', { class: 'card ov-recs' }, h('h3', t('order.exceptionsOnOrder'), d.exceptions.open ? h('span', { class: 'tab-n hot' }, num(d.exceptions.open)) : null), exceptionsView(c, d.exceptions, { order: false })) : null,
        d.cases?.length ? h('section', { class: 'card ov-recs' }, h('h3', t('order.casesOnOrder')), casesView(c, d.cases, { order: false })) : null),
      h('div', { class: 'ov-side' }, moneyCard(c, d, moneyAct(c, d)), paidCard(d), shipCard(c, d, foAct(c, d)))),
    relatedTable(c),
    changesCard(c, d));
}
// While an action is open, its panel takes the items' place; what they paid (with the estimate after it) and shipping stay.
function actionView(c, d, p, head, views) {
  const est = !p.result && p.f ? estimateFor(p, d, request(p, d)) : null;
  return h('section', { class: 'ws' }, head, views,
    actionBar(c, d, p),
    h('div', { class: 'ov-grid' },
      h('div', { class: 'ov-col' }, panel(c, d, p), p.result ? itemsView(c, d) : null),
      h('div', { class: 'ov-side' }, moneyCard(c, d, moneyAct(c, d)), paidCard(d, est?.after ? est : null), shipCard(c, d, foAct(c, d)))));
}
function workspace(c) {
  const so = S.order, back = backTo(c);
  if (so.error) return h('section', { class: 'ws' }, back, h('div', { class: 'err' }, so.error));
  if (!so.data) return h('section', { class: 'ws' }, back, h('div', { class: 'card' }, h('div', { class: 'sk line w40' }), h('div', { class: 'sk line' }), h('div', { class: 'sk line' })));
  const d = so.data, o = d.order, p = S.panel?.orderId === o.Id ? S.panel : null;
  const view = p ? 'details' : so.view || 'details';
  const head = wsHead(c, d, back), views = wsTabs(c, d, view);
  if (view !== 'details') { loadHistory(o.Id); return h('section', { class: 'ws' }, head, views, renderHistory(view, c.id)); }
  if (p) return actionView(c, d, p, head, views);
  loadRelated(o.Id);
  return overview(c, d, head, views);
}
const changesCard = (c, d) => (d.changes?.length ? h('section', { class: 'card hist' }, h('h3', t('order.recentChanges')), h('ul', d.changes.slice(0, 8).map((x) => h('li', h('a', { class: 'kind', href: hashOf.record(c.id, 'OrderItemSummaryChange', x.Id), title: t('order.openChange') }, title(x.ChangeType || t('order.change'))), ' ', x.Reason || '', ' ', h('span', { class: 'muted' }, ago(x.CreatedDate)))))) : null);

// What can be done to the order, grouped by when it applies; only what's possible is a button. The rest are one quiet line
// that opens to say why each can't be done.
// The groups are action-catalog.js's, each named by its words' key.
const GROUP_KEY = { change: 'order.change', fulfillment: 'common.fulfillment', afterDelivery: 'order.afterDelivery', money: 'order.money' };
export const BAR = BAR_GROUPS.map((g) => [GROUP_KEY[g], actionsOn(g)]);
function actionBar(c, d, p) {
  const base = hashOf.order(c.id, d.order.Id);
  const on = (k) => !!PANELS[k].can(d) && !!d.managed && !policyOff(k, d);
  const button = (k) => h('button', { class: ['act', p?.kind === k && 'on', handOff(k, d) && 'away'], title: handOff(k, d) ? `${PANELS[k].what} ${t('order.opensFullApp')}` : PANELS[k].what, 'aria-pressed': String(p?.kind === k),
    onclick: () => hooks.go(p?.kind === k ? base : hashOf.action(c.id, d.order.Id, k)) }, PANELS[k].label);
  const groups = BAR.map(([name, ks]) => [t(name), ks.filter(on)]).filter(([, ks]) => ks.length), off = BAR.flatMap(([, ks]) => ks).filter((k) => !on(k) && !PANELS[k].whenDue);
  return h('div', { class: 'actionbar', role: 'toolbar', 'aria-label': t('order.orderActions') },
    groups.map(([name, ks]) => h('div', { class: 'ab-group', role: 'group', 'aria-label': name }, h('span', { class: 'ab-label' }, name), ks.map(button))),
    !groups.length ? h('span', { class: 'muted small' }, !d.managed ? t('order.notManaged') : t('order.noMoreChanges'))
      : off.length ? h('details', { class: 'ab-off' }, h('summary', t('order.notAvailable', { list: off.map((k) => PANELS[k].label).join(', ') })),
        h('ul', off.map((k) => h('li', h('b', PANELS[k].label), ' ', panelWhy(k, d))))) : null);
}

// The Money card's fixes (order-view.js): the order action the bar opens for it (Take the payment, Finish a refund).
const moneyAct = (c, d) => (k) => (PANELS[k].can(d) && d.managed ? h('button', { class: 'tiny', onclick: () => hooks.go(hashOf.action(c.id, d.order.Id, k)) }, PANELS[k].label) : null);
// The buttons the Shipping card puts beside a fulfillment order or a return order (order-view.js): each opens its panel.
const foAct = (c, d) => (k, tx) => {
  const x = PANELS[k], on = d.managed && x.can(d, tx);
  return h('button', { class: 'ghost tiny', disabled: !on, title: on ? x.what : x.why, onclick: () => hooks.go(hashOf.action(c.id, d.order.Id, k, tx.id)) }, x.label);
};

// The open action's panel, the same layout for every action: its controls, its table, anything extra, then Preview and Submit.
function panel(c, d, p) {
  const x = PANELS[p.kind], close = h('button', { class: 'ghost', 'aria-label': t('common.close'), onclick: () => hooks.go(hashOf.order(c.id, d.order.Id)) }, '✕');
  // Inside Salesforce, the actions that need the Connect REST API open in the full app (ui.js handOff).
  if (handOff(p.kind, d)) return handOffCard(p.kind, x.label, hashOf.action(c.id, d.order.Id, p.kind), close);
  if (!p.f) return h('div', { class: 'card' }, h('div', { class: 'sk line' }));
  const off = !p.result && policyOff(p.kind, d);
  if (off) return stopCard(c, d, x.label, null, null, off);
  const tx = targetOf(p, d), sub = tx ? [tx.number, tx.location && t('order.from', { location: tx.location }), tx.status].filter(Boolean).join(' · ') : null;
  if (p.result) return doneCard(c, d, x.label, sub, close, x.result(p.result, d, tx), x.again ? () => { p.result = null; initForm(); rerender(); } : null);
  if (x.scope !== 'order' && !tx) return stopCard(c, d, x.label, sub, close, t('order.notOnOrderPick'));
  if (!x.alwaysOpens && (!x.can(d, tx) || !d.managed)) return stopCard(c, d, x.label, sub, close, !d.managed ? t('order.notManaged') : x.why);
  // A preview counts only while nothing is missing (a cart that changed since it was priced, say), so Submit can't show for it.
  // Its answer (`raw`, null until then) goes to the table too, for a figure only Order Management has (Exchange's Coming back).
  const b = request(p, d), need = missing(p, d, b), fresh = !need && isFresh(p, b), raw = fresh ? p.preview.raw : null, blocked = raw && x.block ? x.block(d, p, raw, tx) : null;
  // Where the money goes: its control in Details, its block under the preview (from the panel's own balances where it has them,
  // and the gate's choice where it changed it: a credit's store credit, with tax). An exchange shows the block but takes no
  // choice: the return pays for the replacements first.
  const where = WHERE_KINDS.has(p.kind), block = where || !!x.bal, details = [x.controls(c, d, p, tx), where ? whereControl(d, p, movedBy(p, d, b), p.kind) : null];
  return frame(c, d, p, { title: x.label, sub, what: x.what, choose: x.table(d, p, tx, raw), extras: x.extras ? x.extras(d, p, tx) : null, details, need, fresh, blocked,
    detailsFirst: x.detailsFirst || null, chooseLabel: x.chooseLabel || null, box: fresh ? [x.previewTitle ? x.previewTitle(raw) : t('order.previewTitle'), [reviewPart(null, rowsTable(x.money(d, p, raw, tx, b))),
      block ? moneyBlock(d, p.kind, x.bal ? x.bal(d, p, raw, tx, b) : raw.preview, raw.where || b.where) : null]] : null, verb: x.verb });
}

// What Agentforce couldn't fill in, left for the person (cleared once they change something and preview).
const agentNotes = (p) => (p.notes?.length ? h('div', { class: 'note agent-filled', role: 'status' }, h('b', `${t('order.agentFilled')} `), p.notes.join(' ')) : null);

// An action that's gone through: what Order Management did, then Done (and, where it makes sense, another of the same).
function doneCard(c, d, label, sub, close, body, again) {
  const back = () => hooks.go(hashOf.order(c.id, d.order.Id));
  return shell({ label: t('order.done', { label }), title: t('order.done', { label }), sub, close, tone: 'done', body: h('div', { role: 'status' }, body),
    foot: [h('span', { class: 'spacer' }), again ? h('button', { class: 'ghost', onclick: again }, t('order.makeAnother')) : null, h('button', { class: 'primary', onclick: back }, t('order.doneButton'))] });
}
// An action that can't go on, and why.
function stopCard(c, d, label, sub, close, why) {
  return shell({ label, title: label, sub, close, tone: 'stop', body: h('p', { class: 'pn-banner warn' }, why),
    foot: [h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: () => hooks.go(hashOf.order(c.id, d.order.Id)) }, t('common.close'))] });
}

// ---------- the frame every action shares ----------
// The same three parts, whatever the action: what it works on (its items, with quick picks such as "Cancel everything that
// can be" beside them), its details (reason, note, options, and a reason per line where Order Management takes one), and a
// footer with the estimate, Close and Preview. Once the preview from Order Management (or the panel's own, where it has
// none) matches the inputs, it's the last step, and the footer holds the customer's agreement, Preview again and Submit:
// Submit stays off until the latest preview matches the inputs. `box` is that step's [title, parts].
// `detailsFirst` (a label) puts the details first, for actions whose items depend on them (where it ships from, which item);
// `chooseLabel` renames the items step where it isn't a choice (Swap's shows what comes off and what goes on).
// In a panel Agentforce filled in, what to press next is ringed (nextPress()), as on the chat's approval card.
function frame(c, d, p, { title, sub = null, what, choose, extras, details, need, fresh, blocked = null, detailsFirst = null, chooseLabel = null, box, verb }) {
  const base = hashOf.order(c.id, d.order.Id), flat = [details].flat(3).filter(Boolean), close = () => hooks.go(base);
  const nx = p.fillId ? nextPress({ need, fresh, confirm: p.confirm, busy: p.busy, blocked }) : null, next = (k) => nx === k && 'agent-next';
  const quick = flat.filter((e) => e instanceof Element && e.tagName === 'BUTTON' && e.classList.contains('ghost') && !e.classList.contains('tiny'));
  const rest = flat.filter((e) => !quick.includes(e)), est = estimateFor(p, d, request(p, d));
  const chooseStep = [chooseLabel || t('order.chooseItems'), [quick.length ? h('div', { class: 'pn-quick' }, quick) : null, choose, extras]];
  const detailStep = [detailsFirst || t('common.details'), [h('div', { class: 'controls' }, rest), lineReasons(d, p)]];
  const steps = (detailsFirst ? [detailStep, chooseStep] : [chooseStep, detailStep]).filter(([, body]) => body.flat(3).some((e) => e && !(e instanceof Element && e.classList.contains('controls') && !e.childNodes.length)));
  if (fresh && box) steps.push([box[0], review(box[1], blocked)]);
  return h('section', { class: 'card panel', 'aria-label': title },
    h('div', { class: 'panel-head' }, h('div', h('h3', title, sub ? h('span', { class: 'muted' }, ` · ${sub}`) : null), h('p', { class: 'muted small' }, what)),
      h('button', { class: 'ghost', 'aria-label': t('common.close'), onclick: close }, '✕')),
    agentNotes(p),
    policyNote(p, d),
    steps.map(([label, body], i) => h('div', { class: 'pn-step' }, h('h4', { class: 'pn-h' }, h('span', { class: 'pn-n', 'aria-hidden': 'true' }, String(i + 1)), label), body)),
    h('div', { class: 'pv' },
      h('div', { class: 'pv-foot' }, fresh ? agreeBar({ text: t('order.customerAgreed'), agreed: p.confirm, blocked, busy: p.busy, setAgreed: (on) => { p.confirm = on; rerender(); }, close, preview, submit, verb, next }) : [
        h('div', { class: 'pv-est' }, est ? [h('b', est.text), est.money ? h('span', { class: 'muted small' }, t('order.estimate')) : null] : null,
          need ? h('span', { class: ['muted small', next('need')] }, need) : p.preview ? h('span', { class: 'warn small' }, t('order.changedSincePreview')) : null),
        h('button', { class: 'ghost', onclick: close }, t('common.close')),
        h('button', { class: ['primary', next('preview')], disabled: !!need || !!p.busy, onclick: preview }, p.busy === 'preview' ? t('common.previewing') : t('common.preview'))]),
      p.error ? h('div', { class: 'err', role: 'alert' }, p.error) : null));
}

// A reason for each line, where Order Management takes one: off until the agent asks, then one picker per chosen line.
function lineReasons(d, p) {
  const reasonsFrom = LINE_REASONS[p.kind], f = p.f;
  if (!reasonsFrom || !f) return null;
  const picked = (ownRequest(p, d)?.lines || []).map((x) => d.lines.find((l) => l.id === x.id)).filter(Boolean);
  return [check(t('order.differentReason'), !!f.perLine, (v) => { f.perLine = v; if (!v) f.lineReason = {}; }),
    f.perLine ? (picked.length ? h('ul', { class: 'pl-reasons' }, picked.map((l) => h('li', lineThumb(l, l.name), h('span', { class: 'pl-name' }, l.name),
      select(`lr:${l.id}`, f.lineReason?.[l.id] || '', [['', t('order.sameReason')], ...(reasonsFrom(d) || []).map((r) => [r, r])], t('order.reasonFor', { name: l.name }), (v) => { (f.lineReason ||= {})[l.id] = v; }))))
      : h('p', { class: 'muted small' }, t('order.chooseFirst'))) : null];
}

// What the footer says before Preview, from the order's own lines (each one's amount with tax, per unit). `after` is the
// order total once it's done, for What they paid, where the money moves at once (a cancel, a return, a discount).
function estimateFor(p, d, b) {
  const k = p.kind, lines = Array.isArray(b?.lines) ? b.lines : [], L = (id) => d.lines.find((l) => l.id === id), card = d.payments?.[0]?.Method;
  const gross = (l) => { const q = Number(l?.qty) || 0, tx = (l?.taxLines || []).reduce((s, x) => s + (Number(x.amount) || 0), 0); return q > 0 ? ((Number(l.adjusted ?? l.lineAmount) || 0) + tx) / q : Number(l?.unitPrice) || 0; };
  const count = lines.reduce((s, x) => s + (Number(x.quantity ?? x.received) || 0), 0), items = t('common.nItems', { n: count });
  const total = Number(d.order.GrandTotalAmount) || 0;
  if (!lines.length) return null;
  if (['cancel', 'return', 'rma'].includes(k)) {
    const v = r2(lines.reduce((s, x) => s + (Number(x.quantity) || 0) * gross(L(x.id)), 0));
    const back = { items, amount: money(v), card };
    return { money: true, text: card ? (k === 'rma' ? t('order.est.backToLater', back) : t('order.est.backTo', back)) : (k === 'rma' ? t('order.est.backLater', back) : t('order.est.back', back)),
      ...(k !== 'rma' && { after: r2(total - v), label: k === 'cancel' ? t('order.est.afterCancel') : t('order.est.afterReturn') }) };
  }
  if (k === 'exchange') return { text: t('order.est.comingBack', { items }) };
  if (k === 'adjust') {
    const v = r2(lines.reduce((s, x) => { const l = L(x.id), base = Number(l?.adjusted ?? l?.lineAmount) || 0; return s + (b.kind === 'percent' ? base * Math.min(Number(x.value) || 0, 100) / 100 : Number(x.value) || 0); }, 0));
    return { money: true, text: (b.kind === 'amount' && b.withTax ? t('order.est.offWithTax', { amount: money(v) }) : t('order.est.offBeforeTax', { amount: money(v) })), after: r2(total - v), label: t('order.est.afterDiscount') };
  }
  if (k === 'receive') return { text: t('order.est.received', { items }) };
  if (k === 'credit') return b.amount > 0 ? { money: true, text: t('order.est.credit', { amount: money(b.amount) }) } : null;
  if (['focancel', 'fovoid', 'fomove', 'focreate', 'reship', 'fofulfil'].includes(k)) return { text: items };
  return null;
}
