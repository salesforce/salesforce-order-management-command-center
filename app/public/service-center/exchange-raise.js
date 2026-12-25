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
// Exchange, right after it's placed: the raise the customer agreed to (the request's `changes`, exchange-figures.js changesOf)
// goes on the exchange order, inside the same submit. The exchange order is placed at the store's prices, so the raise is
// sent as differences on that order's own lines: each replacement's line at its own quantity, its price up by what the agent
// typed over the store's, and its own tax lines brought up by what the tax went up. The gate's raise.submit (om-actions-
// returns.js) previews it, holds it to what was agreed, and submits it, in one call.
// The exchange stands whatever happens here: raiseAfter never throws, and a raise that doesn't land charges nothing more (the
// customer pays the store's prices). An exchange order a warehouse already has (its lines no longer editable, or Order
// Management saying they're "associated with a fulfillment order") is said as that, with nothing sent. A raise Salesforce
// didn't answer may or may not be on: it's said so, and nothing more is charged until someone checks the exchange order.
// A raise that lands and leaves money owed is then paid for on the result (raisePay, through pay.js payAfter): exactly what
// it left owed, on the exchange order.
import { h, j, act, money, r2, sleep, problem, unsure } from './ui.js';
import { t } from './i18n.js';
import { taxLinesTo, taxNameOf } from './panel-kit.js';
import { discountTax } from './edit-tax.js';
import { hashOf } from './routes.js';
import { payRequest } from './pay.js';

// The exchange order as the page reads it, or null: it may take a moment to read after it's placed, so up to 4 reads, 1.5 s
// apart.
export async function readOrder(id) {
  for (let i = 0; i < 4; i++) {
    if (i) await sleep(1500);
    try { const x = await j(`/api/cs/order/${id}`); if (x) return x; } catch { /* read again */ }
  }
  return null;
}

// The reason a change order on the exchange order goes with: Other where the order offers it, else its first. The rounding
// step (exchange.js) chooses with it too.
export const reasonOf = (x, d) => { const rs = x?.reasons?.length ? x.reasons : d?.reasons || []; return rs.includes('Other') ? 'Other' : rs[0]; };

// Apply the agreed increases to the exchange order's own price and non-discount tax lines.
function addLineRaise(l, c, name, lines, taxes, newTaxes) {
  const du = r2(c.unitPrice - c.fromUnit), dt = r2(c.tax - c.fromTax);
  if (du >= 0.005) {
    // The original line total can include a store promotion. Add exactly the agreed increase to that total.
    const lineAmount = r2(l.lineAmount + du * l.qty);
    lines.push({ id: l.id, quantity: l.qty, unitPrice: r2(l.unitPrice + du), lineAmount });
  }
  if (dt >= 0.005) {
    const own = (l.taxLines || []).filter((tl) => !discountTax(l, tl)), to = taxLinesTo({ ...l, taxLines: own }, r2(own.reduce((s, tl) => s + (tl.amount || 0), 0) + dt), name);
    taxes.push(...to.taxes); newTaxes.push(...to.newTaxes);
  }
}

// The raise as the gate takes it, from the exchange order as read (`x`), the agreed `changes`, the order it came from (`d`)
// and the exchange order's Id as the placing answered it (`exchangeOrderId`: the gate keeps the raise under that one, which
// the read may give in another form): { body }, or why it can't go: { warehouse: name } (a replacement's line isn't
// editable: a warehouse has it), or { missing: name } (no line of it on the exchange order). Each replacement's line is its
// main one (a bundle's parts aren't touched). A discount's own tax line stays as it is (edit-tax.js discountTax: tied to its
// discount, or a negative one on a line with discounts where the tie can't be read); a line with no tax line of its own gets
// a new one, with no rate.
export function raiseBody(x, changes, d, exchangeOrderId) {
  const ls = x.lines, lines = [], taxes = [], newTaxes = [], name = taxNameOf(x) || taxNameOf(d);
  const nameOf = (pid) => ls.find((l) => l.productId === pid)?.name || d?.lines?.find((l) => l.productId === pid)?.name || t('exchange.aProduct');
  for (const c of changes || []) {
    const l = ls.find((y) => y.productId === c.productId && !y.partOf && y.qty > 0);
    if (!l) return { missing: nameOf(c.productId) };
    if (!l.editable) return { warehouse: l.name || nameOf(c.productId) };
    addLineRaise(l, c, name, lines, taxes, newTaxes);
  }
  // The customer's tick on the exchange covers it, as it covers the rounding step.
  return { body: { op: 'raise.submit', exchangeOrderId, reason: reasonOf(x, d), ...(lines.length && { lines }), ...(taxes.length && { taxes }),
    ...(newTaxes.length && { newTaxes }), confirm: true } };
}

// The step after placing, for an exchange with changes (`b` is the request it was placed with): the result with `raiseDone`,
// { ok: true, amount, due } once the raise is on; { ok: false, warehouse: true, amount } when a warehouse has the
// replacements; { ok: false, unsure: true, amount } when Salesforce didn't answer the raise, so it may or may not be on (the
// gate won't send it again, and nothing is charged for it); { ok: false, amount, error } otherwise. It never throws.
// `seen.order` is the exchange order as it read it (null when it couldn't), for the rounding step after it to take instead of
// reading it again.
const WAREHOUSE = /associated with a fulfillment order/i;
export async function raiseAfter(r, d, b, seen = {}) {
  const amount = b?.raise;
  const didnt = (error) => ({ ...r, raiseDone: { ok: false, amount, error } });
  const atWarehouse = () => ({ ...r, raiseDone: { ok: false, warehouse: true, amount } });
  try {
    if (!r?.exchangeOrderId) return didnt(t('exchange.rounding.noOrder'));
    const x = seen.order = await readOrder(r.exchangeOrderId);
    if (!x) return didnt(t('exchangeRaise.unread'));
    const rb = raiseBody(x, b.changes, d, r.exchangeOrderId);
    if (Object.hasOwn(rb, 'warehouse')) return atWarehouse();
    if (Object.hasOwn(rb, 'missing')) return didnt(t('exchangeRaise.notFound', { name: rb.missing }));
    const { op: submit, confirm, ...inputs } = rb.body;
    const preview = await act({ op: 'raise.preview', ...inputs });
    let res;
    try {
      res = await act({ op: submit, ...inputs, confirm, ...(preview.approvalToken && { approvalToken: preview.approvalToken }) });
    } catch (e) {
      if (unsure(e)) return { ...r, raiseDone: { ok: false, unsure: true, amount } };
      throw e;
    }
    return { ...r, raiseDone: { ok: true, amount: res.raised, due: res.due } };
  } catch (e) {
    if (WAREHOUSE.test(e?.message || '')) return atWarehouse();
    let error;
    try { error = problem(e); } catch { error = e?.message || String(e); }
    return didnt(error);
  }
}

// What the result says about the raise: none without one. A raise that didn't go on (or may not have) links the exchange
// order's own page, never Edit on it: Edit's pay-after and Take the payment there hold what the whole exchange order is
// missing, not what the customer agreed to.
export function raiseRows(r, d) {
  const x = r?.raiseDone;
  if (!x) return [];
  const amount = money(x.amount), eo = r.exchangeOrderId;
  const open = () => (eo ? [' ', h('a', { href: hashOf.order(d.order.AccountId, eo) }, t('exchangeRaise.openIt'))] : null);
  const why = String(x.error ?? '').replace(/\.\s*$/, ''); // in parentheses, its own closing period would read ".)."
  return [[t('exchangeRaise.changes'), x.ok ? t('exchangeRaise.on', { amount })
    : x.warehouse ? h('span', { class: 'err-inline' }, t('exchangeRaise.atWarehouse', { amount }))
    : x.unsure ? [h('span', { class: 'err-inline' }, t('exchangeRaise.unsure', { amount })), open()]
    : [h('span', { class: 'err-inline' }, t('exchangeRaise.notOn', { amount, error: why })), open()]]];
}

// The raise's payment, for the result's Take the payment step (pay.js payAfter's `how`): null unless the raise is on and left
// something owed. The amount is exactly what the gate said it left owed (`due`, from what the exchange's preview told), not the
// exchange order's "missing". It's held on the exchange order (raisepay.*), on a card on either order or a new one. Later says
// the exchange order stays short for the changes, for its own Take the payment to take later.
export function raisePay(r, d) {
  const x = r?.raiseDone;
  if (!x?.ok || !(x.due > 0.005)) return null;
  const due = x.due, exchangeOrderId = r.exchangeOrderId;
  return { due, what: t('exchangeRaise.payWhat', { amount: money(due) }), later: t('exchangeRaise.later', { amount: money(due) }),
    request: (f) => ({ op: 'raisepay.preview', exchangeOrderId, amount: due, use: payRequest(f, d, due).use }) };
}
