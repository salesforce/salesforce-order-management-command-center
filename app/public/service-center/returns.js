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
// The order page's return panels, as the org's flows run them: Return (refund what they have now, the Return Item flow), Return
// order (an RMA for what they'll send back, RMA Return) and Receive (record what came back on a return order, and refund it,
// as the org's "return order closed" flow does). Each panel is a set of functions order.js calls (see PANELS there); the calls
// themselves are om-actions-returns.js.
import { h, money, num, pill, rowsTable, moneyRows, r2, rerender } from './ui.js';
import { field, itemCell, check, reasonPicker, reasonsOf, textField, intOr, estimate, estimateRows, refundRow, memoRow, creditRow } from './panel-kit.js';
import { t } from './i18n.js';
import { refundedAmount } from './money.js';
import { unitsOf, unitMax, picksOf, overUnits, goesWith, bundleTag, bundleNote, recUnits, recPicks, recWith } from './bundle-kit.js';
import { hashOf } from './routes.js';
import { dueLines } from '../shared/data/om-rules.js';

// A bundle is picked by its main line and sends all its lines (bundle-kit.js).
const picks = (d, qty) => picksOf(d, qty, 'returnable');
// Order Management's return actions take a change reason; a return order's own reason (its picklist) is used when it's one too.
export const changeReasonFor = (d, r) => { const rs = reasonsOf(d, 'return'); return rs.includes(r) ? r : rs.includes('Other') ? 'Other' : rs[0]; };
const over = (d, qty, field) => overUnits(d, qty, field, 'bundleKit.atMost.returned');

// The order's lines with a quantity column the agent fills in, next to how many each allows. A bundle is one row, its main
// line's, taking whole bundles, with what comes back with it (or why it can't) under it.
// `of` is the quantity the table offers ('returnable'); field() is panel-kit's input.
function qtyTable(d, p, { of, head, col, key, howMany, lead }) {
  const f = p.f, cols = 6;
  return h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
    h('thead', h('tr', [t('common.product'), t('common.status'), t('common.qty'), t('common.unitPrice'), head, col].map((x) => h('th', x)))),
    h('tbody', unitsOf(d).map((u) => {
      const l = u.kind === 'bundle' ? u.main : u.line, n = unitMax(d, u, of), b = u.kind === 'bundle' ? u.bundle : null;
      const row = h('tr', { class: n > 0 ? null : 'locked' },
        itemCell(l, [l.sku || l.code, l.returnInitiated ? t('returns.onReturnOrder', { n: l.returnInitiated }) : null].filter(Boolean).join(' · '), b ? [h('b', l.name), ' ', bundleTag(b)] : null),
        h('td', pill(l.status)), h('td', num(l.qty)), h('td', money(l.unitPrice)), h('td', num(n)),
        h('td', n > 0 ? field({ key: `${key}:${l.id}`, value: f.qty[l.id] ?? '', placeholder: '0', label: t(howMany, { name: l.name }), max: n, set: (v) => { f.qty[l.id] = v; } }) : h('span', { class: 'muted' }, '—')));
      return b ? [row, bundleNote(n > 0 ? goesWith(d, b, Math.max(1, Math.min(n, intOr(f.qty[l.id], 1))), of, lead) : b.why[of] || t('returns.nothingYet'), cols, !n)] : row;
    }))));
}
const allButton = (d, p, field, label) => h('button', { class: 'ghost', onclick: () => { for (const u of unitsOf(d)) { const n = unitMax(d, u, field); if (n > 0) p.f.qty[u.kind === 'bundle' ? u.main.id : u.line.id] = n; } p.confirm = false; rerender(); } }, label);

export const RETURN_PANELS = {
  return: {
    scope: 'order', get label() { return t('returns.return.label'); }, get verb() { return t('returns.return.verb'); }, can: (d) => d.can.return, get why() { return t('returns.return.why'); },
    get what() { return t('returns.return.what'); },
    init: () => ({ reason: '', qty: {}, shipping: false }),
    request: (p, d) => ({ op: 'return.preview', orderSummaryId: d.order.Id, reason: p.f.reason, shippingReduction: p.f.shipping, lines: picks(d, p.f.qty) }),
    missing: (p, d, b) => over(d, p.f.qty, 'returnable') || (!b.lines.length ? t('returns.return.chooseQty') : !p.f.reason ? t('returns.chooseReason') : null),
    controls: (c, d, p) => [reasonPicker('reason', p.f.reason, reasonsOf(d, 'return'), t('common.reason'), (v) => { p.f.reason = v; }), check(t('returns.refundDelivery'), p.f.shipping, (v) => { p.f.shipping = v; }), allButton(d, p, 'returnable', t('returns.return.everything'))],
    table: (d, p) => qtyTable(d, p, { of: 'returnable', head: t('returns.colCanReturn'), col: t('returns.return.colReturn'), key: 'rt', howMany: 'returns.return.howMany', lead: t('returns.return.returnsWithIt') }),
    money: (d, p, raw) => [...returnedRows(raw.preview, t('returns.refundToCustomer')), ...moneyRows('return', raw.preview, Number(d.order.GrandTotalAmount)).filter(([, , id]) => ['total', 'totalBy', 'newTotal'].includes(id))],
    result: (r, d) => h('div', h('p', t('returns.return.returnedOn', { number: d.order.OrderNumber })), rowsTable([[t('common.changeOrder'), r.changeOrderId || '—'], memoRow(r.creditMemo), creditRow(r.credit, r.where), refundRow(r.refund, refundedAmount('return', r))].filter(Boolean))),
  },

  rma: {
    scope: 'order', get label() { return t('common.returnOrder'); }, get verb() { return t('returns.rma.verb'); }, can: (d) => d.can.rma, get why() { return t('returns.rma.why'); },
    get what() { return t('returns.rma.what'); },
    init: () => ({ reason: '', note: '', qty: {}, shipping: false }),
    request: (p, d) => ({ op: 'rma.preview', orderSummaryId: d.order.Id, reason: p.f.reason, changeReason: changeReasonFor(d, p.f.reason), note: p.f.note.trim(), shippingReduction: p.f.shipping, lines: picks(d, p.f.qty) }),
    missing: (p, d, b) => over(d, p.f.qty, 'returnable') || (!b.lines.length ? t('returns.rma.chooseQty') : !p.f.reason ? t('returns.rma.chooseReason') : null),
    controls: (c, d, p) => [reasonPicker('reason', p.f.reason, d.returnReasons, t('returns.rma.returnReason'), (v) => { p.f.reason = v; }), check(t('returns.rma.refundDelivery'), p.f.shipping, (v) => { p.f.shipping = v; }),
      textField('note', p.f.note, t('returns.rma.noteOptional'), (v) => { p.f.note = v; }, { placeholder: t('returns.rma.notePlaceholder'), grow: true })],
    table: (d, p) => qtyTable(d, p, { of: 'returnable', head: t('returns.colCanReturn'), col: t('returns.rma.colComingBack'), key: 'rm', howMany: 'returns.rma.howMany', lead: t('returns.rma.comesBackWithIt') }),
    money: (d, p, raw) => returnedRows(raw.preview, t('returns.rma.onceReceived')),
    result: (r, d) => h('div', h('p', t('returns.rma.made')),
      rowsTable([[t('common.returnOrder'), r.returnOrderId ? h('a', { href: hashOf.record(d.order.AccountId, 'ReturnOrder', r.returnOrderId) }, t('returns.openIt')) : '—']])),
  },

  receive: {
    scope: 'ro', get label() { return t('returns.receive.label'); }, get verb() { return t('returns.receive.verb'); }, can: (d, ro) => !!ro?.receivable, get why() { return t('returns.receive.why'); },
    get what() { return t('returns.receive.what'); },
    init: () => ({ qty: {}, rej: {}, why: {} }),
    request(p, d, ro) {
      const f = p.f, due = dueLines(ro), got = received(d, ro, f), first = due.find((x) => got.has(x.id));
      return { op: 'receive.preview', returnOrderId: ro.id, orderSummaryId: d.order.Id, reason: changeReasonFor(d, first?.reason || 'Other'),
        // The delivery charge goes back with the receive that completes the return order, as the org's flow returns it.
        deliveryCharges: due.every((x) => (got.get(x.id)?.received || 0) >= x.expected) ? ro.lines.filter((x) => !x.done && /delivery/i.test(x.type || '')).map((x) => x.id) : [],
        lines: due.filter((x) => got.has(x.id)).map((x) => { const g = got.get(x.id);
          return { id: x.id, orderItemSummaryId: x.orderItemSummaryId, received: g.received, rejected: g.rejected, ...(g.rejected > 0 && { rejectReason: g.why || '' }) }; }) };
    },
    missing(p, d, b, ro) {
      for (const u of roUnits(d, ro)) if (u.kind === 'bundle' && intOr(p.f.qty[u.main.id], 0) > u.unit.units) return t('returns.receive.atMostBundle', { n: u.unit.units, name: u.bundle.name });
      if (!b.lines.length) return t('returns.receive.enterQty');
      for (const x of b.lines) {
        const l = ro.lines.find((y) => y.id === x.id);
        if (x.received > l.expected) return t('returns.receive.atMostLine', { n: l.expected, name: l.name });
        if (x.rejected > x.received) return t('returns.receive.moreRejected', { name: l.name });
        if (x.rejected && !x.rejectReason) return t('returns.receive.chooseWhy', { name: l.name });
      }
      return null;
    },
    controls: (c, d, p, ro) => [h('button', { class: 'ghost', onclick: () => { for (const u of roUnits(d, ro)) p.f.qty[u.kind === 'bundle' ? u.main.id : u.line.id] = u.kind === 'bundle' ? u.unit.units : u.line.expected; p.confirm = false; rerender(); } }, t('returns.receive.everything'))],
    // A bundle comes back whole: one row, by its main line, in whole bundles, what came back and what's rejected alike.
    table: (d, p, ro) => h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
      h('thead', h('tr', [t('common.product'), t('common.reason'), t('returns.receive.colExpected'), t('returns.receive.colCameBack'), t('returns.receive.colRejected'), t('returns.receive.colWhyRejected')].map((x) => h('th', x)))),
      h('tbody', roUnits(d, ro).map((u) => { const f = p.f, x = u.kind === 'bundle' ? u.main : u.line, rej = intOr(f.rej[x.id], 0), n = u.kind === 'bundle' ? u.unit.units : x.expected;
        const name = u.kind === 'bundle' ? u.bundle.name : x.name;
        const row = h('tr', itemCell(x, null, u.kind === 'bundle' ? [h('b', name), ' ', bundleTag(u.bundle)] : null), h('td', x.reason || '—'), h('td', num(n)),
          h('td', field({ key: `rv:${x.id}`, value: f.qty[x.id] ?? '', placeholder: '0', label: t('returns.receive.howManyBack', { name }), max: n, set: (v) => { f.qty[x.id] = v; } })),
          h('td', field({ key: `rj:${x.id}`, value: f.rej[x.id] ?? '', placeholder: '0', label: t('returns.receive.howManyRejected', { name }), max: n, set: (v) => { f.rej[x.id] = v; } })),
          h('td', rej > 0 ? reasonPicker(`why:${x.id}`, f.why[x.id] || '', d.rejectReasons, t('returns.receive.whyRejected', { name }), (v) => { f.why[x.id] = v; }) : h('span', { class: 'muted' }, '—')));
        return u.kind === 'bundle' ? [row, bundleNote(recWith(u, Math.max(1, Math.min(n, intOr(f.qty[x.id], 1))), expectedOf, t('returns.rma.comesBackWithIt')), 6)] : row; })))),
    money(d, p, raw, ro, b) {
      if (raw.nothingBack) return [[t('common.refund'), h('span', { class: 'muted' }, t('returns.receive.noneRejected'))]];
      if (raw.preview) return returnedRows(raw.preview, t('returns.refundToCustomer'));
      return estimateRows(estimate(d, b.lines.map((x) => [x.orderItemSummaryId, x.received - x.rejected])));
    },
    previewTitle: (raw) => (raw.preview ? t('returns.receive.previewFromOm') : raw.nothingBack ? t('returns.whatHappens') : t('returns.estimate')),
    result: (r) => h('div', h('p', t('returns.receive.received')), rowsTable([[t('common.changeOrder'), r.changeOrderId || h('span', { class: 'muted' }, t('returns.receive.noneAccepted'))], memoRow(r.creditMemo), creditRow(r.credit), refundRow(r.refund)].filter(Boolean))),
  },
};

// A return order's due lines (dueLines, om-rules.js) as units (a bundle once, in whole bundles), and what the panel's inputs say came back of each line.
const expectedOf = (x) => x.expected;
const roUnits = (d, ro) => recUnits(dueLines(ro), d.bundles, expectedOf);
function received(d, ro, f) {
  const out = new Map();
  for (const u of roUnits(d, ro)) {
    const x = u.kind === 'bundle' ? u.main : u.line, k = intOr(f.qty[x.id], 0), r = intOr(f.rej[x.id], 0);
    if (k <= 0) continue;
    if (u.kind === 'line') { out.set(x.id, { received: k, rejected: r, why: f.why[x.id] }); continue; }
    const rej = new Map(recPicks(u, r, expectedOf).map((y) => [y.line.id, y.quantity]));
    for (const y of recPicks(u, k, expectedOf)) out.set(y.line.id, { received: y.quantity, rejected: rej.get(y.line.id) || 0, why: f.why[x.id] });
  }
  return out;
}
// What a return gives back. A return is refunded through its credit memo, so Order Management reports it as refundable
// rather than as excess funds; failing both, it's what the order comes down by.
export const returnValue = (b) => (!b ? 0 : r2(b.refundable > 0 ? b.refundable : b.excess > 0 ? b.excess : Math.abs(b.grandTotal)));
function returnedRows(b, label) {
  if (!b) return [];
  return [[label, [h('b', { class: 'good' }, money(returnValue(b))), Math.abs(b.tax) >= 0.005 ? h('span', { class: 'muted' }, t('returns.inclTax', { amount: money(Math.abs(b.tax)) })) : null]]];
}
