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
// Returns and exchanges for OM Service Console, as the org's own flows run them: Return Item (refund what they have), RMA Return (a
// return order for what they'll send back), the "return order closed" flow (Create_CO, which receives it) and Exchanges with
// RMA. This file imports nothing: it reaches the org only through the kit om-actions.js passes in, whose send functions check
// every call against the allowlist there. Each operation previews first; a submit needs `confirm: true`.
// Exchange also has `raise.*` (the agreed raise as a change order on the exchange order right after it's placed, only what the
// preview told, only up) and `raisepay.*` (what that leaves owed, held exactly), both never sent twice. A refusal of either
// for the order's state answers 422, never 409: the page reads a 409 as the sign-in guard.
const ROUNDING = 0.05; // what an exchange may come out over, from tax rounding alone

function sentenceEnd(value) {
  const text = value.trimEnd();
  return text.endsWith('.') ? text : text + '.';
}

export function returnOps(kit) {
  const { connect, invoke, record, settle, allocate, creditMemo, osPath, balances, fail, changeInput, changeOrderOf, checks: { anId, whole, money, words, lineReason, some, once, confirmed, round2, where } } = kit;
  // What each exchange's preview told the customer, by its cart: `owe`, what they'd pay at the store's prices (the cart as the
  // panel priced it, less what comes back; null when the panel sent no cart total), `raise`, what the agent's changes add after
  // placing, and `key`, those changes as previewed. Order Management's own figure is known only once the return order is made,
  // at submit, and a hold is for that figure only when it's what they were told.
  const told = new Map();
  // What each exchange placed with a raise still has coming, by its exchange order, for the raise after placing to read: the
  // order it came from, the customer, the raise they agreed to and the changes behind it (each product and its quantity), what
  // they were told they owed at the store's prices, and what was held when it was placed; once the raise is on (`raised`), its
  // change order, what it put on, what it left owed (`due`) and whether that's paid (raisepay). The newest RAISES_MAX.
  const raises = new Map(), RAISES_MAX = 20;
  // Only the gate that placed the exchange can spend its rounding difference.
  const pendingRounding = new Map(), ROUNDING_MAX_PENDING = 20;

  // Return lines as Order Management's return actions take them (the same change items a cancel takes).
  function changeItems(b) {
    const reason = words(b.reason, 'Reason');
    const items = some(b.lines, 'line').map((l) => ({ orderItemSummaryId: anId(l.id, 'line'), quantity: whole(l.quantity, 'Quantity'), reason: lineReason(l, reason), shippingReductionFlag: !!b.shippingReduction }));
    once(items.map((i) => i.orderItemSummaryId), 'line');
    return items;
  }
  const previewReturn = async (os, items) => balances((await connect('POST', `${osPath(os)}/actions/preview-return`, { changeItems: items })).changeBalances);

  // ---------- Return Item: return what they have, and refund it now ----------
  // The flow's follow-ups: a credit memo for the return's change order, then the refund against that credit memo.
  async function returnNow(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), items = changeItems(b), w = where(b.where, { credit: true });
    if (!submit) return { preview: await previewReturn(os, items) };
    confirmed(b);
    const out = await connect('POST', `${osPath(os)}/actions/submit-return`, { changeItems: items });
    const memo = out.changeOrderId ? await creditMemo(os, [out.changeOrderId]) : null;
    const bal = balances(out.changeBalances);
    return { submitted: true, changeOrderId: out.changeOrderId ?? null, balances: bal, creditMemo: memo,
      ...await settle(os, { memoId: memo?.id, total: bal?.refundable || Math.abs(bal?.grandTotal || 0), where: w }) };
  }

  // ---------- RMA Return: a return order for what they'll send back ----------
  // The preview is what a return of those quantities would give back once they're received (the flow previews the same way).
  function returnOrderLines(b) {
    const reason = words(b.reason, 'Return reason'), note = words(b.note, 'Note', { required: false });
    const lines = some(b.lines, 'line').map((l) => ({ orderItemSummaryId: anId(l.id, 'line'), quantityExpected: whole(l.quantity, 'Quantity'), reasonForReturn: lineReason(l, reason, 'Return reason'),
      canReduceShipping: !!b.shippingReduction, ...(note && { reasonForChangeText: note }) }));
    once(lines.map((l) => l.orderItemSummaryId), 'line');
    return lines;
  }
  const returnOrderPreview = (b) => {
    const os = anId(b.orderSummaryId, 'order'), lines = returnOrderLines(b), changeReason = words(b.changeReason ?? b.reason, 'Reason');
    return previewReturn(os, lines.map((l) => ({ orderItemSummaryId: l.orderItemSummaryId, quantity: l.quantityExpected, reason: changeReason, shippingReductionFlag: l.canReduceShipping })));
  };
  // What a return of those quantities gives back. Must agree with returnValue in service/returns.js (this file can't import it).
  const previewTotal = (p) => (!p ? 0 : p.refundable > 0 ? p.refundable : p.excess > 0 ? p.excess : Math.abs(p.grandTotal));
  // The agent's choice, shared out over the preview's total and ranked in order, for Order Management to apply when it's received.
  async function refundHint(w, b) {
    if (!w) return null;
    const a = allocate(w, previewTotal(await returnOrderPreview(b))), rank = (list, extra) => list.map((x, i) => ({ orderPaymentSummaryId: x.paymentSummaryId, amount: x.amount, rank: i + 1, ...extra?.(x) }));
    const hint = { ...(a.refunds.length && { refundSequenceItems: rank(a.refunds) }), ...(a.credits.length && { paymentCreditSequenceItems: rank(a.credits, (c) => ({ creditType: c.creditType })) }) };
    return Object.keys(hint).length ? hint : null;
  }
  async function createReturnOrder(os, lines, status, hint = null) {
    const out = await connect('POST', '/commerce/returns/return-orders', { orderSummaryId: os, status, returnOrderLifeCycleType: 'MANAGED', returnOrderLineItems: lines, ...(hint && { refundInstructionsHint: hint }) });
    const id = out.returnOrderId ?? out.id;
    if (typeof id !== 'string' || !id) throw fail('Order Management made no return order', 422);
    return id;
  }
  async function rma(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), lines = returnOrderLines(b), w = where(b.where, { credit: true });
    if (!submit) return { preview: await returnOrderPreview(b) };
    confirmed(b);
    const hint = await refundHint(w, b);
    return { submitted: true, returnOrderId: await createReturnOrder(os, lines, 'Submitted', hint) };
  }

  // ---------- receiving a return order (Create_CO's steps) ----------
  // received: everything that came back; rejected: what came back but isn't accepted. As the flow counts it, the returned (and
  // refunded) quantity is received minus rejected, and the rejected quantity is cancelled off the return order line. A line
  // already returned (it has a change order item) isn't sent again, so closing the return order later doesn't repeat it.
  function receiveRows(b) {
    const rows = some(b.lines, 'line').map((l) => {
      const received = whole(l.received, 'Received', 0), rejected = whole(l.rejected ?? 0, 'Rejected', 0);
      if (rejected > received) throw fail('Rejected can’t be more than what was received');
      if (!received) throw fail('Enter how many came back');
      return { returnOrderLineItemId: anId(l.id, 'return order line'), orderItemSummaryId: anId(l.orderItemSummaryId, 'line'), received, rejected,
        reasonForRejection: rejected ? words(l.rejectReason, 'Rejection reason', { max: 80 }) : null };
    });
    once(rows.map((r) => r.returnOrderLineItemId), 'return order line');
    return rows;
  }
  async function receive(b, submit) {
    const ro = anId(b.returnOrderId, 'return order'), os = anId(b.orderSummaryId, 'order'), rows = receiveRows(b);
    const back = rows.filter((r) => r.received - r.rejected > 0);
    if (!submit) {
      if (!back.length) return { preview: null, nothingBack: true };
      // Order Management may refuse to preview quantities a return order already holds; the panel then shows its own estimate.
      try { return { preview: await previewReturn(os, back.map((r) => ({ orderItemSummaryId: r.orderItemSummaryId, quantity: r.received - r.rejected, reason: words(b.reason, 'Reason'), shippingReductionFlag: false }))) }; }
      catch (e) { if (e.code === 422) return { preview: null, estimate: true, why: e.message }; throw e; }
    }
    confirmed(b);
    // A delivery charge goes back with accepted items only (the panel sends it with the receive that completes the return order).
    const charges = back.length ? (b.deliveryCharges || []).map((id) => ({ returnOrderLineItemId: anId(id, 'delivery charge line') })) : [];
    const out = await connect('POST', `/commerce/returns/return-orders/${ro}/actions/return-items`, {
      returnOrderItems: rows.map((r) => ({ returnOrderLineItemId: r.returnOrderLineItemId, quantityReceived: r.received, quantityRejected: r.rejected, quantityReturned: r.received - r.rejected,
        quantityToCancel: r.rejected, ...(r.reasonForRejection && { reasonForRejection: r.reasonForRejection }) })),
      ...(charges.length && { returnOrderItemDeliveryCharges: charges }) });
    const changeOrderId = out.changeOrderId ?? null, memo = changeOrderId ? await creditMemo(os, [changeOrderId]) : null;
    // Order Management answers with the choice made when the return order was created, less what it has already refunded.
    // It runs after the return was received, so it never throws: a list that isn't an array, or an item without a valid Id and amount, is skipped.
    const h = out.refundInstructionsHint, ID = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;
    const byRank = (l) => (Array.isArray(l) ? l : []).filter((x) => x && typeof x === 'object' && ID.test(x.orderPaymentSummaryId) && Number(x.amount) > 0).sort((x, y) => (Number(x.rank) || 0) - (Number(y.rank) || 0));
    const credits = byRank(h?.paymentCreditSequence).map((c) => ({ paymentSummaryId: c.orderPaymentSummaryId, amount: Number(c.amount), creditType: typeof c.creditType === 'string' && c.creditType.trim() ? c.creditType.trim().slice(0, 40) : 'Credit' }));
    const refunds = byRank(h?.refundSequence).map((r) => ({ paymentSummaryId: r.orderPaymentSummaryId, amount: Number(r.amount) }));
    const bal = balances(out.changeBalances), hinted = [...credits, ...refunds].reduce((n, x) => n + x.amount, 0);
    return { submitted: true, returnOrderId: ro, changeOrderId, creditMemo: memo,
      ...await settle(os, { memoId: memo?.id, total: bal?.refundable || Math.abs(bal?.grandTotal || 0) || hinted, where: credits.length || refunds.length ? { credits, refunds } : null }) };
  }

  // ---------- Exchanges with RMA ----------
  // The agent's changes to the replacements (`changes`, changesOf in service/exchange-figures.js) aren't sent with it: the
  // exchange order is placed at the store's prices, and the changes are a raise after placing. Each names a replacement, its
  // quantity, and its unit price and tax as the store priced them and as changed; `raise` is what the page told they add.
  // Only going up for now.
  const CHANGES_MAX = 20, NO_CHANGES = JSON.stringify([]), CHANGED = 'Preview the exchange again with the customer: its changes aren’t the ones previewed';
  function changesIn(v) {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > CHANGES_MAX) throw fail(`The replacements’ changes are a list of ${CHANGES_MAX} at most`);
    const list = v.map((c) => ({ productId: anId(c?.productId, 'product'), quantity: whole(c?.quantity, 'Quantity'), fromUnit: money(c?.fromUnit, 'The store’s unit price'),
      unitPrice: money(c?.unitPrice, 'Unit price'), fromTax: money(c?.fromTax, 'The store’s tax'), tax: money(c?.tax, 'Tax') }));
    once(list.map((c) => c.productId), 'product');
    if (list.some((c) => c.unitPrice < c.fromUnit - 0.005 || c.tax < c.fromTax - 0.005))
      throw fail('A replacement’s price and tax only go up for now: a lower one waits until it’s known where its money goes');
    return list;
  }
  // What comes back previews as a return; the replacements are a cart in the order's store, built and priced beforehand with
  // cart.build (the panel shows the store's breakdown). Submit runs the flow's steps: the return order, pending until the
  // exchange order is in; a 40-minute hold on the replacements' stock; the exchange order's preview; the exchange order; and
  // the return order goes live. An exchange that costs more takes the payment as the org's flow does (its payment screen,
  // CheckoutController.processPaymentForExchangeOrder): a hold for exactly what the exchange preview says it costs more, on
  // the card the agent chose (`pay`, as Take the payment takes it), passed into the exchange order's submit (paymentInfoList).
  // A declined card undoes what was made but keeps the cart, so another card can go again; with no `pay` it stops and undoes
  // everything, as before.
  async function exchange(b, submit) {
    const exchangeCart = checkedExchange(b);
    const { cart, cartTotal, raise, key } = exchangeCart;
    if (!submit) {
      const preview = await returnOrderPreview(b);
      told.set(cart, { owe: cartTotal == null ? null : round2(cartTotal - previewTotal(preview)), raise, key });
      return { preview };
    }
    confirmed(b);
    // A submit goes with the changes its preview told, and none when it told none (or when nothing was previewed here).
    const was = told.get(cart);
    if ((was?.key ?? NO_CHANGES) !== key) throw fail(CHANGED, 422);
    return placeExchange(exchangeCart, was, b.pay);
  }

  function checkedExchange(b) {
    const os = anId(b.orderSummaryId, 'order'), store = anId(b.storeId, 'store'), acct = anId(b.accountId, 'account'), cart = anId(b.cartId, 'cart');
    // The return's value pays for the replacements first, so a hint over all of it could refund money the exchange order used.
    if (b.where != null) throw fail('An exchange’s refund goes Order Management’s way: the return pays for the replacements first');
    const lines = returnOrderLines(b);
    if (b.pay != null) kit.pay.shape(b.pay.use);
    const cartTotal = b.cartTotal == null ? null : money(b.cartTotal, 'Cart total');
    const changes = changesIn(b.changes), key = JSON.stringify(changes);
    if (changes.length && cartTotal == null) throw fail('Price the replacements in the store first');
    const raise = round2(changes.reduce((s, c) => s + (c.unitPrice - c.fromUnit) * c.quantity + (c.tax - c.fromTax), 0));
    // What the page told the customer the changes add (`raise`, none without changes) must be what they add here, in cents:
    // otherwise it told them another figure than the one agreed after placing.
    if (Math.abs((b.raise == null ? 0 : money(b.raise, 'What the changes add')) - raise) > 0.005) throw fail(CHANGED, 422);
    return { os, store, acct, cart, lines, cartTotal, changes, raise, key };
  }

  async function placeExchange(exchangeCart, was, pay) {
    const { os, store, acct, cart, lines, raise } = exchangeCart;
    await kit.checkCartLink(cart);
    const ro = await createReturnOrder(os, lines, 'Pending Exchange');
    const cartRef = { webStoreId: store, activeCartOrId: cart, effectiveAccountId: acct };
    const [hold] = await invoke('createInvRsvForCart', [{ ...cartRef, cartInventoryReservationInputRepresentation: { durationInSeconds: 2400 } }]).catch(() => [null]);
    const reservationType = hold?.ok ? 'FULL' : 'NONE';
    const input = { exchangeCartId: cart, orderSummaryId: os, referenceId: ro };
    const undo = (message, options) => undoExchange(ro, cartRef, hold?.ok, message, options);
    const bal = await previewExchangeCart(input, undo);
    const { held, paid } = await exchangePayment(input, bal.required, was?.owe, pay, undo);
    const placed = await submitExchangeCart(input, reservationType, held, paid, undo);
    const live = await record('PATCH', `/sobjects/ReturnOrder/${ro}`, { Status: 'Submitted' }).then(() => ({ ok: true })).catch((e) => ({ ok: false, error: e.message }));
    const out = placed.submitCartToExchangeOrderOutput || {};
    const exchangeOrderId = out.exchangeOrderSummaryId ?? out.orderSummaryId ?? out.exchangeOrderId ?? null;
    const roundingAmount = rememberExchangeFollowUps(exchangeOrderId, exchangeCart, bal, was, held);
    return { submitted: true, returnOrderId: ro, returnOrderLive: live, exchangeOrderId, balances: bal, reservation: reservationType,
      rounding: roundingAmount, paid: paid && { amount: paid.amount, on: paid.on }, raise };
  }

  async function undoExchange(ro, cartRef, reserved, message, { keepCart = false } = {}) {
    const cancelled = await record('PATCH', `/sobjects/ReturnOrder/${ro}`, { Status: 'Canceled' }).then(() => true).catch(() => false);
    if (reserved) await invoke('deleteInvRsvForCart', [cartRef]).catch(() => null);
    if (!keepCart) await invoke('deleteCart', [{ webStoreId: cartRef.webStoreId, effectiveAccountId: cartRef.effectiveAccountId, cartStateOrId: cartRef.activeCartOrId }]).catch(() => null);
    const cleanup = cancelled ? ' The return order made for it was cancelled.'
      : ` Return order ${ro} was made for it and couldn't be cancelled: cancel it in Salesforce.`;
    return fail(message + cleanup, 422);
  }

  async function previewExchangeCart(input, undo) {
    // Anything but a clear answer stops the exchange here, and undoes what it made: a preview that failed, or that says
    // nothing about the money (so a payment it would need can't be ruled out).
    let pv;
    try { [pv] = await invoke('previewCartToExchangeOrder', [{ previewCartToExchangeOrderInput: input }]); }
    catch (e) { throw await undo(`Order Management couldn't preview the exchange order: ${e.message}`); }
    if (!pv?.ok) throw await undo(`Order Management couldn't preview the exchange order: ${pv?.error || 'no reason given'}.`);
    const changeBalances = pv.out.previewCartToExchangeOrderOutput?.changeBalances;
    const raw = changeBalances?.totalRequiredFundsAmount;
    const required = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    if (!Number.isFinite(required)) throw await undo('Order Management’s exchange preview said nothing about what it costs, so it wasn’t placed.');
    return balances(changeBalances);
  }

  // The cart and the return round tax separately. A few cents can go on the new exchange's rounding adjustment.
  // Anything larger requires a hold for exactly the amount the customer agreed to pay.
  async function exchangePayment(input, required, want, pay, undo) {
    if (required <= ROUNDING) return { held: null, paid: null };
    if (pay == null) throw await undo(`The replacements cost ${required.toFixed(2)} more than what comes back. Take the payment to place the exchange.`);
    if (want == null) throw await undo('Preview the exchange again with the customer before it’s paid for.', { keepCart: true });
    if (Math.abs(want - required) > ROUNDING) {
      throw await undo(`Order Management says the replacements cost ${required.toFixed(2)} more than what comes back, not the ${want.toFixed(2)} the preview showed. Preview it again with the customer.`, { keepCart: true });
    }
    const scope = { orderSummaryId: input.orderSummaryId, exchange: { cartId: input.exchangeCartId, returnOrderId: input.referenceId } };
    return holdExchangePayment(scope, pay.use, required, undo);
  }

  async function holdExchangePayment(scope, chosen, required, undo) {
    let f;
    try { f = await kit.pay.facts(scope.orderSummaryId); } catch (e) { throw Object.assign(await undo(e?.message || String(e)), { code: e?.code ?? 503 }); }
    let use;
    try { use = kit.pay.method(chosen, f); } catch (e) { throw await undo(e.message, { keepCart: true }); }
    let held;
    try { held = await kit.pay.hold({ scope, accountId: f.accountId, currency: f.currency, amount: kit.checks.round2(required), ...use }); } catch (e) {
      throw Object.assign(await undo(e.message, { keepCart: true }), e.declined ? { declined: true } : {}, e.unsure ? { unsure: true, released: e.released } : {});
    }
    return { held, paid: { amount: held.amount, on: use.on, scope } };
  }

  async function releasedExchangeHold(held, paid) {
    if (!held) return '';
    if (await kit.pay.release(held, paid.scope)) return ' The hold was released.';
    return ` Hold ${held.authorizationId} wasn’t released: release it in Salesforce.`;
  }

  async function submitExchangeCart(input, reservationType, held, paid, undo) {
    const payment = held ? { paymentInfoList: [{ paymentAuthorizationId: held.authorizationId, paymentMethodId: held.paymentMethodId, ...(held.gatewayLogId && { lastPaymentGatewayLogId: held.gatewayLogId }) }] } : {};
    // With no answer at all the exchange order may have been placed, so nothing is undone then; the agent is told what to check.
    let sb;
    try { [sb] = await invoke('submitCartToExchangeOrder', [{ submitCartToExchangeOrderInput: { ...input, reservationType, ...payment } }]); }
    catch (e) {
      if (e.code === 504 || e.code === 401) throw unclearExchangeResult(e, input.referenceId, held);
      throw await undo(`Order Management didn't place the exchange order: ${e.message}.${await releasedExchangeHold(held, paid)}`);
    }
    if (!sb?.ok) throw await undo(`Order Management didn't place the exchange order: ${sb?.error || 'no reason given'}.${await releasedExchangeHold(held, paid)}`);
    return sb.out;
  }

  function unclearExchangeResult(e, ro, held) {
    const payment = held ? `, and hold ${held.authorizationId} for its payment` : '';
    return fail(`${e.message} Return order ${ro} was made for this exchange${payment}: check the order for an exchange order before trying again.`, e.code);
  }

  function rememberExchangeFollowUps(exchangeOrderId, exchangeCart, bal, was, held) {
    const { os, acct, changes, raise } = exchangeCart;
    const roundingAmount = !held && bal.required > 0 ? round2(bal.required) : 0;
    if (exchangeOrderId && roundingAmount > 0 && roundingAmount <= ROUNDING) {
      pendingRounding.set(exchangeOrderId, { amount: roundingAmount, claimed: false });
      if (pendingRounding.size > ROUNDING_MAX_PENDING) pendingRounding.delete(pendingRounding.keys().next().value);
    }
    if (raise > 0 && exchangeOrderId) {
      raises.delete(exchangeOrderId);
      raises.set(exchangeOrderId, { from: os, accountId: acct, agreed: raise, changes, owe: was.owe, held: held ? held.amount : 0 });
      while (raises.size > RAISES_MAX) raises.delete(raises.keys().next().value);
    }
    return roundingAmount;
  }

  // The cents an exchange came out over, taken off the exchange order it placed: a discount with tax on one of its lines, through
  // Adjust. Only a rounding difference goes this way; it isn't a way to discount an order.
  async function rounding(b, submit) {
    const amount = kit.checks.money(b.amount, 'Amount');
    if (!(amount > 0) || amount > ROUNDING) throw fail(`Only a rounding difference, up to ${ROUNDING.toFixed(2)}, is taken off this way`);
    if (submit) confirmed(b);
    const orderSummaryId = anId(b.exchangeOrderId, 'exchange order');
    const input = { orderSummaryId, reason: words(b.reason, 'Reason'), description: 'Tax rounding on an exchange', withTax: true,
      lines: [{ id: anId(b.lineId, 'line'), value: amount }], confirm: b.confirm };
    await kit.policyGate(input, 'adjust');
    const receipt = pendingRounding.get(orderSummaryId);
    if (receipt?.amount !== amount || receipt.claimed) {
      throw fail('No matching tax rounding difference is pending for this exchange order. It may have been applied already, or the session that placed the exchange no longer has it. Check the exchange order before adjusting it.', 422);
    }
    if (!submit) return kit.adjust(input, false);
    return claimRounding(orderSummaryId, receipt, input);
  }

  async function claimRounding(orderSummaryId, receipt, input) {
    // Hold through settlement and discard after success or an ambiguous error. Only a proven pre-write refusal releases it.
    receipt.claimed = true;
    try {
      return await kit.adjust(input, true, { onRefused: () => { receipt.claimed = false; } });
    } finally {
      if (receipt.claimed && pendingRounding.get(orderSummaryId) === receipt) pendingRounding.delete(orderSummaryId);
    }
  }

  // Only the exchange order placed here can receive its agreed raise, once. For a promoted price the gate verifies
  // the real line and its agreed unit increase. The Connect preview checks the whole change before submit.
  const RAISE_NOT = ['add', 'newGroups', 'groups', 'adjustments', 'newAdjustments'], ONLY_PRICES = 'A raise changes only the replacements’ prices and tax';
  const noAnswer = (e) => e?.code === 504 || e?.code === 401 || (e?.code == null && e?.httpStatus == null);
  const RAISE_UNSURE = 'The exchange order may already have the agreed changes: check it before trying again';
  function pendingRaise(b) {
    const x = raises.get(b.exchangeOrderId);
    if (!x) throw fail('This exchange order’s agreed changes aren’t known here: the page was reloaded, or it was placed elsewhere. Open the exchange order to see it.', 422);
    if (x.raised?.unsure) throw fail(RAISE_UNSURE, 422);
    if (x.raised) throw fail('The agreed changes are already on this exchange order', 422);
    if (x.raising) throw fail('The agreed changes are already going on this exchange order', 422);
    return x;
  }
  function raiseChanges(b, x) {
    if (RAISE_NOT.some((k) => b[k] != null)) throw fail(ONLY_PRICES);
    const lines = b.lines ?? [], left = x.changes.map((c) => c.quantity);
    if (!Array.isArray(lines) || lines.length > left.length) throw fail(ONLY_PRICES);
    for (const l of lines) {
      const i = left.indexOf(Number(l?.quantity));
      if (i < 0) throw fail(ONLY_PRICES);
      left.splice(i, 1);
    }
    return { orderSummaryId: anId(b.exchangeOrderId, 'exchange order'), reason: b.reason, lines, taxes: b.taxes, newTaxes: b.newTaxes };
  }
  async function raiseInput(changes, agreed, promoted) {
    const eo = changes.orderSummaryId;
    if (!promoted.length || !kit.raiseLines) return changeInput(changes, eo);
    const rows = await kit.raiseLines(eo, promoted.map((l) => anId(l.id, 'line')));
    return kit.raiseChangeInput(changes, eo, raiseBaselines(promoted, agreed, rows));
  }
  function raisePreview(out, x) {
    const preview = balances(out.changeBalances);
    const up = preview ? round2(-preview.grandTotal) || 0 : 0;
    const isAgreed = !!preview && round2(Math.abs(up - x.agreed)) <= ROUNDING;
    const lowers = !preview || ![preview.grandTotal, preview.product, preview.tax, preview.delivery, preview.excess, preview.refundable].every((v) => v <= 0.005);
    return { preview, up, isAgreed, lowers };
  }
  async function submitRaise(eo, x, input, up) {
    let out;
    try { out = await connect('POST', `${osPath(eo)}/actions/submit-change`, input); } catch (e) {
      if (!noAnswer(e)) throw e;
      x.raised = { unsure: true, amount: up, due: 0 };
      throw Object.assign(fail(`${sentenceEnd(String(e?.message || 'No answer came back'))} The exchange order may already have the agreed changes: check it before trying again.`, e?.code === 401 ? 401 : 504), { unsure: true });
    }
    const bal = balances(out.changeBalances);
    const raised = bal ? round2(-bal.grandTotal) || 0 : up, changeOrderId = changeOrderOf(out);
    const due = round2(Math.max(0, Math.min(x.owe + raised, x.owe + x.agreed) - x.held));
    x.raised = { changeOrderId, amount: raised, due };
    return { submitted: true, changeOrderId, balances: bal, raised, due };
  }
  async function raise(b, submit) {
    const x = pendingRaise(b), changes = raiseChanges(b, x), eo = changes.orderSummaryId;
    const promoted = promotedRaiseLines(changes.lines);
    // Hold throughout the trusted reads and both Connect actions. A definite refusal releases the claim.
    if (submit) { confirmed(b); x.raising = true; }
    try {
      const [input] = await Promise.all([raiseInput(changes, x.changes, promoted), kit.policyGate(changes, 'change')]);
      const out = await connect('POST', `${osPath(eo)}/actions/preview-change`, input);
      const { preview, up, isAgreed, lowers } = raisePreview(out, x);
      if (!submit) return { preview, raise: up, agreed: x.agreed, fits: isAgreed && !lowers };
      if (!isAgreed) throw fail(`Order Management’s preview puts ${up.toFixed(2)} on the exchange order, not the ${x.agreed.toFixed(2)} the customer agreed to, so nothing was changed`, 422);
      if (lowers) throw fail('Order Management’s preview takes something off the exchange order, so nothing was changed', 422);
      // Verify the stored promotion again after preview, in case the line changed while it was running.
      if (promoted.length) await raiseInput(changes, x.changes, promoted);
      return await submitRaise(eo, x, input, up);
    } finally {
      if (submit && !x.raised) x.raising = false;
    }
  }

  // The raise's payment: a hold for exactly what the raise left owed (`due`, worked out above from what the exchange's preview
  // told), added to the exchange order, once. Never Order Management's required funds, which count what the return pays for
  // as owed, nor the exchange order's "missing", which is the whole order's. Only a raise put on here has one, so nothing is
  // taken while the raise is still going on, or after a reload. The card is one of the customer's on the exchange order or on
  // the order it came from (the exchange's own hold takes the latter's), or a new one through the store's gateway. A card on
  // both (the exchange's own hold puts the order's card on the exchange order) is taken by either one's payment summary: the
  // page names it by the order's.
  // A submit in flight holds the payment until it's on, as a raise's does. One with no sure answer (the hold
  // may be live, or already on the exchange order: `unsure`, as Take the payment names it) is never taken again here; a
  // definite one (declined, or released) leaves it to go again on another card. A raise with no sure answer has none to take.
  //   { exchangeOrderId, amount, use: { paymentSummaryId } | { card, billing }, confirm? }
  async function raisepay(b, submit) {
    kit.pay.shape(b.use);
    const x = raises.get(b.exchangeOrderId);
    if (!x?.raised) throw fail('No agreed change on this exchange order is waiting for its payment', 422);
    if (x.raised.unsure) throw fail(RAISE_UNSURE, 422);
    const due = x.raised.due;
    if (!(due > 0.005)) throw fail('Nothing is owed for the change');
    if (x.raised.paid === 'unsure') throw fail('The change’s payment may already be on the exchange order: check its payments before taking it again', 422);
    if (x.raised.paid) throw fail('The change is already paid for', 422);
    if (x.raised.paying) throw fail('The change is already being paid for', 422);
    if (Math.abs(money(b.amount, 'Amount') - due) > 0.005) throw fail(`Take exactly what the change left owed: ${due.toFixed(2)}`);
    const eo = anId(b.exchangeOrderId, 'exchange order');
    if (submit) { confirmed(b); x.raised.paying = true; }
    try {
      const [fx, fo] = await Promise.all([kit.pay.facts(eo), kit.pay.facts(x.from)]);
      if (fx?.accountId !== x.accountId || fo?.accountId !== x.accountId) throw fail('The exchange order and the order it came from aren’t both this customer’s, so nothing was taken', 422);
      const own = fx.cards || [], has = new Set(own.map((k) => k.paymentSummaryId));
      const c = kit.pay.method(b.use, { ...fx, cards: [...own, ...(fo.cards || []).filter((k) => !has.has(k.paymentSummaryId))] });
      if (!submit) return { preview: { amount: due, on: c.on } };
      let held;
      try { held = await kit.pay.holdOn({ os: eo, scope: { orderSummaryId: eo }, f: fx, amount: due, c }); } catch (e) {
        if (e?.unsure) x.raised.paid = 'unsure';
        throw e;
      }
      x.raised.paid = true;
      return { submitted: true, ...held };
    } catch (e) {
      // The payment kit's 409 (method(): a loose hold on the customer) is the order's state; the page reads a 409 as the
      // sign-in guard, so it goes as 422, in the same words.
      throw e?.code === 409 ? fail(e.message, 422) : e;
    } finally {
      if (submit) x.raised.paying = false;
    }
  }

  // ---------- Even Exchange: swap an item that hasn't shipped ----------
  // The flow cancels the item and adds the replacement. One change order does both: the line goes down by what's swapped (to
  // 0 for all of it) and the replacement is a new line, so it previews once and goes through whole or not at all, and the
  // delivery charge stays (cancelling an order's last line would take it). A captured payment's excess is refunded; what
  // the replacement costs more is owed, as an edit's is.
  // A bundle goes down whole: `lines` has each of its lines (`line`, one line, as before). The replacement may be a bundle
  // too (`parts`), which changeInput adds with its links.
  // Tax and discounts go with the item (a change order leaves a line's as they are): `taxes` and `adjustments` lower the
  // swapped lines' own by what's swapped, `newTaxes` only on the swapped item, and the replacement brings its own: its `tax`
  // and its `adjustments`, on its new line.
  // Past a Block cancel window a swap goes only with the agent's override (`overrideCancel`, policyCheck in om-rules.js), which
  // rides in the call's scope: inside Salesforce the relay checks the window itself (SomServicePolicy) and needs to know.
  async function swap(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), ls = Array.isArray(b.lines) ? b.lines : [b.line || {}];
    if (ls.length > 100) throw fail('At most 100 lines at a time');
    const down = ls.map((l) => {
      const q = whole(l.quantity, 'Quantity'), from = whole(l.from, 'Quantity on the line'), unit = kit.checks.money(l.unitPrice, 'Unit price');
      if (q > from) throw fail('Swap no more than is on the line');
      return { id: l.id, quantity: from - q, unitPrice: unit, lineAmount: kit.checks.round2((from - q) * unit) };
    });
    if (!b.add || typeof b.add !== 'object') throw fail('Choose the replacement');
    if ((b.taxes || []).length > 20 || (b.newTaxes || []).some((t) => !down.some((l) => l.id === t?.lineId))) throw fail('A swap changes tax only on the item it swaps');
    if ((b.adjustments || []).length > 20) throw fail('A swap changes discounts only on the item it swaps');
    const w = where(b.where, { credit: false });
    const input = changeInput({ reason: b.reason, lines: down, add: [b.add], taxes: b.taxes, newTaxes: b.newTaxes, adjustments: b.adjustments }, os);
    if (submit) confirmed(b);
    const out = await connect('POST', `${osPath(os)}/actions/${submit ? 'submit-change' : 'preview-change'}`, input, b.overrideCancel === true ? { overrideCancel: true } : null), bal = balances(out.changeBalances);
    if (!submit) return { preview: bal };
    return { submitted: true, changeOrderId: kit.changeOrderOf(out), balances: bal, due: bal?.required > 0 ? bal.required : 0,
      ...await settle(os, { excess: bal?.excess, total: bal?.excess, where: w }) };
  }

  return {
    'swap.preview': (b) => swap(b, false), 'swap.submit': (b) => swap(b, true),
    'return.preview': (b) => returnNow(b, false), 'return.submit': (b) => returnNow(b, true),
    'rma.preview': (b) => rma(b, false), 'rma.submit': (b) => rma(b, true),
    'receive.preview': (b) => receive(b, false), 'receive.submit': (b) => receive(b, true),
    'exchange.preview': (b) => exchange(b, false), 'exchange.submit': (b) => exchange(b, true),
    'rounding.preview': (b) => rounding(b, false), 'rounding.submit': (b) => rounding(b, true),
    'raise.preview': (b) => raise(b, false), 'raise.submit': (b) => raise(b, true),
    'raisepay.preview': (b) => raisepay(b, false), 'raisepay.submit': (b) => raisepay(b, true),
  };
}

// A raise preserves a store promotion only for a line whose current price increase matches its own agreed change.
function idMatches(a, b) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return (a.length === 15 || b.length === 15) && a.slice(0, 15) === b.slice(0, 15);
}
const cents = (value) => Math.round(Number(value) * 100);
export function promotedRaiseLines(lines) {
  return lines.filter((line) => line?.lineAmount != null && Number(line.lineAmount) !== Number(line.quantity) * cents(line.unitPrice) / 100);
}
export function raiseBaselines(lines, agreements, stored) {
  const previous = new Map(), left = [...agreements];
  for (const edit of lines) {
    const row = stored.find((r) => idMatches(r.id, edit.id));
    if (!row) continue;
    const i = left.findIndex((c) => idMatches(c.productId, row.productId) && c.quantity === Number(edit.quantity));
    if (i < 0) continue;
    const [agreed] = left.splice(i, 1);
    if (cents(edit.unitPrice) - cents(row.unitPrice) !== cents(agreed.unitPrice) - cents(agreed.fromUnit)) {
      throw Object.assign(new Error('The promoted exchange line must keep the unit price increase agreed for its product. Check the exchange order before trying again.'), { code: 422 });
    }
    previous.set(edit.id, row);
  }
  return previous;
}
