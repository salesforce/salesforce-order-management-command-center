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
// Service validation/payment facts, read before the action gate sends a change.
import { ID_RE } from '../../shared/data/om-reads.js';
import { bundlesOf, latestDelivery, MAIN_ROLES, ROLE_PAIRS } from '../../shared/data/om-bundles.js';
import { policyFor, deliveriesOf, discountedSince, currentPrincipalFlags, POLICY_ACTIONS, ADJUSTMENT_HISTORY_FIELDS, DISCOUNT_LINE_LIMIT, DISCOUNT_DETAIL_LIMIT, moneyState, MONEY_SETTLE_MS } from '../../shared/data/om-rules.js';
import { notFound, bad, idList } from '../../shared/data/om-core-util.js';

import { POLICY_SHIPMENT } from '../../shared/data/display-facts.js';

export function actionFacts(k) {
  const { soql, allRows, pick, ORDER_LINES } = k;
  const key = (x) => String(x || ''), n = (v) => Number(v) || 0;
  const policyBook = (...args) => k.policyBook(...args);
  const relRows = (...args) => k.relRows(...args);
  const bundleLine = (...args) => k.bundleLine(...args);
  const moneyFacts = (...args) => k.moneyFacts(...args);
  // What the write gate checks a request against (bundleCheck in om-bundles.js): the order's bundles, each line's quantity and
  // amount, which order line each fulfillment order line and return order line is for, and what each return order line
  // expects. An order with no part on it is answered from its lines alone. A fulfillment or return order the request acts on
  // must be on this order (the body names both), else 400: the bundles checked are always those of the order it changes.
  // A failed read throws: the gate then refuses, as it does when policies can't be read.
  async function bundleFacts(id, { fulfillmentOrderId = null, returnOrderId = null } = {}) {
    if (![id, fulfillmentOrderId ?? id, returnOrderId ?? id].every((x) => ID_RE.test(x || ''))) throw Object.assign(new Error('Bad Id'), { code: 400 });
    const none = { bundles: [], lines: {}, foLines: {}, returnLines: {}, returnExpected: {} };
    const f = await pick('OrderItemSummary', ['Id', 'Name', 'Product2.Name', 'TypeCode', 'Status', 'Quantity', 'QuantityOrdered', 'QuantityAvailableToCancel', 'QuantityAvailableToReturn',
      'QuantityAvailableToFulfill', 'QuantityAvailableToReship', 'TotalLineAmount', 'AdjustedLineAmount', 'MainOrderItemSummaryId', 'OrderSummaryId']);
    if (!f.includes('MainOrderItemSummaryId') || !f.includes('OrderSummaryId')) return none;
    const owner = fulfillmentOrderId ? ['FulfillmentOrder', fulfillmentOrderId, 'fulfillment order'] : returnOrderId ? ['ReturnOrder', returnOrderId, 'return order'] : null;
    const [all, own] = await Promise.all([allRows(f, 'OrderItemSummary', `OrderSummaryId = '${id}'`, ORDER_LINES), owner && soql(`SELECT Id, OrderSummaryId FROM ${owner[0]} WHERE Id = '${owner[1]}' LIMIT 1`)]);
    if (owner && String(own?.[0]?.OrderSummaryId || '').slice(0, 15) !== id.slice(0, 15)) throw Object.assign(new Error(`This ${owner[2]} isn’t on this order`), { code: 400 });
    const rows = all.filter((l) => (l.TypeCode ?? 'Product') === 'Product');
    if (!rows.some((l) => l.MainOrderItemSummaryId)) return none;
    const [rels, foF, roF] = await Promise.all([relRows(id), pick('FulfillmentOrderLineItem', ['Id', 'OrderItemSummaryId', 'FulfillmentOrderId']), pick('ReturnOrderLineItem', ['Id', 'OrderItemSummaryId', 'ReturnOrderId', 'QuantityExpected'])]);
    const [fol, rol] = await Promise.all([
      foF.includes('OrderItemSummaryId') && foF.includes('FulfillmentOrderId') ? allRows(foF, 'FulfillmentOrderLineItem', `FulfillmentOrder.OrderSummaryId = '${id}'`, ORDER_LINES) : [],
      roF.includes('OrderItemSummaryId') && roF.includes('ReturnOrderId') ? allRows(roF, 'ReturnOrderLineItem', `ReturnOrder.OrderSummaryId = '${id}'`, ORDER_LINES) : []]);
    const lines = rows.map(bundleLine), to = (xs) => Object.fromEntries(xs.filter((x) => x.OrderItemSummaryId).map((x) => [x.Id, x.OrderItemSummaryId]));
    return { bundles: bundlesOf(lines, rels), lines: Object.fromEntries(lines.map((l) => [l.id, { qty: l.qty ?? 0, amount: l.adjusted ?? l.lineAmount ?? 0 }])), foLines: to(fol), returnLines: to(rol),
      returnExpected: Object.fromEntries(rol.filter((x) => x.QuantityExpected != null).map((x) => [x.Id, Number(x.QuantityExpected)])) };
  }
  // A bundle product's parts, for adding one to an order (Edit): its default components in the catalog (ProductRelatedComponent),
  // with what the change order's relationship takes from each: whether its price is in the bundle's, how it scales, its roles,
  // and the component and relationship type it comes from.
  async function csBundleParts(productId) {
    const f = await pick('ProductRelatedComponent', ['Id', 'ChildProductId', 'ChildProduct.Name', 'ChildProduct.StockKeepingUnit', 'Quantity', 'DoesBundlePriceIncludeChild', 'QuantityScaleMethod',
      'ProductRelationshipTypeId', 'ParentProductRole', 'ChildProductRole', 'IsDefaultComponent', 'Sequence', 'ParentProductId']);
    if (!f.includes('ChildProductId') || !f.includes('ParentProductId')) return { parts: [] };
    const rows = await soql(`SELECT ${f.join(', ')} FROM ProductRelatedComponent WHERE ParentProductId = '${productId}'${f.includes('Sequence') ? ' ORDER BY Sequence' : ''} LIMIT 50`);
    return { parts: rows.filter((r) => r.ChildProductId && r.IsDefaultComponent !== false).map((r) => {
      const mainRole = MAIN_ROLES.includes(r.ParentProductRole) ? r.ParentProductRole : 'Bundle';
      return { productId: r.ChildProductId, name: r.ChildProduct?.Name ?? null, sku: r.ChildProduct?.StockKeepingUnit ?? null, quantity: Number(r.Quantity) || 1, included: r.DoesBundlePriceIncludeChild !== false,
        scale: r.QuantityScaleMethod === 'Constant' ? 'Constant' : 'Proportional', mainRole, partRole: ROLE_PAIRS[mainRole].includes(r.ChildProductRole) ? r.ChildProductRole : ROLE_PAIRS[mainRole][0],
        componentId: r.Id, relationshipTypeId: r.ProductRelationshipTypeId ?? null };
    }) };
  }

  async function readPolicyOrder(id) {
    const fields = await pick('OrderSummary', ['Id', 'OriginalOrderId', 'CurrencyIsoCode', 'OrderedDate', 'CreatedDate', 'SalesStoreId', 'TotalAdjustedProductAmount']);
    if (!fields.includes('Id')) throw notFound('Order Summaries are not available in this org');
    const [o] = await soql(`SELECT ${fields.join(', ')} FROM OrderSummary WHERE Id = '${id}'`);
    if (!o) throw notFound('Order Summary not found');
    return fields.includes('CurrencyIsoCode') ? { ...o, CurrencyIsoCode: o.CurrencyIsoCode ?? null } : o;
  }

  async function readPolicyRows(id, bundles, discounts) {
    const history = discounts ? ['OriginalOrderItem.UnitPrice', 'OriginalOrderItem.TotalLineAmount', 'OriginalOrderItem.Quantity'] : [];
    const [oisF, adjF, taxF, foliF, shF, foF] = await Promise.all([
      pick('OrderItemSummary', ['Id', 'Name', 'Product2Id', 'Product2.Name', 'TypeCode', 'Quantity', 'QuantityOrdered', 'QuantityAvailableToReturn', 'UnitPrice', 'TotalLineAmount', 'AdjustedLineAmount', ...history, 'OrderSummaryId', 'MainOrderItemSummaryId', 'CreatedDate']),
      discounts ? pick('OrderItemAdjustmentLineSummary', ADJUSTMENT_HISTORY_FIELDS) : [],
      discounts ? pick('OrderItemTaxLineItemSummary', ['Id', 'OrderItemSummaryId', 'Amount', 'OriginalOrderItemTaxLineItem.Amount', 'OriginalOrderItemTaxLineItem.OrderItem.OrderId']) : [],
      pick('FulfillmentOrderLineItem', ['Id', 'FulfillmentOrderId', 'OrderItemSummaryId']),
      pick('Shipment', POLICY_SHIPMENT),
      pick('FulfillmentOrder', ['Id', 'Status', 'StatusCategory', 'ClosedDate', 'OrderSummaryId'])]);
    const [lines, adjs, taxes, folis, ships, fos, components] = await Promise.all([
      oisF.includes('OrderSummaryId') ? allRows(oisF, 'OrderItemSummary', `OrderSummaryId = '${id}'`, discounts ? DISCOUNT_LINE_LIMIT + 1 : ORDER_LINES) : null,
      ADJUSTMENT_HISTORY_FIELDS.every((field) => adjF.includes(field)) ? allRows(adjF, 'OrderItemAdjustmentLineSummary', `OrderItemSummary.OrderSummaryId = '${id}'`, DISCOUNT_DETAIL_LIMIT + 1).catch(() => null) : null,
      taxF.includes('OrderItemSummaryId') && taxF.includes('Amount') ? allRows(taxF, 'OrderItemTaxLineItemSummary', `OrderItemSummary.OrderSummaryId = '${id}'`, DISCOUNT_DETAIL_LIMIT + 1).catch(() => null) : null,
      foliF.includes('FulfillmentOrderId') ? allRows(foliF, 'FulfillmentOrderLineItem', `FulfillmentOrder.OrderSummaryId = '${id}'`, ORDER_LINES) : [],
      shF.includes('FulfillmentOrderId') && shF.includes('OrderSummaryId') ? soql(`SELECT ${shF.join(', ')} FROM Shipment WHERE OrderSummaryId = '${id}' ORDER BY CreatedDate LIMIT 200`) : [],
      foF.includes('ClosedDate') && foF.includes('OrderSummaryId') ? soql(`SELECT ${foF.join(', ')} FROM FulfillmentOrder WHERE OrderSummaryId = '${id}' LIMIT 200`) : [],
      componentRows(bundles)]);
    return { lines, adjs, taxes, folis, ships, fos, components, taxF, oisF };
  }

  const policyNumber = (value) => value == null ? null : Number(value);

  function amountsByLine(rows) {
    const byLine = new Map();
    for (const row of rows || []) {
      if (!byLine.has(row.OrderItemSummaryId)) byLine.set(row.OrderItemSummaryId, []);
      byLine.get(row.OrderItemSummaryId).push({ id: row.Id, amount: policyNumber(row.Amount) });
    }
    return byLine;
  }

  function policyLines(lines, adjs, taxes, delivered) {
    const taxByLine = amountsByLine(taxes), adjustments = amountsByLine(adjs);
    return lines.map((l) => ({ id: l.Id, ...currentPrincipalFlags(l), name: l.Product2?.Name || l.Name || 'Item', type: l.TypeCode ?? 'Product', productId: l.Product2Id ?? null, partOf: l.MainOrderItemSummaryId ?? null,
      qty: policyNumber(l.Quantity ?? l.QuantityOrdered), returnable: policyNumber(l.QuantityAvailableToReturn) ?? 0, createdAt: l.CreatedDate ?? null,
      unitPrice: policyNumber(l.UnitPrice), lineAmount: policyNumber(l.TotalLineAmount), adjusted: policyNumber(l.AdjustedLineAmount), originalUnit: policyNumber(l.OriginalOrderItem?.UnitPrice), adjustments: adjustments.get(l.Id) || [], taxLines: taxByLine.get(l.Id) || [],
      deliveredAt: delivered[l.Id]?.at ?? null, delivery: delivered[l.Id]?.how ?? null }));
  }

  // A bundle's return window counts from when its last part arrived, for every line of it.
  async function setBundleDeliveries(id, lines, shaped, delivered) {
    if (lines.some((l) => l.MainOrderItemSummaryId)) {
      const own = lines.filter((l) => (l.TypeCode ?? 'Product') === 'Product').map((l) => ({ ...bundleLine(l), deliveredAt: delivered[l.Id]?.at ?? null }));
      const last = latestDelivery(bundlesOf(own, await relRows(id)), new Map(own.map((l) => [l.id, l])));
      for (const l of shaped) if (last.has(l.id)) l.deliveredAt = last.get(l.id);
    }
  }

  // An order as the policy checks need it, and nothing more: for the write gate (om-actions.js), which checks every return,
  // cancel (an edit's and a swap's lower quantities included) and discount against it before sending anything. Unlike the order page's read, nothing here is optional: a read
  // that fails throws, so the gate refuses rather than lets an unchecked change through. `bundles` are the main products the
  // change adds with parts: their catalog components come back as `components` (componentRows), which policyCheck() holds
  // the parts to (a real component never counts against the discount policy).
  async function policyFacts(id, { bundles = [], action } = {}) {
    if (!ID_RE.test(id || '')) throw Object.assign(new Error('Bad Id'), { code: 400 });
    // No policies to hold the change to (none in the org, or none this user can read): the order isn't read at all.
    const book = await policyBook();
    if (book.state !== 'ok') return { policyState: book.state, policy: null };
    const o = await readPolicyOrder(id), policy = policyFor(book, o.SalesStoreId);
    const discounts = !!policy?.adjust && (!action || POLICY_ACTIONS[action] === 'adjust');
    const { lines, adjs, taxes, folis, ships, fos, components, taxF, oisF } = await readPolicyRows(id, bundles, discounts);
    const delivered = deliveriesOf(folis, ships, fos);
    const shaped = policyLines(lines || [], adjs, taxes, delivered);
    await setBundleDeliveries(id, lines || [], shaped, delivered);
    return { order: { Id: o.Id, ...(Object.hasOwn(o, 'CurrencyIsoCode') && { CurrencyIsoCode: o.CurrencyIsoCode }), OrderedDate: o.OrderedDate ?? null, CreatedDate: o.CreatedDate ?? null, SalesStoreId: o.SalesStoreId ?? null, TotalAdjustedProductAmount: o.TotalAdjustedProductAmount ?? null },
      lines: shaped.filter((l) => l.type === 'Product'), charges: shaped.filter((l) => l.type !== 'Product'),
      policy, policyState: book.state, discounted: discounts ? discountedSince(o, lines, adjs, taxF.includes('OriginalOrderItemTaxLineItem.Amount') ? taxes : null, oisF) : null, components };
  }
  // The catalog components (ProductRelatedComponent) of these bundle products, as { parentId, childId }: none read when no
  // bundle is added, none in an org without the object (every part then counts). A read that fails throws.
  async function componentRows(bundles) {
    const ids = [...new Set((Array.isArray(bundles) ? bundles : []).filter((x) => typeof x === 'string' && ID_RE.test(x)))].slice(0, 100);
    if (!ids.length) return [];
    const f = await pick('ProductRelatedComponent', ['Id', 'ParentProductId', 'ChildProductId']);
    if (!f.includes('ParentProductId') || !f.includes('ChildProductId')) return [];
    const rows = await soql(`SELECT ParentProductId, ChildProductId FROM ProductRelatedComponent WHERE ParentProductId IN (${ids.map((x) => `'${x}'`).join(', ')}) LIMIT 2000`);
    return rows.filter((r) => r.ParentProductId && r.ChildProductId).map((r) => ({ parentId: r.ParentProductId, childId: r.ChildProductId }));
  }

  // Only the product lines on the newly placed exchange order can carry their store promotion through a raise.
  async function raiseLines(orderId, ids) {
    if (typeof orderId !== 'string' || !ID_RE.test(orderId) || !Array.isArray(ids) || !ids.length || ids.length > 20 || !ids.every((id) => typeof id === 'string' && ID_RE.test(id))) return bad('Bad exchange order or line Id');
    const list = ids.map((id) => `'${id}'`).join(', ');
    const rows = await soql(`SELECT Id, Product2Id, Quantity, UnitPrice, TotalLineAmount FROM OrderItemSummary WHERE OrderSummaryId = '${orderId}' AND TypeCode = 'Product' AND Id IN (${list}) LIMIT 20`);
    return rows.map((r) => ({ id: r.Id, productId: r.Product2Id, qty: r.Quantity, unitPrice: r.UnitPrice, lineAmount: r.TotalLineAmount }));
  }

  // The cards on file a payment can be taken on: the order's payment summaries whose payment method is an active card, each
  // with the gateway its token belongs to. Anything else (a gift card, a wallet, a card marked inactive) isn't offered.
  async function cardsOf(payments) {
    const ids = [...new Set((payments || []).map((p) => p.methodId).filter((x) => ID_RE.test(x || '')))];
    if (!ids.length) return [];
    const f = await pick('CardPaymentMethod', ['Id', 'PaymentGatewayId', 'Status']);
    if (!f.includes('PaymentGatewayId')) return [];
    const rows = await soql(`SELECT ${f.join(', ')} FROM CardPaymentMethod WHERE Id IN (${ids.map((x) => `'${x}'`).join(', ')}) LIMIT 50`);
    const gw = new Map(rows.filter((r) => !f.includes('Status') || r.Status === 'Active').map((r) => [key(r.Id), r.PaymentGatewayId]));
    return payments.filter((p) => gw.get(key(p.methodId))).map((p) => ({ paymentSummaryId: p.id, paymentMethodId: p.methodId, gatewayId: gw.get(key(p.methodId)), label: p.label }));
  }
  // The store's payment gateway (its StoreIntegratedService for payments: Integration is the PaymentGateway's Id), for a new card.
  async function storeGateway(storeId) {
    if (!ID_RE.test(storeId || '')) return null;
    const f = await pick('StoreIntegratedService', ['Id', 'StoreId', 'ServiceProviderType', 'Integration']);
    if (!f.includes('Integration') || !f.includes('StoreId')) return null;
    const [s] = await soql(`SELECT ${f.join(', ')} FROM StoreIntegratedService WHERE StoreId = '${storeId}'${f.includes('ServiceProviderType') ? " AND ServiceProviderType = 'Payment'" : ''} LIMIT 1`);
    return s?.Integration ?? null;
  }
  // The customer's holds from the last few minutes (MONEY_SETTLE_MS) that aren't on any order: one whose answer didn't come
  // back, or that couldn't be added and wasn't released. Missing on the order doesn't see them, so the gate refuses another
  // hold while one is there.
  async function looseHoldsOf(accountId) {
    if (!ID_RE.test(accountId || '')) return [];
    const f = await pick('PaymentAuthorization', ['Id', 'PaymentAuthorizationNumber', 'Amount', 'Balance', 'CreatedDate', 'AccountId', 'OrderPaymentSummaryId']);
    if (!['Id', 'Balance', 'CreatedDate', 'AccountId', 'OrderPaymentSummaryId'].every((x) => f.includes(x))) return [];
    const since = new Date(Date.now() - MONEY_SETTLE_MS).toISOString().slice(0, 19) + 'Z';
    const rows = await soql(`SELECT ${f.join(', ')} FROM PaymentAuthorization WHERE AccountId = '${accountId}' AND OrderPaymentSummaryId = null AND Balance > 0 AND CreatedDate > ${since} ORDER BY CreatedDate DESC LIMIT 5`);
    return rows.map((a) => ({ id: a.Id, number: a.PaymentAuthorizationNumber ?? null, amount: n(a.Amount ?? a.Balance), at: a.CreatedDate ?? null }));
  }
  // An order as the write gate holds a payment to (om-actions-payments.js): who pays, in what currency, on which cards or
  // gateway, and what's missing. Nothing is optional: a read that fails throws, so the gate refuses.
  async function paymentFacts(id) {
    if (!ID_RE.test(id || '')) throw Object.assign(new Error('Bad Id'), { code: 400 });
    const osF = await pick('OrderSummary', ['Id', 'AccountId', 'CurrencyIsoCode', 'OriginalOrderId', 'SalesStoreId', 'GrandTotalAmount', 'LastModifiedDate', 'OrderLifeCycleType']);
    if (!osF.includes('Id')) throw notFound('Order Summaries are not available in this org');
    const [o] = await soql(`SELECT ${osF.join(', ')} FROM OrderSummary WHERE Id = '${id}'`);
    if (!o) throw notFound('Order Summary not found');
    const factsForOrder = moneyFacts([o], { holds: true }).then((facts) => facts.get(o.Id) || null);
    const [facts, cards, gatewayId, looseHolds, currency] = await Promise.all([
      factsForOrder, factsForOrder.then((value) => cardsOf(value?.payments)),
      storeGateway(o.SalesStoreId), looseHoldsOf(o.AccountId),
      o.CurrencyIsoCode || k.currencyContext().then((context) => context.defaultCurrency),
    ]);
    return { orderSummaryId: o.Id, accountId: o.AccountId ?? null, currency, originalOrderId: o.OriginalOrderId ?? null, storeId: o.SalesStoreId ?? null,
      gatewayId, cards, money: facts ? moneyState(facts) : null, looseHolds };
  }

  async function fulfillmentOrderState(id) {
    if (!ID_RE.test(id || '')) throw bad('Bad Id');
    // Query directly so a cold describe cannot hide an expired or refused session.
    const [fo] = await soql(`SELECT Status, StatusCategory, LastModifiedDate FROM FulfillmentOrder WHERE Id = '${id}' LIMIT 1`);
    return fo ? { status: fo.Status, category: fo.StatusCategory, modifiedAt: fo.LastModifiedDate } : null;
  }

  async function reshipFacts(ids) {
    if (!Array.isArray(ids) || !ids.length || !ids.every((id) => ID_RE.test(id || ''))) throw bad('Bad Id');
    const rows = await soql(`SELECT Id, OrderSummaryId, OrderSummary.AccountId, QuantityOrdered, QuantityAvailableToReship FROM OrderItemSummary WHERE Id IN (${idList(ids)})`);
    return rows.map((row) => ({ id: row.Id, order: row.OrderSummaryId, account: row.OrderSummary?.AccountId, ordered: row.QuantityOrdered, available: row.QuantityAvailableToReship }));
  }

  return { policyFacts, raiseLines, bundleFacts, csBundleParts, cardsOf, storeGateway, paymentFacts, fulfillmentOrderState, reshipFacts,
    routes: [[/^\/api\/cs\/bundle\/([^/]+)$/, (m) => (ID_RE.test(m[1]) ? csBundleParts(m[1]) : bad('Bad Id'))]] };
}
