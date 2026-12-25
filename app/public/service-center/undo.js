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
// Undo the change: after an Edit or Swap that left money owed and a declined card, the reverse change, an Edit the app fills
// in. It goes through Edit's own operation (change.preview / change.submit) and the gate's checks, with Order Management's
// preview first. Built from what the panel sent and the order as the panel read it before the change and after it:
//   - a line the change set (Edit's lines, Swap's line or lines) goes back to its quantity and price;
//   - a line or delivery charge on the order now that wasn't before (Edit's new lines, Swap's replacement) goes to 0;
//   - a ship-to the change set gets back its address or method, only the parts the change set;
//   - a tax line or discount the change set gets back its amount (and rate); one that's new goes to 0.
// A line that has left Ordered (a warehouse has it) can't be changed, so then there's no undo (null). Imports nothing.
export function undoRequest(sent, before, after) {
  if (!sent || !before?.order || !after?.order) return null;
  const all = (d) => [...(d.lines || []), ...(d.charges || [])];
  const was = new Map(all(before).map((l) => [l.id, l])), now = new Map(all(after).map((l) => [l.id, l]));
  const ids = [...(sent.lines || []), ...(sent.line ? [sent.line] : [])].map((x) => x?.id).filter((id) => was.has(id));
  const lines = [...new Set(ids)].map((id) => { const l = was.get(id); return { id, quantity: l.qty ?? 0, unitPrice: l.unitPrice ?? 0, lineAmount: l.lineAmount ?? 0 }; });
  const added = all(after).filter((l) => !was.has(l.id) && ((l.qty ?? 0) > 0 || (l.lineAmount ?? 0) > 0));
  lines.push(...added.map((l) => ({ id: l.id, quantity: 0, unitPrice: l.unitPrice ?? 0, lineAmount: 0 })));
  if (lines.some((x) => now.get(x.id)?.editable !== true)) return null;
  const groupsBefore = new Map((before.groups || []).map((g) => [g.id, g]));
  const groups = (sent.groups || []).filter((g) => groupsBefore.has(g.id)).map((g) => {
    const b = groupsBefore.get(g.id);
    return { id: g.id, ...(g.address && { address: { name: b.name ?? null, street: b.street ?? null, city: b.city ?? null, state: b.state ?? null, postalCode: b.postalCode ?? null, country: b.country ?? null } }),
      ...(g.methodId && { methodId: b.methodId ?? null }) };
  });
  const of = (d, key) => all(d).flatMap((l) => l[key] || []);
  const taxWas = new Map(of(before, 'taxLines').map((x) => [x.id, x])), adjWas = new Map(of(before, 'adjustments').map((x) => [x.id, x]));
  const taxes = [...(sent.taxes || []).filter((x) => taxWas.has(x.id)).map((x) => ({ id: x.id, amount: taxWas.get(x.id).amount ?? 0, ...(taxWas.get(x.id).rate != null && { rate: taxWas.get(x.id).rate }) })),
    ...of(after, 'taxLines').filter((x) => !taxWas.has(x.id) && Math.abs(x.amount ?? 0) >= 0.005).map((x) => ({ id: x.id, amount: 0 }))];
  // A discount is kept negative on the order and sent as what comes off (Edit's `adjustments`).
  const adjustments = [...(sent.adjustments || []).filter((x) => adjWas.has(x.id)).map((x) => ({ id: x.id, amount: Math.abs(adjWas.get(x.id).amount ?? 0) })),
    ...of(after, 'adjustments').filter((x) => !adjWas.has(x.id) && Math.abs(x.amount ?? 0) >= 0.005).map((x) => ({ id: x.id, amount: 0 }))];
  if (!lines.length && !groups.length && !taxes.length && !adjustments.length) return null;
  return { op: 'change.preview', orderSummaryId: after.order.Id, reason: sent.reason, lines,
    ...(groups.length && { groups }), ...(taxes.length && { taxes }), ...(adjustments.length && { adjustments }) };
}
