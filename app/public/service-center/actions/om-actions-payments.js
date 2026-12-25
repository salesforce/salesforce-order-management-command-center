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
// OM Service Console's payments: what an order is missing (moneyState in om-rules.js), taken on a card as a hold (a payment
// authorization) that Order Management charges when the item ships, as it does the rest of the order, and added to the order
// as a new order payment summary. The card is the order's own card on file, held again on its saved payment method, or a new
// one, whose details go to the payment gateway's tokenizer and nowhere else: the hold is placed on the token. Exchanges take
// the same hold inside their submit, and a raise after placing holds what it left owed on the exchange order (raisepay, both in
// om-actions-returns.js). This module imports nothing; it reaches the org only through the kit om-actions.js passes it (its
// checked send functions), and every call is on its allowlist.
const PAY = '/commerce/payments';

// The hold sequence, for any operation that takes a payment: check a card, tokenize it, hold an amount, add the hold to an
// order, release it. `scope` names the order (and, for an exchange, its cart and return order) so the relay inside
// Salesforce can hold each call to it (SomServicePayment.cls).
export function paymentKit(kit) {
  const { connect, fail, newKey, paymentFacts, checks: { anId, whole, words, money, address } } = kit;
  // The order's payment facts (paymentFacts in om-core-facts.js), read in the gate before anything is sent. A failed read
  // refuses, as the policy and bundle checks do.
  async function facts(os) {
    if (!paymentFacts) throw fail('Taking a payment isn’t set up here', 503);
    try { return await paymentFacts(os); } catch (e) {
      if (e?.code === 400) throw e;
      throw fail(`The order’s payments couldn’t be checked, so nothing was sent: ${e?.message || e}`, 503);
    }
  }
  // A card as checkoutPay and Take the payment both check it: digits (spaces and dashes dropped), Luhn, a security code, an
  // expiry that hasn't passed, a name.
  function card(c = {}) {
    const digits = String(c?.number || '').replace(/[\s-]/g, '');
    if (!/^\d{12,19}$/.test(digits) || !luhn(digits)) throw fail('Check the card number');
    if (!/^\d{3,4}$/.test(String(c?.cvv || ''))) throw fail('Check the security code');
    const now = new Date(), month = whole(c?.month, 'Expiry month', 1, 12), year = whole(c?.year, 'Expiry year', now.getFullYear(), now.getFullYear() + 20);
    if (year === now.getFullYear() && month < now.getMonth() + 1) throw fail('The card has expired');
    return { holder: words(c?.holder, 'Name on card', { max: 120 }), number: digits, cvv: String(c.cvv), month, year, last4: digits.slice(-4) };
  }
  // What the gateway answered, never with a card number in it (a message can echo what it was sent).
  const clean = (s) => String(s || '').replace(/\d[\d\s-]{10,}\d/g, '••••').trim();
  const code = (out) => out?.gatewayResponse?.salesforceResultCode ?? 'Success';
  const accepted = (out, id) => !!id && !out?.error && code(out) === 'Success';
  const reason = (out) => out?.gatewayResponse?.gatewayMessage || out?.error?.message || out?.gatewayResponse?.salesforceResultCode || '';
  // No hold was placed: the page offers another card. Only a definite answer is that: the gateway's decline, or Salesforce
  // refusing the call. Anything else may have held the card, so it's never offered again as it is (unsure):
  //   - no answer at all (a timeout, a dropped connection), a 408 or 429, a 5xx;
  //   - the relay's ACTION_FAILED (any Apex exception, a gateway that timed out included);
  //   - an answer the gateway didn't settle (Indeterminate, RequiresReview, SystemError).
  // The relay's own refusal (PAYMENT_REFUSED, nothing sent) is a refusal, not a decline: another card won't change it.
  const DEFINITE = new Set(['Decline', 'PermanentFail', 'ValidationError']);
  const declined = (why) => Object.assign(fail(clean(why) || 'The card wasn’t accepted', 402), { declined: true });
  const unsureOf = (e, what, status = null) => Object.assign(fail(`${clean(e?.message) || 'No answer came back'}. ${what}`, status >= 500 ? status : 502), { unsure: true, httpStatus: status });
  async function send(path, body, scope, { holds = false } = {}) {
    try { return await connect('POST', path, body, scope); } catch (e) {
      if (e?.code === 401 || e?.code === 403) throw e;
      const status = e?.httpStatus ?? (e?.code === 504 ? 504 : null), codes = e?.errorCodes || [];
      if (codes.includes('PAYMENT_REFUSED')) throw fail(clean(e.message), 422);
      // Tokenizing places no hold, so whatever went wrong there, another card is safe.
      if (!holds) { if (status == null || status >= 500) throw e; throw declined(e?.message); }
      if (status == null || status === 408 || status === 429 || status >= 500 || codes.includes('ACTION_FAILED'))
        throw unsureOf(e, 'The card may have been held: check the customer’s payments in Salesforce before taking it again.', status);
      throw declined(e?.message);
    }
  }
  async function hold({ scope, accountId, currency = null, amount, gatewayId, paymentMethodId = null, card: c = null, billing = null }) {
    const account = anId(accountId, 'account'), gateway = anId(gatewayId, 'payment gateway'), amt = money(amount, 'Amount');
    if (!(amt > 0)) throw fail('There’s nothing to take');
    if (!/^[A-Z]{3}$/.test(currency)) throw fail('The order’s currency couldn’t be verified');
    let method = paymentMethodId ? anId(paymentMethodId, 'payment method') : null, last4 = null;
    if (!method) {
      const k = card(c), bill = address(billing, 'Billing address');
      last4 = k.last4;
      const t = await send(`${PAY}/payment-methods`, { paymentGatewayId: gateway,
        cardPaymentMethod: { cardHolderName: k.holder, cardNumber: k.number, cvv: k.cvv, expiryMonth: k.month, expiryYear: k.year, accountId: account },
        address: { street: bill.street, city: bill.city, ...(bill.state && { state: bill.state }), ...(bill.postalCode && { postalCode: bill.postalCode }), country: bill.country } }, scope);
      if (!accepted(t, t?.paymentMethod?.id)) throw declined(reason(t));
      method = anId(t.paymentMethod.id, 'payment method');
    }
    const out = await send(`${PAY}/authorizations`, { amount: amt, currencyIsoCode: currency, accountId: account, effectiveDate: new Date().toISOString(),
      paymentGatewayId: gateway, paymentMethod: { id: method }, idempotencyKey: newKey() }, scope, { holds: true });
    const got = out?.paymentAuthorization?.id;
    if (!accepted(out, got)) {
      if (!got || DEFINITE.has(code(out)) || out?.error) throw declined(reason(out));
      // An authorization the gateway didn't settle: released, or named so it can be.
      const h = { authorizationId: anId(got, 'payment authorization'), amount: amt, accountId: account }, released = await release(h, scope);
      throw Object.assign(unsureOf({ message: `The gateway didn’t settle the hold (${clean(reason(out)) || code(out)})` },
        released ? `Hold ${h.authorizationId} was released.` : `Hold ${h.authorizationId} wasn’t released: release it in Salesforce before taking it again.`), { released });
    }
    return { authorizationId: anId(out.paymentAuthorization.id, 'payment authorization'), paymentMethodId: method, gatewayLogId: out.paymentGatewayLogs?.[0]?.id ?? null, last4, amount: amt, accountId: account };
  }
  // The hold, on the order: Order Management makes its payment summary from the authorization.
  async function attach(orderSummaryId, h, scope) {
    const out = await connect('POST', '/commerce/order-management/order-payment-summaries', { orderSummaryId: anId(orderSummaryId, 'order'), paymentAuthorizationId: h.authorizationId }, scope);
    if (!out?.orderPaymentSummaryId) throw fail('Order Management made no payment summary for the hold', 422);
    return out.orderPaymentSummaryId;
  }
  // A hold that didn't make it onto anything is released. It never throws: whether it worked is the answer.
  async function release(h, scope) {
    try {
      await connect('POST', `${PAY}/authorizations/${h.authorizationId}/reversals`, { amount: h.amount, accountId: h.accountId, effectiveDate: new Date().toISOString(), idempotencyKey: newKey() }, scope);
      return true;
    } catch { return false; }
  }
  // A hold on an order, as Take the payment and a raise's payment take it: held on the card `c` (method()), then added to the
  // order `os`. A hold that can't be added is released; if it can't be, it's named and never offered another card (unsure).
  // `f` is the payment facts of the order whose customer and currency it's held for.
  async function holdOn({ os, scope, f, amount, c }) {
    const h = await hold({ scope, accountId: f.accountId, currency: f.currency, amount, gatewayId: c.gatewayId, paymentMethodId: c.paymentMethodId, card: c.card, billing: c.billing });
    let paymentSummaryId;
    try { paymentSummaryId = await attach(os, h, scope); } catch (e) {
      const released = await release(h, scope);
      throw Object.assign(fail(`The card was held, but the hold wasn’t added to the order (${e?.message || e}). ${released ? 'The hold was released.' : `Hold ${h.authorizationId} wasn’t released: release it in Salesforce.`}`, 502),
        { declined: released, released, ...(!released && { unsure: true }) });
    }
    return { amount, paymentSummaryId, authorizationId: h.authorizationId, on: c.on };
  }
  // Which card a payment is taken on: one of the order's cards on file (by its payment summary), through that card's own
  // gateway, or a new card, through the store's. `f` is the order's payment facts. Nothing is sent.
  //   use: { paymentSummaryId } | { card, billing }  →  { gatewayId, paymentMethodId?, card?, billing?, on }
  function method(use, f) {
    if (!use || typeof use !== 'object' || (use.paymentSummaryId == null && use.card == null)) throw fail('Choose the card');
    const [loose] = f?.looseHolds || [];
    if (loose) throw fail(`A hold of ${Number(loose.amount).toFixed(2)} (${loose.number || loose.id}) was placed on this customer’s card in the last few minutes and isn’t on any order. Add it to the order or release it in Salesforce before taking another.`, 409);
    if (use.paymentSummaryId != null) {
      const id = anId(use.paymentSummaryId, 'payment summary'), c = (f?.cards || []).find((x) => x.paymentSummaryId === id);
      if (!c) throw fail('That card isn’t on this order');
      return { gatewayId: c.gatewayId, paymentMethodId: c.paymentMethodId, on: { label: c.label } };
    }
    const k = card(use.card), billing = address(use.billing, 'Billing address');
    if (!f?.gatewayId) throw fail('This store has no payment gateway, so a new card can’t be taken here');
    return { gatewayId: f.gatewayId, card: use.card, billing, on: { last4: k.last4 } };
  }
  // A payment's inputs, checked before anything is sent and before the order's facts are read (a preview's).
  function shape(use) {
    if (!use || typeof use !== 'object' || (use.paymentSummaryId == null && use.card == null)) throw fail('Choose the card');
    if (use.paymentSummaryId != null) anId(use.paymentSummaryId, 'payment summary');
    else { card(use.card); address(use.billing, 'Billing address'); }
  }
  return { facts, card, hold, attach, release, holdOn, method, shape };
}

// Take the payment: exactly what the order is missing, read again here, on a card on file or a new card.
//   { orderSummaryId, amount, use: { paymentSummaryId } | { card, billing }, confirm? }
// The preview checks everything and sends nothing (Order Management has no preview for a hold); the submit reads the order's
// facts again, holds the amount and adds the hold to the order, and releases it when it can't be added.
export function paymentOps(kit) {
  const { fail, pay, checks: { anId, money, confirmed } } = kit;
  async function take(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), amount = money(b.amount, 'Amount');
    if (submit) confirmed(b);
    const f = await pay.facts(os), missing = f.money?.missing ?? 0;
    if (!(missing > 0.005)) throw fail('Nothing is missing on this order');
    if (Math.abs(amount - missing) > 0.005) throw fail(`Take exactly what’s missing: ${missing.toFixed(2)}`);
    const c = pay.method(b.use, f);
    if (!submit) return { preview: { amount: missing, on: c.on } };
    return { submitted: true, ...await pay.holdOn({ os, scope: { orderSummaryId: os }, f, amount: missing, c }) };
  }
  return { 'pay.preview': (b) => take(b, false), 'pay.submit': (b) => take(b, true) };
}

function luhn(d) {
  let s = 0;
  for (let i = 0; i < d.length; i++) { let n = Number(d[d.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; }
  return s % 10 === 0;
}
