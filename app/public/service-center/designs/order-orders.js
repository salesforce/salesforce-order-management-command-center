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
// Orders of any size for the "promotions as sub-rows" prototype: a spec (items, their own promotions, promotions on the
// whole order, shipping) becomes the rows a store's cart holds, read by the app's own cartBreakdown(). Item promotions
// apply first; each promotion on the order is then spread over the lines it covers by what each comes to after its own
// promotions, the last line taking the rounding.
import { cartBreakdown } from '../data/om-core-commerce.js';

const r2 = (n) => Math.round(n * 100) / 100, sum = (xs) => r2(xs.reduce((a, b) => a + b, 0));
export const money = (v) => Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const pct = (r) => `${Math.round(r * 10000) / 100}%`;

export function makeOrder(spec) {
  const P = Object.fromEntries(spec.promos.map((p) => [p.key, p])), TAX = spec.rate;
  const lines = spec.items.map((it) => {
    const subtotal = r2(it.price * it.qty);
    const own = (it.promos || []).map((k) => { const p = P[k]; return { key: k, amount: -r2(p.pct ? subtotal * p.pct : p.each ? p.each * (p.per ? Math.floor(it.qty / p.per) : 1) : p.off) }; });
    return { ...it, subtotal, own, afterOwn: r2(subtotal + sum(own.map((x) => x.amount))), shares: [] };
  });
  // Each promotion on the order, spread over the lines it covers.
  const orderPromos = spec.promos.filter((p) => p.level === 'order').map((p) => {
    const on = lines.filter((l) => !p.on || p.on.includes(l.id)), base = sum(on.map((l) => l.afterOwn)), total = r2(p.pct ? base * p.pct : p.off);
    let left = total;
    on.forEach((l, i) => { const s = i === on.length - 1 ? r2(left) : r2(total * l.afterOwn / base); left = r2(left - s); l.shares.push({ key: p.key, amount: -s, of: total, base }); });
    return { ...p, total, base, lines: on.map((l) => l.id) };
  });
  const after = (l) => r2(l.afterOwn + sum(l.shares.map((s) => s.amount)));
  const goods = sum(lines.map(after)), ship = spec.shipping, free = ship.freeOver != null && goods >= ship.freeOver;
  const cause = (k) => ({ Name: P[k].name }), items = [
    ...lines.map((l) => ({ Id: l.id, Type: 'Product', Name: l.name, Product2Id: `p-${l.id}`, Sku: l.sku, Quantity: l.qty, ListPrice: l.list ?? l.price, SalesPrice: l.price,
      TotalListPrice: r2((l.list ?? l.price) * l.qty), TotalPrice: l.subtotal, TotalPromoAdjustmentAmount: r2(sum(l.own.map((x) => x.amount)) + sum(l.shares.map((x) => x.amount))), TotalPriceAfterAllAdjustments: after(l) })),
    { Id: 'ship', Type: 'Charge', Name: 'Shipping', Quantity: 1, SalesPrice: ship.fee, TotalPrice: ship.fee, TotalPromoAdjustmentAmount: free ? -ship.fee : 0 }];
  const adjustments = [...lines.flatMap((l) => [...l.own.map((x) => ({ CartItemId: l.id, AdjustmentTargetType: 'Item', TotalAmount: x.amount, PriceAdjustmentCause: cause(x.key) })),
    ...l.shares.map((x) => ({ CartItemId: l.id, AdjustmentTargetType: 'Cart', WebCartAdjustmentGroupId: `grp-${x.key}`, TotalAmount: x.amount, PriceAdjustmentCause: cause(x.key) }))]),
    ...(free ? [{ CartItemId: 'ship', AdjustmentTargetType: 'Item', TotalAmount: -ship.fee, PriceAdjustmentCause: cause(ship.promo) }] : [])];
  const cartAdjustments = orderPromos.map((p) => ({ Id: `grp-${p.key}`, AdjustmentTargetType: 'Cart', TotalAmount: -p.total, PriceAdjustmentCause: cause(p.key), AdjustmentBasisReference: p.code ? { CouponCode: p.code } : null }));
  const taxes = [...lines.map((l) => ({ CartItemId: l.id, TaxRate: TAX, Amount: r2(after(l) * TAX) })), { CartItemId: 'ship', TaxRate: TAX, Amount: r2(ship.fee * TAX) }, ...(free ? [{ CartItemId: 'ship', TaxRate: TAX, Amount: -r2(ship.fee * TAX) }] : [])];
  const products = sum(lines.map((l) => l.subtotal)), promo = sum(items.map((x) => x.TotalPromoAdjustmentAmount || 0)), tax = sum(taxes.map((t) => t.Amount));
  const cart = { TotalProductAmount: products, TotalChargeAmount: ship.fee, TotalPromoAdjustmentAmount: promo, TotalTaxAmount: tax, GrandTotalAmount: r2(products + ship.fee + promo + tax), CurrencyIsoCode: 'USD' };
  const BD = cartBreakdown({ cart, items, taxes, adjustments, cartAdjustments });
  // The breakdown's lines, each promotion row carrying what it is (its level, code and rule) and, for a share of an order
  // promotion, how big a part of it this line got.
  const byName = Object.fromEntries(spec.promos.map((p) => [p.name, p]));
  const LINES = BD.lines.map((l, i) => {
    const src = lines[i], tax1 = sum(l.tax.map((t) => t.amount));
    return { ...l, short: src.short, afterOwn: src.afterOwn, tax1, pays: r2(l.total + tax1), discount: sum([...l.promotions, ...l.orderShare].map((x) => x.amount)),
      rows: [...l.promotions.map((x) => ({ ...x, p: byName[x.name] })), ...l.orderShare.map((x) => { const p = byName[x.name], s = src.shares.find((y) => y.key === p.key); return { ...x, p, share: s && -x.amount / s.of }; })] };
  });
  const S = BD.shipping[0], shipPromo = S.promotions.map((x) => ({ ...x, p: byName[x.name] }));
  const SHIPPING = { ...S, method: ship.method, pays: r2(S.total + sum(S.tax.map((t) => t.amount))), rows: shipPromo };
  const ORDER = { ...spec.order, rate: TAX, promos: orderPromos, saved: r2(BD.totals.savings - BD.totals.promotions - BD.totals.orderPromotions - BD.totals.shippingPromotions) };
  return { BD, LINES, SHIPPING, ORDER, P };
}

const order = { customer: 'Avery Chen', store: 'Northwind Store', ship: 'Austin, TX' };
const shipping = { fee: 7.99, freeOver: 50, promo: 'freeship', method: 'Ground, 3 to 5 days' };
const FALL = { key: 'fall', level: 'item', name: 'Fall sale, 20% off', pct: 0.2, rule: '20% off socks and base layers, through October 31.' };
const TRAIL = { key: 'trail', level: 'order', name: '$20 off orders over $300', code: 'TRAIL20', off: 20, rule: 'Coupon TRAIL20. $20 off once the products come to $300 after their own promotions.' };
const FREE = { key: 'freeship', level: 'shipping', name: 'Free shipping over $50', rule: 'Ground shipping is free once the products come to $50.' };

// The order the other three prototypes use: a list-price saving, one item promotion, one coupon on the order.
export const SIMPLE = makeOrder({ order, rate: 0.0825, shipping, promos: [FALL, TRAIL, FREE], items: [
  { id: 'pack', short: 'Daypack', name: 'Ridge 28L daypack', sku: 'NW-3305', qty: 1, list: 129, price: 119 },
  { id: 'socks', short: 'Socks', name: 'Trek socks 3-pack', sku: 'NW-0912', qty: 2, price: 24, promos: ['fall'] },
  { id: 'jacket', short: 'Jacket', name: 'Packable down jacket', sku: 'NW-4480-M', qty: 1, price: 199 }] });

// A busy one: eight lines, five item promotions (the jacket has two), three on the order (one only on outerwear).
export const BUSY = makeOrder({ order, rate: 0.0825, shipping, promos: [FALL,
  { key: 'outer', level: 'item', name: 'Outerwear, 10% off', pct: 0.1, rule: '10% off jackets and shells this week.' },
  { key: 'member', level: 'item', name: 'Members: $5 off a jacket', off: 5, rule: 'Gold members take $5 off one jacket.' },
  { key: 'bottles', level: 'item', name: '3 bottles for the price of 2', each: 32, per: 3, rule: 'Every third insulated bottle is free.' },
  { key: 'bundle', level: 'item', name: 'Shoes with socks, $10 off', off: 10, rule: '$10 off trail shoes bought with a pack of socks.' },
  TRAIL,
  { key: 'gold', level: 'order', name: 'Gold member, 5% off', pct: 0.05, rule: 'Avery is a Gold member: 5% off everything, after the item promotions.' },
  { key: 'outer25', level: 'order', name: 'Spend $500, $25 off outerwear', off: 25, on: ['jacket', 'shell'], rule: 'Orders over $500 take $25 off their outerwear, spread over the jackets and shells in it.' },
  FREE], items: [
  { id: 'pack', short: 'Daypack', name: 'Ridge 28L daypack', sku: 'NW-3305', qty: 1, list: 129, price: 119 },
  { id: 'socks', short: 'Socks', name: 'Trek socks 3-pack', sku: 'NW-0912', qty: 2, price: 24, promos: ['fall'] },
  { id: 'jacket', short: 'Jacket', name: 'Packable down jacket', sku: 'NW-4480-M', qty: 1, price: 199, promos: ['outer', 'member'] },
  { id: 'base', short: 'Base layer', name: 'Merino base layer', sku: 'NW-2210', qty: 1, price: 69, promos: ['fall'] },
  { id: 'shoes', short: 'Shoes', name: 'Trail runner shoes', sku: 'NW-5120', qty: 1, price: 139, promos: ['bundle'] },
  { id: 'bottle', short: 'Bottles', name: 'Insulated bottle 1L', sku: 'NW-0711', qty: 3, price: 32, promos: ['bottles'] },
  { id: 'lamp', short: 'Headlamp', name: 'Headlamp 300', sku: 'NW-1180', qty: 1, list: 49, price: 45 },
  { id: 'shell', short: 'Rain shell', name: 'Storm rain shell', sku: 'NW-4471', qty: 1, price: 179, promos: ['outer'] }] });
