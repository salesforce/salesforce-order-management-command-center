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
// Where the money goes: the block every money-changing preview ends with, per payment method, in words the agent can read out,
// and the Where it goes control each of those panels has in its Details step. The choice goes to the gate as `where`
// (om-actions.js): payment credits against a credit memo, then refunds in the agent's order. With no choice, Order Management
// decides, as it always has. A payment method is only ever its own label (OrderPaymentSummary.Method or Type).
import { S, h, money, r2, rowsTable, recLink, rerender } from './ui.js';
import { t } from './i18n.js';
import { select, field, numOr, itemCell, reasonPicker, reasonsOf, textField, memoRow, refundRow, creditRow } from './panel-kit.js';
import { creditRoom, MONEY_SETTLE_MS } from '../shared/data/om-rules.js';

// The kinds where a credit can be offered: those that make a credit memo (a discount only when it touched shipped lines).
export const CREDIT_KINDS = new Set(['return', 'adjust', 'credit', 'settle', 'rma', 'exchange', 'receive']);
// The panels that get the control. A receive applies what its return order was given, and an exchange's return pays for its
// replacements first, so neither takes one.
export const WHERE_KINDS = new Set(['cancel', 'adjust', 'edit', 'swap', 'focancel', 'fovoid', 'return', 'rma', 'credit', 'settle']);
// Where the money is refunded through a credit memo; elsewhere it's the change's excess funds.
const MEMO_KINDS = new Set(['return', 'rma', 'exchange', 'receive', 'credit', 'settle']);
const n = (v) => Number(v) || 0;
const sum = (xs) => r2(xs.reduce((s, x) => s + x, 0));
const isCredit = (w) => w?.mode === 'credit' || w?.mode === 'split';
const typed = (w, id) => { const v = w?.amounts?.[id]; return v === '' || v == null ? null : numOr(v, null); };
// Finish a refund can put money on as credit only against a credit memo with no payment credit yet. `credited: null` means
// the payment credits couldn't be read: it counts as credited, so a retry never doubles a credit.
const pickedMemo = (d, p) => (d?.memos || []).find((m) => m.id === p?.f?.pick) || null;
const creditable = (d, p, kind) => kind !== 'settle' || pickedMemo(d, p)?.credited === false;

// The order's payment methods that can take money back, each with what's left to refund on it.
export const destinations = (d) => (d?.payments || []).map((x) => ({ id: x.Id, label: x.Method || x.Type || t('money.paymentMethod'),
  refundable: r2(x.AvailableToRefundAmount != null ? n(x.AvailableToRefundAmount) : n(x.CapturedAmount) - n(x.RefundedAmount)),
  card: /credit ?card|debit|visa|master|amex|american express|discover/i.test(`${x.Type || ''} ${x.Method || ''}`) })).filter((x) => x.refundable > 0.005);
// In the agent's order: the ones they moved first, then the rest as the order has them.
const ranked = (ds, w) => { const at = (x) => { const i = (w?.order || []).indexOf(x.id); return i < 0 ? Infinity : i; }; return ds.map((x, i) => [x, i]).sort(([a, i], [b, j]) => at(a) - at(b) || i - j).map(([x]) => x); };

// What a change moves, from its preview: refunded through a credit memo, or a discount's or a cancel's excess funds.
export function whereTotal(kind, b) {
  if (!b) return null;
  if (kind === 'settle') return r2(n(b.amount)); // the panel's own preview: the amount it finishes
  if (MEMO_KINDS.has(kind) || (kind === 'adjust' && b.refundable > 0)) return r2(b.refundable > 0 ? b.refundable : b.excess > 0 ? b.excess : Math.abs(n(b.grandTotal)));
  return r2(Math.max(0, n(b.excess)));
}
// A discount's excess funds beside its credit memo (the part before fulfillment): never credit, always refunded with it
// (om-actions.js settle). 0 elsewhere.
export const besideExcess = (kind, b) => ((kind === 'adjust' || kind === 'credit') && n(b?.refundable) > 0 && n(b?.excess) > 0.005 ? r2(n(b.excess)) : 0);
// Everything the change sends somewhere: what whereTotal says, and the excess beside a credit memo. Null before a preview.
export const whereMoved = (kind, b) => (b ? r2(whereTotal(kind, b) + besideExcess(kind, b)) : null);
// The latest preview's balances, while it's for the same change but for where the money goes (so the amounts can be checked
// against it before the next preview). Null when there's none.
export function previewedBal(p, b) {
  if (!p?.preview) return null;
  const strip = (x) => JSON.stringify({ ...x, where: undefined });
  try { return strip(JSON.parse(p.preview.key)) === strip(b) ? p.preview.raw?.preview || null : null; } catch { return null; }
}

// The agent's choice as the gate takes it, or null for the default (back to the payment methods, as Order Management splits it).
// Credits come first, spread over the payment methods in order; each refund then takes the amount typed for it, else what's
// left on its payment method. The gate shares the change's total out over them the same way (allocate).
export function whereRequest(p, d = null) {
  const w = p?.f?.where, ds = ranked(destinations(d), w);
  if (!w || !ds.length) return null;
  const custom = ds.some((x) => typed(w, x.id) != null) || ds.some((x, i) => x.id !== destinations(d)[i].id);
  if (!isCredit(w) && !custom) return null;
  const used = creditUse(w, ds), credits = ds.filter((x) => used[x.id]).map((x) => ({ paymentSummaryId: x.id, amount: used[x.id], creditType: w.creditType }));
  // Each refund carries its cap, what its payment method can still take back, so the gate never sends more than that.
  const refunds = w.mode === 'credit' ? [] : ds.map((x) => { const cap = r2(x.refundable - (used[x.id] || 0)); return { paymentSummaryId: x.id, amount: r2(typed(w, x.id) ?? cap), cap }; }).filter((x) => x.amount > 0.005 && x.cap > 0.005);
  return { ...(credits.length && { credits }), ...(refunds.length && { refunds }) };
}

// How much of the credit each payment method takes, in order, each up to what it can take back (a payment credit uses up
// refundable funds just as a refund does).
function creditUse(w, ds) {
  const used = {};
  if (!isCredit(w)) return used;
  let left = w.mode === 'credit' ? Infinity : r2(numOr(w.creditAmount, 0));
  for (const x of ds) { const a = r2(Math.min(x.refundable, left)); if (a > 0.005) { used[x.id] = a; left = r2(left - a); } }
  return used;
}

// What's still missing from the choice, in plain words; null when it's complete. `total` is what the latest preview says the
// change moves (null before there is one: then only what can be checked without it is); `memo` is the part of it that can go
// on as credit (a discount's excess funds beside its credit memo can't).
export function whereMissing(d, p, total, kind, memo = total) {
  const w = p?.f?.where, ds = ranked(destinations(d), w);
  if (!w) return null;
  if (isCredit(w)) {
    if (!creditable(d, p, kind)) return pickedMemo(d, p)?.credited === null ? t('money.missing.creditUnknown')
      : t('money.missing.creditHas');
    if (!CREDIT_KINDS.has(kind) || (kind === 'adjust' && total != null && !(p.preview?.raw?.preview?.refundable > 0))) return t('money.missing.needsMemo');
    if (!d?.creditTypes?.length) return t('money.missing.noCreditTypes');
    if (!ds.length) return t('money.missing.nothingLeft');
    if (!w.creditType) return t('money.missing.creditType');
    if (w.mode === 'split' && !(numOr(w.creditAmount, 0) > 0)) return t('money.missing.creditAmount');
    // Give a credit's store credit is before tax, as its amount is; the gate adds the tax (grossUp in om-actions.js).
    if (w.mode === 'split' && kind === 'credit' && numOr(w.creditAmount, 0) > numOr(p.f.amount, 0) + 0.005) return t('money.missing.creditAtMostBeforeTax', { max: money(numOr(p.f.amount, 0)) });
    if (w.mode === 'split' && memo != null && total != null && memo < total - 0.005 && numOr(w.creditAmount, 0) > memo + 0.005) return t('money.missing.creditAtMost', { max: money(memo), rest: money(total - memo) });
  }
  const used = creditUse(w, ds);
  for (const x of ds) {
    const a = typed(w, x.id), cap = r2(x.refundable - (used[x.id] || 0));
    if (a != null && a > cap + 0.005) return used[x.id] ? t('money.missing.takeAtMostAfter', { label: x.label, cap: money(cap), credit: money(used[x.id]) }) : t('money.missing.takeAtMost', { label: x.label, cap: money(cap) });
  }
  if (w.mode === 'credit' || total == null) return null;
  const x = w.mode === 'split' ? numOr(w.creditAmount, 0) : 0, before = kind === 'credit' ? numOr(p.f.amount, 0) : 0;
  const amounts = ds.map((y) => typed(w, y.id)).filter((a) => a != null), all = sum([before > 0 ? r2((Math.min(x, before) * (memo ?? total)) / before) : x, ...amounts]);
  const every = amounts.length === ds.length;
  if (all > total + 0.005 || (every && Math.abs(all - total) > 0.005)) return t('money.missing.addsUp', { all: money(all), total: money(total) });
  return null;
}

// What can be chosen: back to the payment methods, and, where a credit memo is made and the org has credit types, all or
// part as store credit. A discount offers credit once a preview has shown it touches shipped lines.
export function whereOptions(d, p, kind) {
  const ds = destinations(d);
  if (!ds.length) return [];
  const memo = kind !== 'adjust' || p?.preview?.raw?.preview?.refundable > 0 || isCredit(p?.f?.where);
  return [['back', ds.length > 1 ? t('money.backToMethods') : t('money.backTo', { label: ds[0].label })],
    ...(CREDIT_KINDS.has(kind) && creditable(d, p, kind) && d.creditTypes?.length && memo ? [['credit', t('money.allCredit')], ['split', t('money.partCredit')]] : [])];
}

// Why more is needed, per kind, and what to do about it. An exchange with the agent's changes over the store's prices (its
// balances' `raise`) takes what they add after it's placed.
const REQUIRED = { edit: 'money.required.edit', swap: 'money.required.swap', exchange: 'money.required.exchange' };
const requiredKey = (kind, b) => (kind === 'exchange' && n(b.raise) > 0 ? 'money.required.exchangeRaise' : REQUIRED[kind] || 'money.required.default');

// The block's rows, [label, text, tone]: what's refunded to which payment method, the hold released, what goes on as store
// credit, or how much more is needed. A lower total with nothing captured for it is a hold released (never charged), the
// rest is refunded; Order Management's excess funds, when its preview has them, are what's refunded.
export function moneyLines(d, kind, bal, where = null) {
  const pays = d?.payments || [], b = bal || {}, out = [];
  if (!pays.length) return [[t('money.line.noPayment'), t('money.line.noPaymentNote'), 'muted']];
  if (b.required > 0.005) out.push([t('money.line.costsMore', { amount: money(b.required) }), t(requiredKey(kind, b)), 'warn']);
  let back, released = 0;
  // A discount's excess funds beside its credit memo: they go back with the memo's refund, never as credit.
  const extra = besideExcess(kind, b);
  if (MEMO_KINDS.has(kind) || (kind === 'adjust' && b.refundable > 0)) back = whereTotal(kind, b);
  else {
    const drop = Math.max(0, n(b.grandTotal)), held = sum(pays.map((x) => Math.max(0, n(x.AuthorizationAmount) - n(x.CapturedAmount))));
    back = b.excess > 0 ? r2(b.excess) : r2(drop - Math.min(drop, held));
    released = r2(Math.min(Math.max(0, drop - back), held));
  }
  const ds = destinations(d), later = kind === 'rma' || kind === 'exchange';
  const backRow = (a, x) => [t('money.line.backTo', { amount: money(a), label: x.label }), x.card ? t(later ? 'money.line.cardTimeLater' : 'money.line.cardTime') : later ? t('money.line.onceReceived') : '', 'good'];
  const split = (a) => (ds.length === 1 ? backRow(a, ds[0]) : [t('money.line.back', { amount: money(a) }), t('money.line.splits'), 'good']);
  if (back + extra > 0.005) {
    if (!ds.length) out.push([t('money.line.toRefund', { amount: money(back + extra) }), t('money.line.toRefundNone'), 'warn']);
    else if (where) {
      // As the gate shares it out (allocate): credits from the credit memo's money only, then the refunds in order from what's
      // left of it plus the excess funds, the last up to what its payment method can still take.
      let left = back;
      const take = (x, cap = Infinity) => { const a = r2(Math.max(0, Math.min(x.amount, left, cap))); left = r2(left - a); return a; };
      const credited = {};
      for (const c of where.credits || []) { const a = take(c); credited[c.paymentSummaryId] = r2((credited[c.paymentSummaryId] || 0) + a); if (a > 0.005) out.push([t('money.line.asCredit', { amount: money(a), type: c.creditType }), t('money.line.onAccount'), 'good']); }
      left = r2(left + extra);
      const capOf = (x, y) => x.cap ?? (y ? r2(y.refundable - (credited[y.id] || 0)) : Infinity);
      const refunds = (where.refunds || []).map((x) => { const y = ds.find((z) => z.id === x.paymentSummaryId); return [y, take(x, capOf(x, y)), capOf(x, y)]; }).filter(([, a]) => a > 0.005);
      const last = refunds.at(-1);
      if (last && left > 0.005) { const more = r2(Math.max(0, Math.min(last[2] - last[1], left))); last[1] = r2(last[1] + more); left = r2(left - more); }
      for (const [x, a] of refunds) if (x) out.push(backRow(a, x));
      // With no refunds chosen, the excess funds go back Order Management's way; what's left of the memo is placed by it too.
      if (!refunds.length && extra > 0.005) { out.push(split(extra)); left = r2(left - extra); }
      if (left > 0.005) out.push([t('money.line.more', { amount: money(left) }), t('money.line.placesRest'), 'muted']);
    } else out.push(split(r2(back + extra)));
  }
  if (released > 0.005) {
    const holds = pays.filter((x) => n(x.AuthorizationAmount) - n(x.CapturedAmount) > 0.005);
    out.push([holds.length === 1 ? t('money.line.holdReleasedOn', { amount: money(released), label: holds[0].Method || holds[0].Type || t('money.line.thePaymentMethod') }) : t('money.line.holdsReleased', { amount: money(released) }), t('money.line.neverCharged'), 'muted']);
  }
  return out.length ? out : [[t('money.line.noMoney'), t('money.line.noMoneyNote'), 'muted']];
}

// The block itself, beside a preview's totals.
export const moneyBlock = (d, kind, bal, where = null) => h('div', { class: 'pv-part pv-where' }, h('h5', t('money.whereTheMoneyGoes')),
  rowsTable(moneyLines(d, kind, bal, where).map(([label, text, tone]) => [label, text ? h('span', { class: tone === 'warn' ? 'warn' : 'muted' }, text) : ''])),
  d?.payments?.length ? h('p', { class: 'muted small' }, t('money.estimateNote')) : null);

// The Where it goes control, for the panel's Details step. Each input drops the customer's agreement, as the others do.
export function whereControl(d, p, total, kind) {
  const w = (p.f.where ||= { mode: 'back' }), opts = whereOptions(d, p, kind), ds = ranked(destinations(d), w);
  if (!d.payments?.length) return h('p', { class: 'muted small' }, t('money.noPaymentChoose'));
  if (opts.length < 2 && ds.length < 2) return null;
  const out = [];
  if (opts.length > 1) out.push(h('label', { class: 'fld' }, h('span', t('money.where')), select('where', w.mode, opts, t('money.where'), (v) => { w.mode = v; })));
  if (isCredit(w)) {
    out.push(h('label', { class: 'fld' }, h('span', t('money.creditType')), select('wtype', w.creditType || '', [['', t('common.choose')], ...(d.creditTypes || []).map((ct) => [ct, ct])], t('money.creditType'), (v) => { w.creditType = v; })));
    // Give a credit's is before tax, as its amount is (the gate adds the tax); elsewhere it's of what the change moves.
    const pre = kind === 'credit';
    if (w.mode === 'split') out.push(h('label', { class: 'fld' }, h('span', pre ? t('money.asCreditBeforeTax') : t('money.asCredit')), field({ key: 'wamt', value: w.creditAmount ?? '', step: '0.01', placeholder: '0.00', label: pre ? t('money.amountCreditBeforeTax') : t('money.amountCredit'), set: (v) => { w.creditAmount = v; } })));
  }
  if (w.mode !== 'credit' && ds.length > 1) {
    const up = (i) => () => { const ids = ds.map((x) => x.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; w.order = ids; if (S.panel) S.panel.confirm = false; rerender(); };
    out.push(h('div', { class: 'fld grow wh-rank' }, h('span', isCredit(w) ? t('money.restBackOrder') : t('money.backToOrder')),
      h('ul', { class: 'pl-reasons' }, ds.map((x, i) => h('li',
        h('button', { type: 'button', class: 'ghost tiny', disabled: i === 0, 'aria-label': t('money.moveUp', { label: x.label }), onclick: up(i) }, '↑'),
        h('span', { class: 'pl-name' }, x.label, h('span', { class: 'muted small' }, t('money.upTo', { amount: money(x.refundable) }))),
        field({ key: `wa:${x.id}`, value: w.amounts?.[x.id] ?? '', step: '0.01', placeholder: t('money.auto'), label: t('money.amountBackTo', { label: x.label }), set: (v) => { (w.amounts ||= {})[x.id] = v; } })))),
      h('span', { class: 'muted small' }, total != null ? t('money.blankShareMoves', { total: money(total) }) : t('money.blankShare'))));
  }
  return out;
}

// What a submitted change refunded: what it moved (whereTotal: a credit memo's refundable, else the excess funds), less what
// went on as store credit. Null when it can't be known, or nothing is left, so a result never shows a credit as a refund.
export function refundedAmount(kind, r) {
  const moved = r?.balances ? whereTotal(kind, r.balances) : r?.refund?.excessFundsAmount ?? null;
  if (moved == null || !Number.isFinite(Number(moved))) return null;
  // A discount's excess funds beside its credit memo are refunded too; when the refund didn't name the memo (a credit took it
  // all, or the credit failed), they're all that was.
  const extra = r?.balances ? besideExcess(kind, r.balances) : 0;
  const back = extra > 0 && r.refund && !r.refund.creditMemoId ? extra : r2(Number(moved) + extra - (r.credit?.started ? n(r.credit.amount) : 0));
  return back > 0.005 ? back : null;
}
// Finish a refund's result headline: finished only when the credit and the refund both went.
export function settleHeadline(r, d) {
  const no = d.order.OrderNumber;
  if (r.credit?.started === false) return t('money.settle.creditFailed', { no });
  if (r.refund?.started === false) return t('money.settle.refundFailed', { no });
  return t('money.settle.finished', { amount: money(r.amount), no });
}

// ---------- Give a credit and Finish a refund (the order's Money group) ----------
// What's left on a line to give back as a credit (om-rules.js creditRoom): only a line with nothing left to ship takes one, as
// Order Management puts only the fulfilled part of an adjustment on the credit memo.
export const roomOf = creditRoom;
const shippedLines = (d) => (d.lines || []).filter((l) => roomOf(l) >= 0.01);
// The credit memos Order Management hasn't finished: a balance it didn't refund or put on as credit.
const openMemos = (d) => (d.memos || []).filter((m) => m.balance > 0.005);
// What the order was charged more than it costs, with no credit memo for it (moneyState's excess): refunded straight back.
// An overcharge Finish a refund sent back, by order: Ensure Refunds takes minutes, and until it lands the order still reads as
// charged too much. For that long the order shows it on its way (moneyState's refunding), with nothing to finish again.
const SENT_BACK = new Map();
export function settling(d) {
  const at = SENT_BACK.get(d?.order?.Id), m = d?.money;
  if (at == null || Date.now() - at >= MONEY_SETTLE_MS || !(m?.excess > 0.005)) return d;
  const memo = (d.memos || []).some((x) => x.balance > 0.005);
  return { ...d, excess: 0, money: { ...m, excess: 0, refunding: true, flags: m.flags.map((f) => (f.kind === 'excess' ? { kind: 'refunding', amount: f.amount } : f)) }, can: { ...d.can, settle: memo } };
}
const excessOf = (d) => (Number(d?.excess) > 0.005 ? Math.round(Number(d.excess) * 100) / 100 : 0);
const changeOf = (ids) => ids?.post || ids?.in || ids?.pre || null;

export const MONEY_PANELS = {
  // A goodwill credit is Discount Item underneath (om-actions-money.js): the amount shared over the shipped lines as one
  // adjustment after fulfillment, so Order Management makes a credit memo for it, and the money goes where the agent chose.
  credit: {
    scope: 'order', get label() { return t('money.credit.label'); }, get verb() { return t('money.credit.verb'); }, can: (d) => !!d.can?.credit, get why() { return t('money.credit.why'); },
    get what() { return t('money.credit.what'); },
    get detailsFirst() { return t('money.credit.detailsFirst'); }, get chooseLabel() { return t('money.credit.chooseLabel'); },
    init: () => ({ amount: '', reason: '', note: '' }),
    request: (p, d) => ({ op: 'credit.preview', orderSummaryId: d.order.Id, amount: numOr(p.f.amount, 0), reason: p.f.reason, note: p.f.note.trim(), lines: shippedLines(d).map((l) => ({ id: l.id, room: roomOf(l) })) }),
    missing(p, d, b) {
      if (!b.lines.length) return t('money.credit.nothingShipped');
      if (!(b.amount >= 0.01)) return t('money.credit.enterAmount');
      const room = sum(b.lines.map((l) => l.room)), paid = sum(destinations(d).map((x) => x.refundable));
      if (b.amount > room + 0.005) return t('money.credit.atMostRoom', { max: money(room) });
      if (d.payments?.length && b.amount > paid + 0.005) return paid > 0.005 ? t('money.credit.atMostPaid', { max: money(paid) }) : t('money.credit.nothingPaid');
      return p.f.reason ? null : t('money.chooseReason');
    },
    controls: (c, d, p) => [h('label', { class: 'fld' }, h('span', t('money.credit.amountBeforeTax')), field({ key: 'camt', value: p.f.amount, step: '0.01', placeholder: '0.00', label: t('money.credit.amountOf'), set: (v) => { p.f.amount = v; } })),
      reasonPicker('reason', p.f.reason, reasonsOf(d, 'adjust'), t('common.reason'), (v) => { p.f.reason = v; }),
      textField('note', p.f.note, t('money.credit.note'), (v) => { p.f.note = v; }, { placeholder: t('money.credit.notePlaceholder'), grow: true })],
    table: (d) => h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
      h('thead', h('tr', [t('common.product'), t('money.credit.shipped'), t('common.amount'), t('money.credit.canTake')].map((x) => h('th', x)))),
      h('tbody', shippedLines(d).map((l) => h('tr', itemCell(l, l.sku || l.code), h('td', t('money.credit.shippedOf', { done: Math.min(l.fulfilled - l.returned, l.qty), qty: l.qty })), h('td', money(l.adjusted ?? l.lineAmount)), h('td', money(roomOf(l)))))))),
    money(d, p, raw) {
      const b = raw.preview || {}, name = (id) => d.lines.find((l) => l.id === id)?.name || t('common.item');
      return [...(raw.spread || []).map((s) => [t('money.credit.off', { name: name(s.id) }), money(s.value)]),
        [t('money.credit.customerGets'), [h('b', { class: 'good' }, money(whereTotal('credit', b))), Math.abs(n(b.tax)) >= 0.005 ? h('span', { class: 'muted' }, t('money.credit.inclTax', { tax: money(Math.abs(n(b.tax))) })) : null]],
        [t('common.creditMemo'), h('span', { class: 'muted' }, t('money.credit.memoMade'))]];
    },
    // The amount is before tax, and the customer gets it with tax: that must fit in what they've paid and not had back.
    block(d, p, raw) {
      if (!d.payments?.length || !raw?.preview) return null;
      const gets = whereTotal('credit', raw.preview), paid = sum(destinations(d).map((x) => x.refundable));
      return gets > paid + 0.005 ? t('money.credit.block', { gets: money(gets), paid: money(paid) }) : null;
    },
    result: (r, d) => h('div', h('p', t('money.credit.done', { no: d.order.OrderNumber })),
      rowsTable([[t('common.changeOrder'), changeOf(r.changeOrderIds) || '—'], memoRow(r.creditMemo), creditRow(r.credit, r.where), refundRow(r.refund, refundedAmount('credit', r))].filter(Boolean))),
  },

  // Money Order Management owes but didn't send: a credit memo whose refund didn't start (or failed). The calls are Ensure
  // Payment Credit and Ensure Refunds; Order Management has no preview, so the panel shows its own.
  settle: {
    scope: 'order', get label() { return t('money.settle.label'); }, get verb() { return t('money.settle.verb'); }, can: (d) => !!d.can?.settle, get why() { return t('money.settle.why'); },
    get what() { return t('money.settle.what'); },
    whenDue: true, get chooseLabel() { return t('money.settle.chooseLabel'); },
    init: (d) => ({ pick: openMemos(d)[0]?.id || (excessOf(d) ? 'excess' : '') }),
    request(p, d) {
      if (p.f.pick === 'excess') return { op: 'settle.preview', orderSummaryId: d.order.Id, excess: excessOf(d), amount: excessOf(d), existingCredit: true };
      const m = openMemos(d).find((x) => x.id === p.f.pick);
      return { op: 'settle.preview', orderSummaryId: d.order.Id, creditMemoId: m?.id || null, amount: m?.balance ?? 0, existingCredit: m ? m.credited !== false : true };
    },
    missing: (p, d, b) => (b.creditMemoId || b.excess ? null : t('money.settle.chooseWhat')),
    controls(c, d, p) {
      if (p.f.pick === 'excess') return [h('p', { class: 'muted small' }, t('money.settle.excessNote'))];
      const m = pickedMemo(d, p);
      return m?.credited === null ? [h('p', { class: 'muted small' }, t('money.settle.creditsUnread'))]
        : m?.credited ? [h('p', { class: 'muted small' }, t('money.settle.alreadyCredit'))] : [];
    },
    table: (d, p) => h('div', { class: 'card tablecard' }, h('table', { class: 'lines' },
      h('thead', h('tr', ['', t('common.creditMemo'), t('common.total'), t('money.settle.leftToFinish'), t('money.settle.storeCredit')].map((x) => h('th', x)))),
      h('tbody', openMemos(d).map((m) => h('tr', { class: p.f.pick === m.id ? 'picked' : null },
        h('td', { class: 'tg' }, h('input', { type: 'radio', name: 'settle-pick', checked: p.f.pick === m.id, 'aria-label': t('money.settle.finish', { name: m.number || t('money.settle.thisCreditMemo') }),
          onchange: () => { p.f.pick = m.id; p.f.where = { mode: 'back' }; if (S.panel) S.panel.confirm = false; rerender(); } })),
        h('td', recLink('CreditMemo', m.id, m.number || t('common.creditMemo'))), h('td', money(m.total)), h('td', money(m.balance)),
        h('td', m.credited === false ? h('span', { class: 'muted' }, t('money.settle.noneYet')) : m.credited ? t('money.settle.alreadyMade') : h('span', { class: 'warn' }, t('money.settle.notKnown'))))),
        excessOf(d) ? h('tr', { class: p.f.pick === 'excess' ? 'picked' : null },
          h('td', { class: 'tg' }, h('input', { type: 'radio', name: 'settle-pick', checked: p.f.pick === 'excess', 'aria-label': t('money.settle.finishExcess'),
            onchange: () => { p.f.pick = 'excess'; p.f.where = { mode: 'back' }; if (S.panel) S.panel.confirm = false; rerender(); } })),
          h('td', t('money.settle.excessRow')), h('td', '—'), h('td', money(excessOf(d))), h('td', h('span', { class: 'muted' }, t('money.settle.refundOnly')))) : null))),
    previewTitle: () => t('money.settle.previewTitle'),
    money: (d, p, raw) => [p.f.pick === 'excess' ? [t('money.settle.excessRow'), money(excessOf(d))] : [t('common.creditMemo'), pickedMemo(d, p)?.number || '—'],
      [t('money.settle.toFinish'), h('b', { class: 'good' }, money(whereTotal('settle', raw.preview)))]],
    // The result names the credit memo it finished (the order is read again, and a finished memo is no longer on it). An
    // overcharge sent back is on its way for a few minutes (settling() below).
    after: (r, d, b) => { if (b?.excess != null && r?.submitted) SENT_BACK.set(d.order.Id, Date.now());
      return { ...r, creditMemo: { id: (d.memos || []).find((m) => m.id === b?.creditMemoId)?.number || b?.creditMemoId || null } }; },
    result: (r, d) => h('div', h('p', settleHeadline(r, d)),
      rowsTable([memoRow(r.creditMemo?.id ? r.creditMemo : null), creditRow(r.credit, r.where), refundRow(r.refund, refundedAmount('settle', { balances: { amount: r.amount }, credit: r.credit }))].filter(Boolean))),
  },
};
