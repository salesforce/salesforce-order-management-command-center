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
// Money changes for OM Service Console that aren't tied to a return: Give a credit (a discount on shipped lines, then the credit memo
// and where it goes) and Finish a refund (put a credit memo's money where the agent chose). This file imports
// nothing: it reaches the org only through the kit om-actions.js passes in, whose send functions check every call against the
// allowlist there. Each operation previews first; a submit needs `confirm: true`.

export function moneyOps(kit) {
  const { adjust, settle, fail, pay, settleMs = 15 * 60 * 1000, checks: { anId, money, round2, confirmed, some, once, where } } = kit;
  // When each order's overcharge was last sent back. Ensure Refunds takes minutes to land and the order reads as charged too
  // much until it does, so a second one in that time would refund it twice.
  const sentBack = new Map();
  const onItsWay = (os) => { const at = sentBack.get(os); return at != null && Date.now() - at < settleMs; };
  const cents = (n) => Math.round(n * 100);

  // Shares the amount out over the lines by the room each has, to the cent; the leftover cents go on the line with the most
  // room (the first of equals). A share that would be more than its line's room is refused.
  function spread(b) {
    const amount = money(b.amount, 'Amount');
    if (!(round2(amount) >= 0.01)) throw fail('Enter an amount of at least 0.01');
    const lines = some(b.lines, 'line').map((l) => {
      const room = money(l.room, 'Room');
      if (!(round2(room) > 0)) throw fail('A line has no room left for a credit');
      return { id: anId(l.id, 'line'), room: round2(room) };
    });
    once(lines.map((l) => l.id), 'line');
    const total = lines.reduce((n, l) => n + cents(l.room), 0), want = cents(round2(amount));
    if (want > total) throw fail('The credit is more than what is left on the shipped lines');
    const shares = lines.map((l) => Math.round((want * cents(l.room)) / total));
    let left = want - shares.reduce((n, s) => n + s, 0);
    if (left) {
      let top = 0;
      lines.forEach((l, i) => { if (l.room > lines[top].room) top = i; });
      shares[top] += left;
    }
    return lines.map((l, i) => {
      if (shares[i] > cents(l.room) || shares[i] < 1) throw fail('The credit can’t be shared over these lines without going over what is left on one');
      return { id: l.id, value: shares[i] / 100 };
    });
  }

  // ---------- Give a credit: a discount on what has shipped; the credit memo and where it goes follow (adjust's settle) ----------
  // Its store credit is before tax, as its amount is: adjust grows it with the tax once Order Management has worked that out.
  async function credit(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), lines = spread(b);
    const input = { orderSummaryId: os, reason: b.reason, description: b.note, kind: 'amount', withTax: false, allocated: 'InFulfillment', lines, where: b.where, confirm: b.confirm };
    if (submit) confirmed(b);
    const out = await adjust(input, submit, { beforeTax: round2(money(b.amount, 'Amount')) });
    return submit ? out : { ...out, spread: lines };
  }

  // ---------- Finish a refund: a credit memo's money, to where the agent chose ----------
  async function finish(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), amount = money(b.amount, 'Amount');
    if (!(round2(amount) > 0)) throw fail('Enter an amount above 0');
    if (b.existingCredit !== true && b.existingCredit !== false) throw fail('Say whether the credit memo already has a payment credit');
    // What was charged more than the order costs, with no credit memo for it (moneyState's excess): a direct refund, Ensure
    // Refunds' excess funds, back to the payment methods only (store credit needs a credit memo). The gate reads the order
    // again and refunds no more than that.
    if (b.excess != null) {
      if (b.creditMemoId != null) throw fail('Finish a credit memo or what was charged too much, not both');
      const excess = round2(money(b.excess, 'Excess'));
      if (Math.abs(excess - round2(amount)) > 0.005) throw fail('The excess and the amount differ');
      if (onItsWay(os)) throw fail('The refund of what was charged too much is already on its way: it can take a few minutes to show on the order.', 409);
      const w = where(b.where, { credit: false });
      const over = (await pay.facts(os)).money?.excess ?? 0;
      if (excess > over + 0.005) throw fail(`That’s more than was charged above the total (${over.toFixed(2)})`);
      if (!submit) return { preview: { amount: excess } };
      confirmed(b);
      const out = await settle(os, { excess, total: excess, where: w });
      if (out?.refund?.started !== false) sentBack.set(os, Date.now());
      return { submitted: true, amount: excess, ...out };
    }
    const memoId = anId(b.creditMemoId, 'credit memo'), w = where(b.where, { credit: true });
    if (b.existingCredit && w?.credits?.length) throw fail('This credit memo already has a payment credit, so only a refund can finish it');
    if (!submit) return { preview: { amount: round2(amount) } };
    confirmed(b);
    const total = round2(amount), out = await settle(os, { memoId, total, where: w });
    return { submitted: true, amount: total, ...out };
  }

  return {
    'credit.preview': (b) => credit(b, false), 'credit.submit': (b) => credit(b, true),
    'settle.preview': (b) => finish(b, false), 'settle.submit': (b) => finish(b, true),
  };
}
