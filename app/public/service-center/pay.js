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
// Take the payment: what an order is missing (its money, moneyState in om-rules.js), held on a card and added to the order as
// a new payment summary (pay.preview / pay.submit in om-actions-payments.js). The card is one already on the order or a new
// one; a new card's number and CVV go to the payment gateway's tokenizer and are cleared from the form once sent, whatever
// came of it. The same card step serves the order action here, the payment after an Edit or Swap that leaves money owed
// (change.js, exchange.js), and an exchange whose replacements cost more (exchange.js).
import { S, hooks, h, money, rerender, rowsTable, moneyRows, agreeBar, problem } from './ui.js';
import { t } from './i18n.js';
import { check, unconfirm, runPreview, runSubmit } from './panel-kit.js';
import { canSubmit, isFresh } from './submit-rule.js';
import { undoRequest } from './undo.js';

const blankCard = () => ({ holder: '', number: '', month: '', year: '', cvv: '' });
const ADDRESS = ['street', 'city', 'state', 'postalCode', 'country'];
const LABEL = { street: 'common.street', city: 'common.city', state: 'common.state', postalCode: 'common.postalCode', country: 'common.country' };
// The order's first ship-to, as a billing address.
const shipTo = (d) => { const g = d.groups?.[0] || {}; return { name: g.name ?? null, street: g.street ?? null, city: g.city ?? null, state: g.state ?? null, postalCode: g.postalCode ?? null, country: g.country ?? null }; };

// A payment's form: the order's first card on file, else a new card where the store can take one.
export function payForm(d) {
  const card = d.cards?.[0];
  return { use: card ? `card:${card.paymentSummaryId}` : d.payGateway ? 'new' : '', card: blankCard(), billSame: true, bill: Object.fromEntries(ADDRESS.map((k) => [k, ''])) };
}
// What the gate takes: the amount, and the card on file's payment summary or a new card with its billing address.
export function payRequest(f, d, amount, extra = {}) {
  const use = f.use?.startsWith('card:') ? { paymentSummaryId: f.use.slice(5) } : f.use === 'new' ? { card: { ...f.card }, billing: f.billSame ? shipTo(d) : { ...f.bill } } : null;
  return { op: 'pay.preview', orderSummaryId: d.order.Id, amount, use, ...extra };
}
export function payMissing(f, d) {
  if (!f?.use) return t('pay.chooseCard');
  if (f.use !== 'new') return null;
  if (![f.card.holder, f.card.number, f.card.month, f.card.year, f.card.cvv].every((v) => String(v ?? '').trim())) return t('pay.cardMissing');
  const b = f.billSame ? shipTo(d) : f.bill;
  return b.street && b.city && b.country ? null : t('pay.billingMissing');
}
// The card's number and CVV, gone from the form once they've been sent.
export function clearCard(f) { if (f?.card) Object.assign(f.card, { number: '', cvv: '' }); }
// Where a payment was taken: a card on file by its label, a new card by its last four digits.
export const onText = (on) => (on?.label ? on.label : on?.last4 ? t('pay.cardEnding', { last4: on.last4 }) : '—');

// The card step: the cards on the order, then a new card (where the store has a gateway), with its fields and billing address.
export function cardStep(c, d, f) {
  const choices = [...(d.cards || []).map((x) => [`card:${x.paymentSummaryId}`, t('pay.onFile', { label: x.label })]), ...(d.payGateway ? [['new', t('pay.newCard')]] : [])];
  const input = (key, value, label, set, { grow = false, ...attrs } = {}) => h('label', { class: ['fld', grow && 'grow'] }, h('span', label),
    h('input', { type: 'text', value: value ?? '', data: { key }, ...attrs, oninput: (e) => { set(e.target.value); unconfirm(); rerender(); } }));
  const digits = (v, max) => v.replace(/\D/g, '').slice(0, max);
  return h('fieldset', { class: 'pay-card' }, h('legend', t('pay.which')),
    choices.length ? choices.map(([v, label]) => h('label', { class: 'chk' }, h('input', { type: 'radio', name: 'pay-use', value: v, checked: f.use === v, data: { key: `pay-use:${v}` },
      onchange: () => { f.use = v; unconfirm(); rerender(); } }), ` ${label}`)) : h('p', { class: 'muted small' }, t('pay.noWay')),
    f.use === 'new' ? [
      h('div', { class: 'addr' }, input('pay:holder', f.card.holder, t('oobo.nameOnCard'), (v) => { f.card.holder = v; }, { grow: true, autocomplete: 'off' }),
        input('pay:number', f.card.number, t('oobo.cardNumber'), (v) => { f.card.number = v.replace(/[^\d ]/g, ''); }, { grow: true, inputmode: 'numeric', maxlength: '23', autocomplete: 'off' })),
      h('div', { class: 'addr' }, input('pay:month', f.card.month, t('oobo.mm'), (v) => { f.card.month = digits(v, 2); }, { inputmode: 'numeric', maxlength: '2', autocomplete: 'off' }),
        input('pay:year', f.card.year, t('oobo.yyyy'), (v) => { f.card.year = digits(v, 4); }, { inputmode: 'numeric', maxlength: '4', autocomplete: 'off' }),
        input('pay:cvv', f.card.cvv, t('oobo.cvv'), (v) => { f.card.cvv = digits(v, 4); }, { type: 'password', inputmode: 'numeric', maxlength: '4', autocomplete: 'off' })),
      check(t('oobo.billingSame'), f.billSame, (v) => { f.billSame = v; }),
      !f.billSame ? h('div', { class: 'addr' }, ADDRESS.map((k) => input(`pay:bill:${k}`, f.bill[k], t(LABEL[k]), (v) => { f.bill[k] = v; }))) : null,
      h('p', { class: 'muted small' }, t('pay.cardNote'))] : null);
}

// The panel's own preview (Order Management has none for a hold): the amount, the card, and when it's charged.
export const payRows = (raw) => [[t('pay.toTake'), h('b', money(raw?.preview?.amount ?? 0))], [t('pay.on'), onText(raw?.preview?.on)], [t('pay.when'), t('pay.whenText')]];

// ---------- after an Edit or Swap that leaves money owed, or an exchange's raise ----------
// The change went in first (the user's choice); its result then takes the payment, as its own small preview and submit
// (`p.pay`, beside the panel's own state). The amount is what the order is missing now, read again after the change (Order
// Management's `due` can leave out what the order's own total adds). A declined card offers another card, Undo the change
// (`p.pay.undo`: undo.js, through Edit's own preview and submit) and Later; Later leaves the order flagged.
// An exchange's raise (exchange-raise.js raisePay) passes `how = { due, what, later, request: (f) => body }`: the amount is
// exactly what the raise left owed (never the order's missing), the request is its own (raisepay.* on the exchange order),
// the step says `what`, and Later says `later` (a text, or a function of the amount), never to take the order's missing. A
// declined card offers another card and Later only: the reverse of a raise would be a lowering.
const owedNow = (d) => (d.money?.missing > 0.005 ? d.money.missing : 0);
export function payAfterActions(p, d, how = null) {
  const x = (p.pay ||= { f: payForm(d), preview: null, confirm: false, busy: false, error: null, declined: null, later: false, result: null, undo: null });
  const amount = how ? how.due : owedNow(d), request = () => (how ? how.request(x.f) : payRequest(x.f, d, amount)), reload = () => hooks.reloadOrder?.(d.order.Id);
  const current = () => S.panel === p && p.pay === x;
  // Undo the change, offered after a decline: an Edit's or Swap's only.
  const undo = how ? {} : {
    undoOpen() { x.undo = { request: undoRequest(p.sent, p.before, d), preview: null, confirm: false, busy: false, error: null, result: null }; rerender(); },
    undoClose() { x.undo = null; rerender(); },
    async undoPreview() { const u = x.undo; if (u?.request) await runPreview(u, u.request, { current: () => current() && x.undo === u }); },
    async undoSubmit() {
      const u = x.undo;
      if (!u?.request || !canSubmit(u, u.request)) return;
      await runSubmit(u, u.request, { done: async (r) => { u.result = r; await reload(); }, reload, unsureText: t('order.unsure') });
    },
  };
  return {
    amount, request,
    async preview() { if (payMissing(x.f, d)) return; x.declined = null; await runPreview(x, request(), { current }); },
    async take() {
      const b = request();
      if (!canSubmit(x, b) || payMissing(x.f, d)) return;
      await runSubmit(x, b, {
        done: async (r) => { x.result = r; x.preview = null; clearCard(x.f); await reload(); },
        failed: (e) => { x.preview = null; clearCard(x.f); x.declined = e?.declined ? { message: problem(e) } : null; },
        reload, unsureText: t('order.unsure') });
    },
    later() { x.later = true; x.preview = null; x.confirm = false; if (x.f) clearCard(x.f); rerender(); },
    retry() { x.declined = null; x.error = null; if (d.payGateway) x.f.use = 'new'; rerender(); },
    ...undo,
  };
}
// The step itself, under the change's result: drawn for the open panel (S.panel) while what the change left owed is missing,
// or, with `how`, while the raise's `due` is still to take.
export function payAfter(d, how = null) {
  const p = S.panel;
  if (!p?.result || !((how ? how.due : p.result.due) > 0.005)) return null;
  const a = payAfterActions(p, d, how), x = p.pay;
  if (x.result) return h('p', { class: 'good', role: 'status' }, t('pay.held', { amount: money(x.result.amount), on: onText(x.result.on) }));
  if (x.undo?.result) return h('p', { role: 'status' }, t('pay.undone', { number: d.order.OrderNumber }));
  if (!a.amount) return null; // paid since, or the order hasn't been read again yet
  if (x.later) {
    const later = !how ? t('pay.leftForLater', { amount: money(a.amount) }) : typeof how.later === 'function' ? how.later(a.amount) : how.later;
    return h('p', { class: 'note' }, later);
  }
  const title = h('h4', t('pay.afterTitle', { amount: money(a.amount) }));
  if (x.undo) {
    const u = x.undo, fresh = !!u.request && isFresh(u, u.request);
    return h('section', { class: 'pay-after' }, title, h('p', t('pay.undoWhat')),
      !u.request ? h('p', { class: 'muted small' }, t('pay.undoOff')) : null,
      fresh ? rowsTable(moneyRows('edit', u.preview.raw.preview, Number(d.order.GrandTotalAmount))) : null,
      u.error ? h('p', { class: 'err', role: 'alert' }, u.error) : null,
      h('div', { class: 'pv-foot' }, fresh
        ? agreeBar({ text: t('order.customerAgreed'), agreed: u.confirm, busy: u.busy, setAgreed: (on) => { u.confirm = on; rerender(); }, close: a.undoClose, preview: a.undoPreview, submit: a.undoSubmit, verb: t('pay.undoSubmit') })
        : [h('button', { class: 'ghost', onclick: a.undoClose }, t('common.close')), h('button', { disabled: !u.request || !!u.busy, onclick: a.undoPreview }, u.busy === 'preview' ? t('common.previewing') : t('common.preview'))]));
  }
  // A declined card: another card, or Later; and after an Edit or Swap, Undo the change.
  if (x.declined) {
    const canUndo = !how && !!undoRequest(p.sent, p.before, d);
    return h('section', { class: 'pay-after' }, title, h('p', { class: 'err', role: 'alert' }, x.declined.message),
      h('div', { class: 'pv-foot' }, h('button', { class: 'ghost', onclick: a.later }, t('pay.later')),
        how ? null : h('button', { class: 'ghost', disabled: !canUndo, onclick: a.undoOpen }, t('pay.undo')),
        h('button', { class: 'primary', onclick: a.retry }, t('pay.tryAnother'))),
      how || canUndo ? null : h('p', { class: 'muted small' }, t('pay.undoOff')));
  }
  const b = a.request(), need = payMissing(x.f, d), fresh = !need && isFresh(x, b);
  return h('section', { class: 'pay-after' }, title, h('p', how ? how.what : t('pay.afterWhat', { amount: money(a.amount) })), cardStep(null, d, x.f),
    fresh ? rowsTable(payRows(x.preview.raw)) : null,
    x.error ? h('p', { class: 'err', role: 'alert' }, x.error) : null,
    h('div', { class: 'pv-foot' }, fresh
      ? agreeBar({ text: t('order.customerAgreed'), agreed: x.confirm, busy: x.busy, setAgreed: (on) => { x.confirm = on; rerender(); }, close: a.later, preview: a.preview, submit: a.take, verb: t('pay.take', { amount: money(a.amount) }) })
      : [need ? h('span', { class: 'muted small' }, need) : null, h('button', { class: 'ghost', onclick: a.later }, t('pay.later')),
        h('button', { disabled: !!need || !!x.busy, onclick: a.preview }, x.busy === 'preview' ? t('common.previewing') : t('common.preview'))]));
}

export const PAY_PANELS = {
  // An order that's short (its money says what's missing), however it got there: an edit here or in Salesforce, a payment
  // left for later, a hold that expired.
  pay: {
    scope: 'order', get label() { return t('pay.label'); }, get verb() { return t('pay.verb'); }, can: (d) => !!d.can?.pay, get why() { return t('pay.why'); },
    get what() { return t('pay.what'); }, whenDue: true, get chooseLabel() { return t('pay.owedStep'); },
    init: payForm,
    request: (p, d) => payRequest(p.f, d, d.money?.missing ?? 0),
    missing: (p, d) => payMissing(p.f, d),
    controls: (c, d, p) => [cardStep(c, d, p.f)],
    // What the order costs, what's paid and held on it, and what's missing: the amount it takes.
    table: (d) => h('div', { class: 'card tablecard' }, rowsTable([[t('common.total'), money(d.money?.total ?? d.order.GrandTotalAmount)], [t('pay.paid'), money(d.money?.paid ?? 0)],
      [t('pay.heldNow'), money(d.money?.held ?? 0)], [t('pay.stillOwed'), h('b', money(d.money?.missing ?? 0))]])),
    previewTitle: () => t('pay.previewTitle'),
    money: (d, p, raw) => payRows(raw),
    afterError(p) { clearCard(p.f); },
    result: (r) => h('div', h('p', t('pay.held', { amount: money(r.amount), on: onText(r.on) }))),
  },
};
