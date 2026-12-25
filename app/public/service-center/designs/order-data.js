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
// One new order for the three "what it costs" prototypes, as the store's cart holds it: the same rows Commerce writes
// (cart items, their promotion rows, the order-level promotion row, tax rows, a shipping charge), read by the app's own
// cartBreakdown() so every number here is what New order would show. Avery Chen, Northwind Store, Austin TX (8.25%).
import { cartBreakdown } from '../data/om-core-commerce.js';

const TAX = 0.0825, r2 = (n) => Math.round(n * 100) / 100;
const PACK = 'it-pack', SOCKS = 'it-socks', JACKET = 'it-jacket', SHIP = 'it-ship', GROUP = 'adj-trail20';

// What each promotion is, in the words an agent would use on the phone.
export const PROMOS = {
  fall: { key: 'fall', name: 'Fall sale, 20% off', level: 'item', rule: '20% off socks and base layers, through October 31. Applied by the store.', on: [SOCKS] },
  trail: { key: 'trail', name: '$20 off orders over $300', code: 'TRAIL20', level: 'order', rule: 'Coupon TRAIL20. Takes $20 off once the products come to $300 after their own promotions, spread over every line by what it comes to.' },
  ship: { key: 'ship', name: 'Free shipping over $50', level: 'shipping', rule: 'Ground shipping is free once the products come to $50.' },
};
const cause = (p) => ({ Name: p.name });

// Lines before the order-level promotion: the store's price, the quantity, the item's own promotion.
const raw = [
  { Id: PACK, short: 'Daypack', Name: 'Ridge 28L daypack', Sku: 'NW-3305', Quantity: 1, ListPrice: 129, SalesPrice: 119, own: 0 },
  { Id: SOCKS, short: 'Socks', Name: 'Trek socks 3-pack', Sku: 'NW-0912', Quantity: 2, ListPrice: 24, SalesPrice: 24, own: -9.6 },
  { Id: JACKET, short: 'Jacket', Name: 'Packable down jacket', Sku: 'NW-4480-M', Quantity: 1, ListPrice: 199, SalesPrice: 199, own: 0 },
];
const afterOwn = raw.map((x) => r2(x.SalesPrice * x.Quantity + x.own)), base = r2(afterOwn.reduce((a, b) => a + b, 0)), OFF = 20;
// The coupon spread by each line's value after its own promotion; the last line takes the rounding, as Commerce does.
let left = OFF;
const shares = raw.map((x, i) => { const s = i === raw.length - 1 ? r2(left) : r2(OFF * afterOwn[i] / base); left = r2(left - s); return -s; });

const items = [...raw.map((x, i) => ({ Id: x.Id, Type: 'Product', Name: x.Name, Product2Id: `p-${x.Id}`, Sku: x.Sku, Quantity: x.Quantity, ListPrice: x.ListPrice, SalesPrice: x.SalesPrice,
    TotalListPrice: r2(x.ListPrice * x.Quantity), TotalPrice: r2(x.SalesPrice * x.Quantity), TotalPromoAdjustmentAmount: r2(x.own + shares[i]), TotalPriceAfterAllAdjustments: r2(afterOwn[i] + shares[i]) })),
  { Id: SHIP, Type: 'Charge', Name: 'Shipping', Quantity: 1, SalesPrice: 7.99, TotalPrice: 7.99, TotalPromoAdjustmentAmount: -7.99 }];
const adjustments = [
  { CartItemId: SOCKS, AdjustmentTargetType: 'Item', TotalAmount: -9.6, PriceAdjustmentCause: cause(PROMOS.fall) },
  ...raw.map((x, i) => ({ CartItemId: x.Id, AdjustmentTargetType: 'Cart', WebCartAdjustmentGroupId: GROUP, TotalAmount: shares[i], PriceAdjustmentCause: cause(PROMOS.trail) })),
  { CartItemId: SHIP, AdjustmentTargetType: 'Item', TotalAmount: -7.99, PriceAdjustmentCause: cause(PROMOS.ship) }];
const taxes = [...items.filter((x) => x.Type === 'Product').map((x) => ({ CartItemId: x.Id, TaxRate: TAX, Amount: r2(x.TotalPriceAfterAllAdjustments * TAX) })),
  { CartItemId: SHIP, TaxRate: TAX, Amount: r2(7.99 * TAX) }, { CartItemId: SHIP, TaxRate: TAX, Amount: -r2(7.99 * TAX) }];
const tax = r2(taxes.reduce((a, t) => a + t.Amount, 0)), products = r2(items.filter((x) => x.Type === 'Product').reduce((a, x) => a + x.TotalPrice, 0));
const promo = r2(items.reduce((a, x) => a + (x.TotalPromoAdjustmentAmount || 0), 0));
const cart = { TotalProductAmount: products, TotalChargeAmount: 7.99, TotalPromoAdjustmentAmount: promo, TotalTaxAmount: tax, GrandTotalAmount: r2(products + 7.99 + promo + tax), CurrencyIsoCode: 'USD' };
const cartAdjustments = [{ Id: GROUP, AdjustmentTargetType: 'Cart', TotalAmount: -OFF, PriceAdjustmentCause: cause(PROMOS.trail), AdjustmentBasisReference: { CouponCode: PROMOS.trail.code } }];

export const BD = cartBreakdown({ cart, items, taxes, adjustments, cartAdjustments });

// The breakdown's lines with what the prototypes need around them: a short name, the value the coupon was spread by, and
// the line's total with its tax (the rows add up to the order's total).
export const LINES = BD.lines.map((l, i) => ({ ...l, short: raw[i].short, afterOwn: afterOwn[i], tax1: r2(l.tax.reduce((a, t) => a + t.amount, 0)), pays: r2(l.total + l.tax.reduce((a, t) => a + t.amount, 0)) }));
export const SHIPPING = { ...BD.shipping[0], method: 'Ground, 3 to 5 days', pays: r2(BD.shipping[0].total + BD.shipping[0].tax.reduce((a, t) => a + t.amount, 0)) };
export const ORDER = { base, off: OFF, customer: 'Avery Chen', store: 'Northwind Store', ship: 'Austin, TX', rate: TAX,
  saved: r2(BD.totals.savings - BD.totals.promotions - BD.totals.orderPromotions - BD.totals.shippingPromotions) };
// What a promotion took from a line (negative), or null where it doesn't apply.
export function takes(p, line) {
  if (p.level === 'item') return line.promotions.find((x) => x.name === p.name)?.amount ?? null;
  if (p.level === 'order') return line.orderShare.find((x) => x.name === p.name)?.amount ?? null;
  return null;
}
// How a line's share of the coupon was worked out, in a sentence.
export const shareWhy = (line) => `${line.short} comes to ${money(line.afterOwn)} after its own promotions, ${Math.round(line.afterOwn / base * 1000) / 10}% of the ${money(base)} the products come to, so it takes ${money(-takes(PROMOS.trail, line))} of the ${money(OFF)}.`;
export const money = (v) => Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export const pct = (r) => `${Math.round(r * 10000) / 100}%`;
