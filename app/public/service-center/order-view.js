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
// The order page's read-only parts (order.js composes them): the items with their pictures and each one's discounts and taxes,
// what the customer paid (items, shipping and its discounts, tax by where it fell, the payment), where it ships (ship-to,
// fulfillment orders with their actions, shipments with tracking, returns), and every related record in one grouped table.
// Pictures come from Order Management's product details for the order's store and customer (GET /api/cs/picture/:id), as
// New order's do, else the one saved on the product (Product2.DisplayUrl). One call per product, cached for the visit.
import { S, hooks, h, j, act, money, num, pill, r2, date } from './ui.js';
import { t } from './i18n.js';
import { trackingUrl } from './track.js';
import { unitsOf, bundleTag } from './bundle-kit.js';
import { hashOf } from './routes.js';
import { actionsOn } from './action-catalog.js';

const sum = (xs, f) => r2(xs.reduce((s, x) => s + (Number(f(x)) || 0), 0));
const taxName = (tx) => (/adjust/i.test(tx.name || '') ? t('orderView.taxOnDiscount') : t('common.tax'));
// A line's status in words: Order Management's codes run together (PARTIALLYFULFILLED).
const STATUS = { ORDERED: 'orderView.status.ordered', ALLOCATED: 'orderView.status.allocated', PARTIALLYALLOCATED: 'orderView.status.partlyAllocated', FULFILLED: 'orderView.status.fulfilled',
  PARTIALLYFULFILLED: 'orderView.status.partlyFulfilled', CANCELED: 'orderView.status.cancelled', CANCELLED: 'orderView.status.cancelled', RETURNINITIATED: 'orderView.status.returnStarted',
  PARTIALLYRETURNED: 'orderView.status.partlyReturned', RETURNED: 'orderView.status.returned' };
export const lineStatus = (s) => { const k = STATUS[String(s || '').toUpperCase().replace(/[\s_]/g, '')]; return k ? t(k) : s || null; };
const rateOf = (tx) => (tx.rate != null ? ` ${Math.round(tx.rate * 1000) / 1000}%` : '');

// ---------- pictures ----------
// A line's picture is its details' (GET /api/cs/picture/:id), else the one saved on the product. One the details show by its
// own address that the product hasn't saved is saved once it has loaded (product.image), quietly: nothing on screen changes,
// and a save that fails is left for the next visit.
const PICS = new Map(); // `${store}|${productId}` → { image, alt, save } | 'loading' | null
const SAVED = new Set(); // products whose picture this visit has asked to save
const noThumb = () => h('span', { class: 'thumb none', 'aria-hidden': 'true' });
const thumb = (p, alt) => (p?.image ? h('img', { class: 'thumb', src: p.image, alt: p.alt || alt || '', loading: 'lazy', onerror: (e) => e.target.replaceWith(noThumb()), onload: p.save || null }) : noThumb());
// A product's picture from its own details (Agentforce's product lookup), with the same placeholder.
export const picture = (image, alt) => thumb(image ? { image } : null, alt);
function savePic(store, account, productId, image) {
  if (SAVED.has(productId)) return;
  SAVED.add(productId);
  act({ op: 'product.image', store, account, productId, image, confirm: true }).catch(() => null);
}
function loadPics(d, lines) {
  const store = d.store?.id, acct = S.cust?.id;
  if (!store || !acct) return;
  const want = [...new Set(lines.map((l) => l.productId).filter(Boolean))].filter((id) => !PICS.has(`${store}|${id}`)).slice(0, 20);
  for (const id of want) {
    const k = `${store}|${id}`;
    PICS.set(k, 'loading');
    j(`/api/cs/picture/${id}?store=${encodeURIComponent(store)}&account=${encodeURIComponent(acct)}`)
      .then((x) => { PICS.set(k, x?.image ? { image: x.image, alt: x.alt || null, save: x.from === 'details' && x.direct && !x.saved ? () => savePic(store, acct, id, x.image) : null } : null); })
      .catch(() => { PICS.set(k, null); })
      .finally(() => hooks.render());
  }
}
const picOf = (d, l) => { const p = PICS.get(`${d.store?.id}|${l.productId}`); return p && p !== 'loading' ? p : null; };
// A line's picture anywhere on the order page (the panels' tables too); loads the order's pictures if they aren't yet.
export function lineThumb(l, alt) {
  const d = S.order?.data;
  if (d && l?.productId) loadPics(d, d.lines);
  return thumb(d && l ? picOf(d, l) : null, alt || l?.name);
}

// ---------- one line's money: quantity × price, each discount, each tax, and the total with tax ----------
export function lineMoney(l) {
  const rows = [[`${num(l.qty || l.ordered || 1)} × ${money(l.unitPrice)}`, money(l.lineAmount)]];
  for (const a of l.adjustments || []) rows.push([a.name || a.cause || t('orderView.discount'), money(a.amount), 'off']);
  for (const tx of l.taxLines || []) rows.push([`${taxName(tx)}${rateOf(tx)}`, money(tx.amount), 'tax']);
  const tax = sum(l.taxLines || [], (tx) => tx.amount), net = l.adjusted ?? l.lineAmount;
  rows.push([t('orderView.totalWithTax'), money(r2((Number(net) || 0) + tax)), 'total']);
  return rows;
}
const moneyTable = (rows) => h('table', { class: 'lm' }, h('tbody', rows.map(([k, v, cls]) => h('tr', { class: cls || null }, h('td', k), h('td', v)))));

// What happened to a line, as tags.
function tags(l) {
  const tx = [];
  if (l.fulfilled) tx.push(['ok', t('orderView.shipped', { n: l.fulfilled })]);
  if (l.canceled) tx.push(['', t('orderView.cancelled', { n: l.canceled })]);
  if (l.returned) tx.push(['', t('orderView.returned', { n: l.returned })]);
  if (l.returnInitiated) tx.push(['run', t('orderView.beingReturned', { n: l.returnInitiated })]);
  // What's still ordered but on no fulfillment order (allocated counts what fulfillment orders have, shipped included).
  const unsent = (Number(l.qty) || 0) - (Number(l.allocated) || 0);
  if (l.allocated != null && unsent > 0) tx.push(['warn', t('orderView.notSent', { n: unsent })]);
  return tx.length ? h('div', { class: 'ov-tags' }, tx.map(([k, x]) => h('span', { class: `pill ${k}` }, x))) : null;
}

// ---------- the items ----------
// The Items card's rows: each line with its money, and a bundle (or a set, or an add-on) as its main line, then each part
// under it, then the bundle's total. A part whose price is in the bundle's ($0 on its own line) says so instead of showing
// $0.00 rows; a part with money of its own has the same breakdown every line has.
const withTax = (l) => (Number(l.adjusted ?? l.lineAmount) || 0) + sum(l.taxLines || [], (tx) => tx.amount);
export function itemRows(d) {
  const out = [];
  for (const u of unitsOf(d)) {
    if (u.kind === 'line') { out.push({ kind: 'line', line: u.line, money: lineMoney(u.line) }); continue; }
    out.push({ kind: 'line', line: u.main, money: lineMoney(u.main), bundle: u.bundle });
    for (const l of u.parts) {
      const part = u.bundle.parts.find((x) => x.id === l.id), included = !!part?.included && !((Number(l.adjusted ?? l.lineAmount) || 0) > 0);
      out.push({ kind: 'part', line: l, part, bundle: u.bundle, included, money: included ? null : lineMoney(l) });
    }
    out.push({ kind: 'kit', bundle: u.bundle, total: r2([u.main, ...u.parts].reduce((s, l) => s + withTax(l), 0)) });
  }
  return out;
}
export function itemsCard(c, d) {
  loadPics(d, d.lines);
  const line = (l, b) => h('li', { class: 'ov-line' },
    thumb(picOf(d, l), l.name),
    h('div', { class: 'ov-main' },
      h('span', h('a', { href: hashOf.record(c.id, 'OrderItemSummary', l.id) }, h('b', l.name)), b ? [' ', bundleTag(b)] : null),
      h('div', { class: 'muted small' }, [l.sku || l.code, t('orderView.each', { price: money(l.unitPrice) }), l.listPrice && l.listPrice > l.unitPrice ? t('orderView.list', { price: money(l.listPrice) }) : null].filter(Boolean).join(' · ')),
      tags(l), pill(lineStatus(l.status))),
    moneyTable(lineMoney(l)));
  const part = (r) => h('li', { class: 'ov-line ov-part' }, h('span'),
    h('div', { class: 'ov-main ov-tree' },
      h('div', { class: 'ov-pl' }, thumb(picOf(d, r.line), r.line.name),
        h('div', h('a', { href: hashOf.record(c.id, 'OrderItemSummary', r.line.id) }, r.line.name),
          h('span', { class: 'muted small' }, ` · ${r.part?.per == null ? t('orderView.perOrder', { n: r.line.qty }) : (r.bundle.role === 'Set' ? t('orderView.perSet', { n: r.part.per }) : t('orderView.perBundle', { n: r.part.per }))}`), tags(r.line)))),
    r.money ? moneyTable(r.money) : h('div', { class: 'ov-incl' }, (r.bundle.role === 'Set' ? t('orderView.includedInSet') : t('orderView.includedInBundle'))));
  const kit = (r) => h('li', { class: 'ov-line ov-kit' }, h('span'), h('span'), moneyTable([[(r.bundle.role === 'Set' ? t('orderView.setTotal') : t('orderView.bundleTotal')), money(r.total), 'total']]));
  return h('section', { class: 'card ov-items', 'aria-labelledby': 'ov-items' }, h('h3', { id: 'ov-items' }, t('common.items')),
    h('ul', { class: d.bundles?.length ? 'ov-list kits' : 'ov-list' }, itemRows(d).map((r) => (r.kind === 'part' ? part(r) : r.kind === 'kit' ? kit(r) : line(r.line, r.bundle)))));
}
// A fulfillment or return order's lines in words: each item ×quantity, and a bundle once, with its parts after it.
function foText(d, x, lines, qty) {
  const on = lines.filter((l) => qty(l) > 0), byOis = new Map(on.map((l) => [l.orderItemSummaryId, l]));
  const ois = on.map((l) => d.lines.find((y) => y.id === l.orderItemSummaryId)).filter(Boolean);
  const named = (l) => `${l.name} ×${num(qty(byOis.get(l.id) || {}))}`;
  return unitsOf(d, ois).map((u) => (u.kind === 'line' ? named(u.line)
    : t('orderView.namedWith', { main: named(u.main), parts: u.parts.filter((p) => byOis.has(p.id)).map((p) => `${num(qty(byOis.get(p.id)))} ${p.name}`).join(', ') }))).concat(on.filter((l) => !d.lines.some((y) => y.id === l.orderItemSummaryId)).map((l) => `${l.name} ×${num(qty(l))}`)).join(', ');
}

// ---------- money ----------
// What's missing on the order or owed back to the customer (its money: moneyState in om-rules.js), one row per finding: what
// it is, the amount, the numbers behind it, and its fix. `act(kind)` draws an order action's button as the bar opens it (Take
// the payment, Finish a refund); not collected opens its invoice's Collect the balance. Nothing to sort out draws nothing, and
// a failed read says so and flags nothing.
export function moneyCard(c, d, act) {
  const m = d.money, card = (...kids) => h('section', { class: 'card ov-money', 'aria-labelledby': 'ov-money' }, h('h3', { id: 'ov-money' }, t('moneyCard.title')), ...kids);
  if (!m) return d.moneyFailed ? card(h('p', { class: 'muted small' }, t('moneyCard.failed'))) : null;
  if (!m.flags?.length) return null;
  const row = (cls, what, amount, ...rest) => h('li', { class: ['mc-row', cls] }, h('div', { class: 'mc-what' }, h('b', what), h('span', money(amount))), ...rest);
  const says = (tx) => h('p', { class: 'small' }, tx);
  const ROW = {
    // An exchange order's return pays for part of it (m.exchange), so the payments and the return cover what isn't missing.
    missing: (f) => row('short', t('moneyCard.missing'), f.amount, says(m.exchange?.covers > 0.005
      ? t('moneyCard.missingSaysReturn', { total: money(m.total), covered: money(r2(m.paid + m.held)), number: m.exchange.number || t('common.returnOrder'), returned: money(m.exchange.covers) })
      : t('moneyCard.missingSays', { total: money(m.total), covered: money(r2(m.paid + m.held)) })),
      d.can?.pay ? act('pay') : says(t('moneyCard.payInStore'))),
    uncollected: (f) => row('short', t('moneyCard.missing'), f.amount, m.uncollected.map((v) => h('p', { class: 'small' }, t('moneyCard.notCharged', { amount: money(v.balance), number: v.number || t('common.invoice') }), ' ',
      h('a', { href: hashOf.record(c.id, 'Invoice', v.id, 'collect') }, t('recordActions.collect.label'))))),
    memo: (f) => row('owed', t('moneyCard.refund'), f.amount, says(t('moneyCard.memoSays', { amount: money(f.amount) })), d.can?.settle ? act('settle') : null),
    excess: (f) => row('owed', t('moneyCard.refund'), f.amount, says(t('moneyCard.excessSays', { paid: money(m.paid), amount: money(f.amount), total: money(m.total) })), d.can?.settle ? act('settle') : null),
    refunding: (f) => row('', t('moneyCard.refunding'), f.amount, says(t('moneyCard.refundingSays', { amount: money(f.amount) }))),
  };
  return card(h('ul', { class: 'mc-rows' }, m.flags.map((f) => ROW[f.kind]?.(f) ?? null)));
}

// ---------- what they paid ----------
// `est`: an open action's estimate (order.js), whose `after` is the total once it's done.
export function paidCard(d, est = null) {
  const o = d.order, ls = d.lines, cs = d.charges || [], pay = d.payments || [];
  const items = sum(ls, (l) => l.lineAmount), itemOff = ls.flatMap((l) => l.adjustments || []);
  const byName = new Map();
  for (const a of itemOff) byName.set(a.name || a.cause || t('orderView.discount'), r2((byName.get(a.name || a.cause || t('orderView.discount')) || 0) + (Number(a.amount) || 0)));
  const taxItems = sum(ls.flatMap((l) => l.taxLines || []), (tx) => tx.amount), taxShip = sum(cs.flatMap((x) => x.taxLines || []), (tx) => tx.amount);
  const rates = [...new Set([...ls, ...cs].flatMap((l) => l.taxLines || []).filter((tx) => tx.rate != null && !/adjust/i.test(tx.name || '')).map((tx) => tx.rate))];
  const p = (k) => sum(pay, (x) => x[k]), auth = p('AuthorizationAmount'), cap = p('CapturedAmount'), ref = p('RefundedAmount');
  const m = d.money, named = (x) => x.label || t('common.payment');
  const rows = [
    [t('common.items'), money(items)],
    ...[...byName].map(([k, v]) => [k, money(v), 'off sub']),
    ...cs.flatMap((x) => [[t('orderView.shippingNamed', { name: x.name || t('orderView.delivery') }), money(x.lineAmount)], ...(x.adjustments || []).map((a) => [a.name || a.cause || t('orderView.discount'), money(a.amount), 'off sub'])]),
    [rates.length === 1 ? t('orderView.taxAt', { rate: String(rates[0]) }) : t('common.tax'), money(r2(taxItems + taxShip))],
    cs.length ? [t('orderView.taxSplit', { items: money(taxItems), shipping: money(taxShip) }), '', 'sub'] : null,
    [t('common.total'), money(o.GrandTotalAmount), 'total'],
    est?.after != null ? [est.label || t('orderView.afterThis'), t('orderView.about', { amount: money(est.after) }), 'after'] : null,
    // Each card's part of it (the order's money), an exchange order's return, then what's still owed or to refund.
    ...(m ? [...m.methods.flatMap((x) => [x.paid > 0.005 || x.held <= 0.005 ? [t('orderView.paidOn', { label: named(x) }), money(x.paid), 'pay'] : null, x.held > 0.005 ? [t('orderView.heldOn', { label: named(x) }), money(x.held), 'pay'] : null]),
      m.exchange?.covers > 0.005 ? [t('orderView.paidByReturn', { number: m.exchange.number || t('common.returnOrder') }), money(m.exchange.covers), 'pay'] : null,
      m.missing > 0.005 ? [t('orderView.stillOwed'), money(m.missing), 'owed'] : null, m.memo + m.excess > 0.005 ? [t('orderView.toRefund'), money(r2(m.memo + m.excess)), 'owed'] : null] : [])].filter(Boolean);
  return h('section', { class: 'card ov-paid', 'aria-labelledby': 'ov-paid' }, h('h3', { id: 'ov-paid' }, t('orderView.whatTheyPaid')), moneyTable(rows),
    m ? null : pay.length ? h('p', { class: 'muted small ov-pay' }, [pay.map((x) => x.Method || x.Type).filter(Boolean).join(', '), t('orderView.authorized', { amount: money(auth) }), t('orderView.captured', { amount: money(cap) }),
      ref ? t('orderView.refunded', { amount: money(ref) }) : null, auth - cap > 0.005 ? t('orderView.toCapture', { amount: money(r2(auth - cap)) }) : null].filter(Boolean).join(' · ')) : h('p', { class: 'muted small' }, t('orderView.noPayment')));
}

// ---------- where it ships ----------
// `act(kind, target)` draws an action button from order.js's panels (cancel or move a fulfillment order, reship, receive).
// The actions on one fulfillment order or return order, by when they're offered; order-scope actions are order.js's BAR.
export const TARGET_ACTIONS = { foOpen: actionsOn('foOpen'), foClosed: actionsOn('foClosed'), ro: actionsOn('ro') }; // action-catalog.js
export function shipCard(c, d, act) {
  const shipments = (S.rel?.id === d.order.Id && S.rel.data?.related.find((l) => l.key === 'shipments')?.rows) || null;
  return h('section', { class: 'card ov-ship', 'aria-labelledby': 'ov-ship' }, h('h3', { id: 'ov-ship' }, t('common.shipping')),
    d.groups.map((g) => h('div', { class: 'ov-to' }, h('b', g.name || ''), h('div', [g.street, [g.city, g.state].filter(Boolean).join(', '), g.postalCode].filter(Boolean).join(', ')),
      g.method ? h('div', { class: 'muted small' }, g.method) : null)),
    (d.fulfillment || []).length ? h('ul', { class: 'ov-fos' }, d.fulfillment.map((f) => h('li',
      h('div', h('a', { href: hashOf.record(c.id, 'FulfillmentOrder', f.id) }, h('b', f.number || t('orderView.fulfillmentOrder'))), ' ', pill(f.status), f.reship ? h('span', { class: 'kind' }, t('orderView.reship')) : null,
        h('div', { class: 'muted small' }, [f.location && t('orderView.from', { location: f.location }), foText(d, f, f.lines, (x) => x.qty) || t('orderView.nothingLeft')].filter(Boolean).join(' · '))),
      h('div', { class: 'ov-acts' }, f.closed ? TARGET_ACTIONS.foClosed.map((k) => act(k, f)) : f.reship || /^(CANCELLED|REJECTED)$/.test(f.category) ? null : TARGET_ACTIONS.foOpen.map((k) => act(k, f)))))) : h('p', { class: 'muted small' }, t('orderView.notSentYet')),
    shipments?.length ? h('ul', { class: 'ov-boxes' }, shipments.map((s) => {
      const [carrier, tracking] = s.sub || [], url = trackingUrl({ carrier, tracking });
      return h('li', h('span', h('a', { href: hashOf.record(c.id, 'Shipment', s.open?.id || s.id) }, s.title || t('common.shipment')), ' ', carrier || '', ' ',
        tracking ? (url ? h('a', { href: url, target: '_blank', rel: 'noopener', title: t('orderView.opensTracking') }, `${tracking} ↗`) : tracking) : h('span', { class: 'muted' }, t('orderView.noTracking'))),
        h('span', pill(s.status), s.at ? h('span', { class: 'muted small' }, ` ${date(s.at)}`) : null));
    })) : shipments && (d.fulfillment || []).some((f) => f.closed) ? h('p', { class: 'muted small' }, t('orderView.noShipments')) : null,
    (d.returns || []).length ? [h('h4', t('orderView.comingBack')), h('ul', { class: 'ov-fos' }, d.returns.map((r) => h('li',
      h('div', h('a', { href: hashOf.record(c.id, 'ReturnOrder', r.id) }, h('b', r.number || t('common.returnOrder'))), ' ', pill(r.status),
        h('div', { class: 'muted small' }, foText(d, r, r.lines.filter((x) => x.orderItemSummaryId), (x) => x.expected))),
      h('div', { class: 'ov-acts' }, r.receivable ? TARGET_ACTIONS.ro.map((k) => act(k, r)) : null))))] : null);
}

// ---------- related records: one grouped table ----------
const GROUPS = [['money', ['paymentSummaries', 'authorizations', 'payments', 'invoices', 'creditMemos', 'refunds', 'paymentCredits']], ['fulfillment', ['fulfillment', 'shipments', 'returns']]];
const GROUP_NAME = { money: 'orderView.groupMoney', fulfillment: 'orderView.groupFulfillment', other: 'orderView.groupOther' };
const WHAT = { paymentSummaries: 'orderView.what.paymentMethod', authorizations: 'orderView.what.authorization', payments: 'common.payment', invoices: 'common.invoice', creditMemos: 'common.creditMemo',
  refunds: 'common.refund', paymentCredits: 'orderView.what.paymentCredit', fulfillment: 'orderView.fulfillmentOrder', shipments: 'common.shipment', returns: 'common.returnOrder' };
// Money nests each payment record (authorization, payment, refund) under the payment summary it belongs to (`parent`); records
// with no summary, or whose summary isn't listed, follow, then invoices, credit memos and payment credits (store credit).
const PAYMENT_KIDS = ['authorizations', 'payments', 'refunds'];
export function moneyRows(lists) {
  const of = (k) => lists.find((l) => l.key === k)?.rows || [], sums = of('paymentSummaries');
  const kids = PAYMENT_KIDS.flatMap((k) => of(k).map((row) => ({ key: k, row }))).sort((a, b) => String(a.row.at || '').localeCompare(String(b.row.at || '')));
  const ids = new Set(sums.map((x) => x.id).filter(Boolean)), out = [];
  for (const row of sums) { out.push({ key: 'paymentSummaries', row }); for (const k of kids) if (row.id && k.row.parent === row.id) out.push({ ...k, under: true }); }
  for (const k of kids) if (!ids.has(k.row.parent)) out.push(k);
  for (const k of ['invoices', 'creditMemos', 'paymentCredits']) for (const row of of(k)) out.push({ key: k, row });
  return out;
}
export function relatedTable(c) {
  const x = S.rel;
  if (!x || x.loading) return h('section', { class: 'card' }, h('h3', t('orderView.related')), h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' }));
  if (x.error) return h('section', { class: 'card' }, h('h3', t('orderView.related')), h('div', { class: 'err' }, t('orderView.cantLoadAround', { error: x.error })));
  const lists = x.data.related, cur = x.data.currency || undefined, known = new Set(GROUPS.flatMap(([, ks]) => ks));
  const rowsOf = (name, ks) => (name === 'money' ? moneyRows(lists.filter((l) => ks.includes(l.key)))
    : ks.flatMap((k) => (lists.find((l) => l.key === k)?.rows || []).map((row) => ({ key: k, row }))));
  const groups = [...GROUPS, ['other', lists.map((l) => l.key).filter((k) => !known.has(k))]].map(([name, ks]) => [name, rowsOf(name, ks), ks]);
  const failed = lists.filter((l) => l.error), none = lists.filter((l) => l.rows && !l.rows.length).map((l) => l.label.toLowerCase());
  if (!groups.some(([, rows]) => rows.length) && !failed.length) return none.length ? h('p', { class: 'muted small' }, t('orderView.noRelated', { list: none.join(', ') })) : null;
  const label = (k) => (WHAT[k] ? t(WHAT[k]) : null) || lists.find((l) => l.key === k)?.label || t('orderView.record');
  return h('section', { class: 'card tablecard ov-rel', 'aria-labelledby': 'ov-rel' }, h('h3', { id: 'ov-rel' }, t('orderView.related')),
    failed.map((l) => h('div', { class: 'err' }, t('orderView.cantLoad', { what: l.label.toLowerCase(), error: l.error }))),
    h('table', { class: 'lines' }, h('thead', h('tr', [t('orderView.record'), t('orderView.whatItIs'), t('common.status'), t('common.amount'), t('orderView.date')].map((tx, i) => h('th', { class: i > 2 ? 'r' : null }, tx)))),
      groups.filter(([, rows]) => rows.length).map(([name, rows]) => h('tbody', h('tr', { class: 'ov-group' }, h('th', { colspan: '5', scope: 'rowgroup' }, t(GROUP_NAME[name]))),
        rows.map(({ key, row, under }) => h('tr', { class: [under && 'under', key === 'paymentSummaries' && 'head'] },
          h('td', row.open ? h('a', { href: hashOf.record(c.id, row.open.obj, row.open.id) }, row.title || label(key)) : h('b', row.title || label(key))),
          h('td', { class: 'muted' }, [label(key), ...(row.sub || [])].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ')),
          h('td', pill(row.status)),
          h('td', { class: 'r' }, row.amount != null ? money(row.amount, row.cur || cur) : ''),
          h('td', { class: 'r muted' }, row.at ? date(row.at) : '')))))),
    none.length ? h('p', { class: 'muted small' }, t('orderView.none', { list: none.join(', ') })) : null);
}
