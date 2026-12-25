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
// A tax line on csOrder names the discount it belongs to (a discount's own, negative tax line), and an org without the field reads as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), L = id18('10u', 1), ADJ = id18('10v', 1), T1 = id18('10w', 1), T2 = id18('10w', 2);
const TAX = [...f('Id', 'Name', 'Type', 'Rate', 'Amount', 'TaxEffectiveDate'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')];
const schema = (withAdj) => ({
  OrderSummary: [...f('Id', 'OrderNumber', 'Status', 'OrderLifeCycleType', 'CurrencyIsoCode', 'GrandTotalAmount'), ref('AccountId', 'Account', 'Account')],
  OrderItemSummary: [...f('Id', 'Name', 'TypeCode', 'Status', 'Quantity', 'UnitPrice', 'TotalLineAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  OrderItemTaxLineItemSummary: withAdj ? [...TAX, ref('OrderItemAdjustmentLineSummaryId', 'OrderItemAdjustmentLineSummary', 'OrderItemAdjustmentLineSummary')] : TAX,
  OrderItemAdjustmentLineSummary: [...f('Id', 'Name', 'Amount'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
});
const queries = (withAdj) => [
  [/FROM OrderSummary WHERE Id/, [{ Id: OS, OrderNumber: '00001', Status: 'Approved', OrderLifeCycleType: 'MANAGED', CurrencyIsoCode: 'USD', GrandTotalAmount: 100 }]],
  [/FROM OrderItemSummary WHERE OrderSummaryId/, [{ Id: L, Name: 'Tent', TypeCode: 'Product', Status: 'ORDERED', Quantity: 1, UnitPrice: 100, TotalLineAmount: 100, OrderSummaryId: OS }]],
  [/FROM OrderItemTaxLineItemSummary/, [
    { Id: T1, Name: 'Sales', Type: 'Estimated', Rate: 0.08, Amount: 2.6, OrderItemSummaryId: L },
    { Id: T2, Name: 'Product Adjustment Tax', Type: 'Estimated', Rate: 0.08, Amount: -0.41, OrderItemSummaryId: L, ...(withAdj && { OrderItemAdjustmentLineSummaryId: ADJ }) }]],
  [/FROM OrderItemAdjustmentLineSummary/, [{ Id: ADJ, Name: 'Promo', Amount: -5, OrderItemSummaryId: L }]],
];

test('a discount’s own tax line names its discount', async () => {
  const s = schema(true);
  const { core } = fakeOrg({ objects: Object.keys(s), schema: s, queries: queries(true) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.lines[0].taxLines.map((t) => [t.id, t.adjustmentId]), [[T1, null], [T2, ADJ]]);
});

test('an org without the field reads as before', async () => {
  const s = schema(false);
  const { core } = fakeOrg({ objects: Object.keys(s), schema: s, queries: queries(false) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.lines[0].taxLines.map((t) => [t.id, t.amount, t.adjustmentId]), [[T1, 2.6, null], [T2, -0.41, null]]);
});

test('a delivery method names its charge product', async () => {
  const run = async (withProduct) => {
    const s = { ...schema(false), OrderDeliveryMethod: [...f('Id', 'Name'), ...(withProduct ? [ref('ProductId', 'Product', 'Product2')] : [])], Product2: f('Id', 'Name') };
    const { core } = fakeOrg({ objects: Object.keys(s), schema: s, queries: [[/FROM OrderDeliveryMethod/, [{ Id: 'M1', Name: 'Ground', ...(withProduct && { ProductId: 'P1', Product: { Name: 'Shipping' } }) }]], ...queries(false)] });
    return (await core.route(`/api/cs/order/${OS}`)).deliveryMethods;
  };
  assert.deepEqual(await run(true), [{ id: 'M1', name: 'Ground', productId: 'P1', productName: 'Shipping' }]);
  assert.deepEqual(await run(false), [{ id: 'M1', name: 'Ground', productId: null, productName: null }]);
});
