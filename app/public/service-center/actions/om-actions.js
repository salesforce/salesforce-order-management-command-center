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
// OM Service Console's write layer: the one place the customer service app changes data. It runs in Node (server.mjs) and in the
// browser (om-browser.js); inside Salesforce the SomServiceActions Apex class implements the same operations. Each operation is
// a fixed sequence of calls to the org's own Order Management and Commerce APIs, the ones its screen flows use (Cancel Item,
// Discount Item, Order on Behalf Of, Return Item, RMA Return, Exchanges with RMA, Create Fulfillment Order). Inputs are checked
// first, every call is matched against ALLOWED (or, for the record writes, against their shapes) before it's sent, and a
// submit needs `confirm: true`. The returns, fulfillment and record-page operations live in their own modules, which get this file's checked
// send functions and nothing else. om-core.js and the Salesforce Order Management Operations Console page must never import this file.
import { ID_RE } from '../../shared/data/om-reads.js';
import { controlSpaces } from '../../shared/data/om-core-util.js';
import { CUSTOMER_FIELDS, customerRecords, changeLineTotal, POLICY_ACTIONS, policyCheck, STATUS_RE, WAREHOUSE_STATUS, RETURN_NOT_SET, fulfillmentStatusAllowed, MONEY_SETTLE_MS, SKU_RE } from '../../shared/data/om-rules.js';
import { returnOps } from './om-actions-returns.js';
import { moneyOps } from './om-actions-money.js';
import { fulfillmentOps } from './om-actions-fulfillment.js';
import { recordOps } from './om-actions-records.js';
import { TRACKING_URL } from '../data/tracking-link.js';
export { TRACKING_URL };
import { paylinkOps } from './om-actions-paylinks.js';
import { paymentKit, paymentOps } from './om-actions-payments.js';
import { bundleCheck, BUNDLE_OPS, MAIN_ROLES, ROLE_PAIRS } from '../../shared/data/om-bundles.js';

const ID = '[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?';
const OS = `/commerce/order-management/order-summaries/${ID}`, WS = `/commerce/webstores/${ID}`;
// A checkout runs as the agent on the customer's behalf, so it always names the customer as the effective account.
const EA = `\\?effectiveAccountId=${ID}`;
export const ALLOWED = [
  ['POST', new RegExp(`^${OS}/actions/(preview-cancel|submit-cancel|preview-return|submit-return|adjust-item-preview|adjust-item-submit|preview-change|submit-change|create-credit-memo|ensure-payment-credit)$`)],
  ['POST', new RegExp(`^${OS}/async-actions/(ensure-refunds-async|ensure-funds-async)$`)],
  ['POST', /^\/commerce\/returns\/return-orders$/],
  ['POST', new RegExp(`^/commerce/returns/return-orders/${ID}/actions/return-items$`)],
  ['POST', /^\/commerce\/fulfillment\/fulfillment-orders$/],
  ['POST', new RegExp(`^/commerce/fulfillment/fulfillment-orders/${ID}/actions/cancel-item$`)],
  ['POST', /^\/actions\/standard\/(registerGuestBuyer|createCart|addCartItem|updateCartItem|deleteCart|orderToCartAction|priceCart|createInvRsvForCart|deleteInvRsvForCart|previewCartToExchangeOrder|submitCartToExchangeOrder)$/],
  ['GET', new RegExp(`^${WS}/carts/current${EA}$`)],
  ['POST', new RegExp(`^${WS}/checkouts${EA}$`)],
  ['GET', new RegExp(`^${WS}/checkouts/${ID}${EA}$`)],
  ['PATCH', new RegExp(`^${WS}/checkouts/${ID}${EA}$`)],
  ['POST', new RegExp(`^${WS}/checkouts/${ID}/(payments|orders)${EA}$`)],
  ['POST', new RegExp(`^${WS}/payments/token${EA}$`)],
  // Take the payment (om-actions-payments.js): a new card's token, a hold on the order's account, the hold's release, and the
  // hold added to the order as a payment summary.
  ['POST', /^\/commerce\/payments\/payment-methods$/],
  ['POST', /^\/commerce\/payments\/authorizations$/],
  ['POST', new RegExp(`^/commerce/payments/authorizations/${ID}/reversals$`)],
  ['POST', /^\/commerce\/order-management\/order-payment-summaries$/],
];
export const allowed = (method, path) => ALLOWED.some(([m, re]) => m === method && re.test(path));

// ---------- the three record writes ----------
// Order Management has no API for a reship or for a return order's status, so these are written as records, each in the one
// shape its flow writes (Create Reship Order; Exchanges with RMA). A new customer is a record too: a person account, or a
// business account and its contact (customerRecords in om-rules.js). Nothing else is ever sent to sObjects, and these three
// are checked field by field: any other field, value or step is refused.
export const RESHIP_FIELDS = ['AccountId', 'OrderSummaryId', 'DeliveryMethodId', 'FulfilledFromLocationId', 'Type', 'Status', 'IsReship', 'FulfilledToName', 'FulfilledToStreet',
  'FulfilledToCity', 'FulfilledToState', 'FulfilledToPostalCode', 'FulfilledToCountry', 'FulfilledToEmailAddress', 'FulfilledToPhone'];
export const RESHIP_LINE_FIELDS = ['FulfillmentOrderId', 'OrderItemSummaryId', 'OriginalQuantity', 'Quantity', 'TotalLineAmount', 'Type', 'TypeCode'];
const SOBJECT = (o, rest = '') => new RegExp(`^/services/data/v\\d{2,3}\\.\\d/sobjects/${o}${rest}$`);
const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const only = (o, keys) => plain(o) && Object.keys(o).every((k) => keys.includes(k));
const idOk = (v) => typeof v === 'string' && ID_RE.test(v);
function cartMutationId(action, input) {
  switch (action) {
    case 'addCartItem':
    case 'updateCartItem':
    case 'deleteCart': return input.cartStateOrId;
    case 'priceCart': return input.cartId;
    case 'createInvRsvForCart':
    case 'deleteInvRsvForCart': return input.activeCartOrId;
    case 'submitCartToExchangeOrder': return input.submitCartToExchangeOrderInput?.exchangeCartId;
    default: return null;
  }
}
const textOk = (v, max = 255) => v == null || (typeof v === 'string' && v.length <= max);
// A reship is one block per location it ships from: a Draft reship, its lines, then Allocated. The first block's references
// are fo, l1…, alloc; the k-th's fo_k, l1_k…, alloc_k. The blocks are one reship split by location: the same in every field
// but the location (and its type), each from a location of its own. At most 100 lines in all.
const RESHIP_SAME = RESHIP_FIELDS.filter((k) => k !== 'FulfilledFromLocationId' && k !== 'Type');
function reshipShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest)) return false;
  const steps = body.compositeRequest, heads = [];
  let i = 0, total = 0;
  while (i < steps.length) {
    const s = heads.length ? `_${heads.length + 1}` : '', fo = steps[i], f = fo?.body;
    if (!only(fo, ['method', 'url', 'referenceId', 'body']) || fo.method !== 'POST' || !SOBJECT('FulfillmentOrder').test(fo.url) || fo.referenceId !== `fo${s}` || !only(f, RESHIP_FIELDS)) return false;
    if (f.IsReship !== true || f.Status !== 'Draft' || ![f.AccountId, f.OrderSummaryId, f.DeliveryMethodId, f.FulfilledFromLocationId].every(idOk)) return false;
    if (!['Type', 'FulfilledToName', 'FulfilledToStreet', 'FulfilledToCity', 'FulfilledToState', 'FulfilledToPostalCode', 'FulfilledToCountry', 'FulfilledToEmailAddress', 'FulfilledToPhone'].every((k) => textOk(f[k]))) return false;
    const lineOk = (x, n) => only(x, ['method', 'url', 'referenceId', 'body']) && x.method === 'POST' && SOBJECT('FulfillmentOrderLineItem').test(x.url) && x.referenceId === `l${n + 1}${s}`
      && only(x.body, RESHIP_LINE_FIELDS) && x.body.FulfillmentOrderId === `@{fo${s}.id}` && idOk(x.body.OrderItemSummaryId) && x.body.TotalLineAmount === 0
      && Number.isInteger(x.body.Quantity) && x.body.Quantity > 0 && Number.isInteger(x.body.OriginalQuantity) && x.body.OriginalQuantity >= x.body.Quantity && textOk(x.body.Type, 40) && textOk(x.body.TypeCode, 40);
    let j = i + 1;
    while (j < steps.length && SOBJECT('FulfillmentOrderLineItem').test(String(steps[j]?.url ?? ''))) j++;
    const lines = steps.slice(i + 1, j), alloc = steps[j];
    if (!lines.length || !lines.every(lineOk)) return false;
    if (!(only(alloc, ['method', 'url', 'referenceId', 'body']) && alloc.method === 'PATCH' && SOBJECT('FulfillmentOrder', `/@\\{fo${s}\\.id\\}`).test(alloc.url) && alloc.referenceId === `alloc${s}`
      && only(alloc.body, ['Status']) && alloc.body.Status === 'Allocated')) return false;
    heads.push(f); total += lines.length; i = j + 1;
  }
  return heads.length > 0 && total <= 100 && heads.every((f) => RESHIP_SAME.every((k) => f[k] === heads[0][k]))
    && new Set(heads.map((f) => f.FulfilledFromLocationId)).size === heads.length;
}
// A new customer, all or nothing: one step (a person account) or two (a business account, then its contact on it). A step
// may carry one header, the duplicate rule header that lets the org save past a rule that only alerts (Create anyway).
export const DUP_HEADER = { 'Sforce-Duplicate-Rule-Header': 'allowSave=true' };
function customerShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest)) return false;
  const steps = body.compositeRequest, [a, c] = steps;
  if (steps.length < 1 || steps.length > 2) return false;
  const stepOk = (x, obj, ref, fields) => only(x, ['method', 'url', 'referenceId', 'body', 'httpHeaders']) && x.method === 'POST' && SOBJECT(obj).test(x.url) && x.referenceId === ref
    && (x.httpHeaders === undefined || (only(x.httpHeaders, Object.keys(DUP_HEADER)) && x.httpHeaders['Sforce-Duplicate-Rule-Header'] === DUP_HEADER['Sforce-Duplicate-Rule-Header']))
    && only(x.body, fields) && Object.values(x.body).every((v) => typeof v === 'string' && v && v.length <= 255);
  if (!stepOk(a, 'Account', 'acct', steps.length === 1 ? CUSTOMER_FIELDS.person : CUSTOMER_FIELDS.business) || (a.body.RecordTypeId !== undefined && !idOk(a.body.RecordTypeId))) return false;
  if (steps.length === 1) return !!a.body.LastName;
  return !!a.body.Name && stepOk(c, 'Contact', 'con', ['AccountId', ...CUSTOMER_FIELDS.contact]) && c.body.AccountId === '@{acct.id}' && !!c.body.LastName;
}
// ---------- the record pages' writes ----------
// Order Management has no API for a process exception's lifecycle, a fulfillment order's warehouse status or a return order's
// status and expected quantities, so the record pages write them, each in one shape (om-actions-records.js builds them):
//   a process exception's Status, Description (the agent's note goes on the end) and CaseId; or a new case for it and the
//   exception tied to it, all or nothing;
//   a fulfillment order's Status, short of the warehouse's own steps (fulfilled, shipped, closed) and of cancelling, which goes
//   through cancel-item so the org's transfer-back automation runs (Fulfilled is set only by Mark fulfilled, in its own shape);
//   a return order's Status and Description, never to Pending Exchange (an exchange's own) or Closed (closing runs the org's
//   flow, which returns and refunds whatever is still on it: a return order closes by being received); and its lines'
//   QuantityExpected.
export { STATUS_RE, WAREHOUSE_STATUS, RETURN_NOT_SET }; // om-rules.js, shared with the record pages
export const NOTE_MAX = 32000;
export const CASE_FIELDS = ['Subject', 'Description', 'Priority', 'AccountId'];
const statusOk = (v) => v === undefined || (typeof v === 'string' && STATUS_RE.test(v));
const some1 = (o) => plain(o) && Object.keys(o).length > 0;
function exceptionBody(b, caseRef = false) {
  return some1(b) && only(b, ['Status', 'Description', 'CaseId']) && statusOk(b.Status) && textOk(b.Description, NOTE_MAX)
    && (caseRef ? b.CaseId === '@{case.id}' : b.CaseId === undefined || idOk(b.CaseId));
}
const SOBJECT_ID = (o) => SOBJECT(o, `/${ID}`);
const stepOf = (x, method, re, ref) => only(x, ['method', 'url', 'referenceId', 'body']) && x.method === method && re.test(x.url) && x.referenceId === ref;
// A new case for an exception, and the exception tied to it.
function caseShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest) || body.compositeRequest.length !== 2) return false;
  const [c, pe] = body.compositeRequest;
  return stepOf(c, 'POST', SOBJECT('Case'), 'case') && only(c.body, CASE_FIELDS) && typeof c.body.Subject === 'string' && !!c.body.Subject.trim() && textOk(c.body.Subject)
    && textOk(c.body.Description, NOTE_MAX) && statusOk(c.body.Priority) && idOk(c.body.AccountId)
    && stepOf(pe, 'PATCH', SOBJECT_ID('ProcessException'), 'pe') && exceptionBody(pe.body, true);
}
// A return order's lines brought down to what's still expected back: one step per line.
function expectedShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest)) return false;
  const steps = body.compositeRequest;
  return steps.length >= 1 && steps.length <= 100 && steps.every((x, i) => stepOf(x, 'PATCH', SOBJECT_ID('ReturnOrderLineItem'), `q${i + 1}`)
    && only(x.body, ['QuantityExpected']) && Number.isInteger(x.body.QuantityExpected) && x.body.QuantityExpected >= 1 && x.body.QuantityExpected <= 9999);
}
// A fulfillment order closed as Fulfilled (Mark fulfilled, om-actions-fulfillment.js), all or nothing. With a shipment: the
// fulfillment order read (fo), its Shipment (ship), one ShipmentItem per line (i1…), then Fulfilled (done); without one, done
// alone. The shipment's order, location, delivery method and ship-to are the fulfillment order's own, which the org copies from
// the read (SHIPMENT_COPY, as "@{fo.<field>}"), so no address passes through the page. Fulfilled is the one warehouse status
// this app sets, and only in this shape: the org's flow then invoices the fulfillment order and collects its payment.
export const FULFILLED = 'Fulfilled';
export const SHIPMENT_COPY = { OrderSummaryId: 'OrderSummaryId', SourceLocationId: 'FulfilledFromLocationId', DeliveryMethodId: 'DeliveryMethodId', ShipToName: 'FulfilledToName',
  ShipToStreet: 'FulfilledToStreet', ShipToCity: 'FulfilledToCity', ShipToState: 'FulfilledToState', ShipToPostalCode: 'FulfilledToPostalCode', ShipToCountry: 'FulfilledToCountry' };
export const SHIPMENT_FIELDS = ['FulfillmentOrderId', 'Status', 'TrackingNumber', 'Provider', 'TrackingUrl', 'ExpectedDeliveryDate', ...Object.keys(SHIPMENT_COPY)];
export const SHIPMENT_ITEM_FIELDS = ['ShipmentId', 'FulfillmentOrderLineItemId', 'OrderItemSummaryId', 'Product2Id', 'Quantity'];
// What the read asks for: the fulfillment order's fields the shipment copies, each once.
export const SHIPMENT_READ = `?fields=${[...new Set(Object.values(SHIPMENT_COPY))].join(',')}`;
// A tracking link, and an expected delivery: a day, sent at noon UTC so it's the same day wherever it's read.
export const DELIVERY_DAY = /^\d{4}-\d{2}-\d{2}T12:00:00\.000Z$/;
function fulfilShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest)) return false;
  const steps = body.compositeRequest, done = steps.at(-1);
  if (!stepOf(done, 'PATCH', SOBJECT_ID('FulfillmentOrder'), 'done') || !only(done.body, ['Status']) || done.body.Status !== FULFILLED) return false;
  if (steps.length === 1) return true;
  const [read, ship, ...rest] = steps, items = rest.slice(0, -1), fo = done.url.split('/').pop(), s = ship?.body;
  if (!(only(read, ['method', 'url', 'referenceId']) && read.method === 'GET' && read.referenceId === 'fo' && read.url === `${done.url}${SHIPMENT_READ}`)) return false;
  if (!stepOf(ship, 'POST', SOBJECT('Shipment'), 'ship') || !only(s, SHIPMENT_FIELDS) || s.FulfillmentOrderId !== fo || s.Status !== 'Shipped'
    || !Object.entries(SHIPMENT_COPY).every(([k, f]) => s[k] === `@{fo.${f}}`)) return false;
  if (!textOk(s.TrackingNumber) || !statusOk(s.Provider) || !(s.TrackingUrl === undefined || (typeof s.TrackingUrl === 'string' && TRACKING_URL.test(s.TrackingUrl)))
    || !(s.ExpectedDeliveryDate === undefined || (typeof s.ExpectedDeliveryDate === 'string' && DELIVERY_DAY.test(s.ExpectedDeliveryDate)))) return false;
  return items.length >= 1 && items.length <= 100 && new Set(items.map((x) => x?.body?.FulfillmentOrderLineItemId)).size === items.length
    && items.every((x, i) => stepOf(x, 'POST', SOBJECT('ShipmentItem'), `i${i + 1}`) && only(x.body, SHIPMENT_ITEM_FIELDS) && x.body.ShipmentId === '@{ship.id}'
      && idOk(x.body.FulfillmentOrderLineItemId) && idOk(x.body.OrderItemSummaryId) && (x.body.Product2Id === undefined || idOk(x.body.Product2Id))
      && Number.isInteger(x.body.Quantity) && x.body.Quantity >= 1 && x.body.Quantity <= 9999);
}
// ---------- a B2C Commerce product Salesforce has no product for ----------
// Order Management finds a B2C Commerce product's Salesforce product by its SKU (Product2.StockKeepingUnit), and a cart takes
// only a Salesforce product, so New order, Edit, Swap and Exchange make one for each SKU of a product that has none, all or
// nothing, as B2C Commerce's own connector makes them when an order comes in: B2C Commerce's name (as its description too),
// its SKU as the product code, active. Nothing else: no price (B2C Commerce prices it), no category, no parent.
export const PRODUCT_FIELDS = ['Name', 'Description', 'StockKeepingUnit', 'ProductCode', 'IsActive'];
export const PRODUCTS_MAX = 100;
export { SKU_RE }; // om-rules.js, shared with the read model
function productShape(body) {
  if (!only(body, ['allOrNone', 'compositeRequest']) || body.allOrNone !== true || !Array.isArray(body.compositeRequest)) return false;
  const steps = body.compositeRequest;
  return steps.length >= 1 && steps.length <= PRODUCTS_MAX && new Set(steps.map((x) => String(x?.body?.StockKeepingUnit).toLowerCase())).size === steps.length
    && steps.every((x, i) => stepOf(x, 'POST', SOBJECT('Product2'), `p${i + 1}`) && only(x.body, PRODUCT_FIELDS) && PRODUCT_FIELDS.every((k) => k in x.body)
      && typeof x.body.Name === 'string' && !!x.body.Name.trim() && x.body.Name.length <= 255 && x.body.Description === x.body.Name
      && typeof x.body.StockKeepingUnit === 'string' && SKU_RE.test(x.body.StockKeepingUnit) && x.body.ProductCode === x.body.StockKeepingUnit && x.body.IsActive === true);
}
// ---------- a product's picture ----------
// The order page shows each line's picture from Order Management's details; a store whose details can't answer shows the one
// saved on the product instead (csPicture in om-core-commerce.js). So once the page has shown a details picture, it saves it
// on the product in the background, by the user's decision (2026-10-28): DisplayUrl only, only on a product that has none,
// only the details' own https address, which the gate reads itself (pictureFacts) and the page must name the same.
export const PICTURE_RE = /^https:\/\/[^\s"'<>]+$/i;
export const PICTURE_MAX = 1000; // Product2.DisplayUrl is a URL(1000)
const pictureOk = (u) => typeof u === 'string' && u.length <= PICTURE_MAX && PICTURE_RE.test(u);
// ---------- a Pay Now link for a cart ----------
// OM Service Console's New order can send the customer a Pay Now link (a Salesforce Payments PaymentLink of type CheckoutWithOrder)
// in place of taking a card. The one record the app creates is that link, single use, for the cart and its customer's account
// only: no amount (Payments takes the cart's), never a tax amount, and PaymentUrl and PaymentLinkNumber are Payments' own. It
// expires in the choices below, at most a week. Disabling is the one other write: Status to Disabled, nothing else.
export const PAYLINK_FIELDS = ['Type', 'CartId', 'AccountId', 'UsageType', 'Status', 'ExpiryTime', 'CurrencyIsoCode', 'IsBusinessAccountPayment', 'PaymentMethodSetId'];
export const EXPIRES = { '24h': 24 * 36e5, '3d': 72 * 36e5, '7d': 168 * 36e5 };
const EXPIRY_SLACK = 10 * 60e3; // the clock difference between this page and the server, and the time the checks take
function paylinkShape(body) {
  if (!only(body, PAYLINK_FIELDS) || !PAYLINK_FIELDS.filter((k) => k !== 'PaymentMethodSetId').every((k) => k in body)) return false;
  const at = typeof body.ExpiryTime === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(body.ExpiryTime) ? Date.parse(body.ExpiryTime) : NaN, now = Date.now();
  return body.Type === 'CheckoutWithOrder' && idOk(body.CartId) && idOk(body.AccountId) && body.UsageType === 'SingleUse' && body.Status === 'Active'
    && at > now && at <= now + EXPIRES['7d'] + EXPIRY_SLACK && typeof body.CurrencyIsoCode === 'string' && /^[A-Z]{3}$/.test(body.CurrencyIsoCode)
    && typeof body.IsBusinessAccountPayment === 'boolean' && (body.PaymentMethodSetId === undefined || idOk(body.PaymentMethodSetId));
}
export function recordWrite(method, path, body) {
  if (method === 'POST' && path === '/sobjects/PaymentLink') return paylinkShape(body);
  if (method === 'POST' && path === '/composite') return reshipShape(body) || customerShape(body) || caseShape(body) || expectedShape(body) || fulfilShape(body) || productShape(body);
  if (method !== 'PATCH') return false;
  const on = (o) => new RegExp(`^/sobjects/${o}/${ID}$`).test(path);
  if (on('ReturnOrder')) return some1(body) && only(body, ['Status', 'Description']) && statusOk(body.Status) && !RETURN_NOT_SET.test(body.Status ?? '') && textOk(body.Description, NOTE_MAX);
  if (on('Product2')) return only(body, ['DisplayUrl']) && pictureOk(body.DisplayUrl);
  if (on('FulfillmentOrder')) return only(body, ['Status']) && typeof body.Status === 'string' && STATUS_RE.test(body.Status) && !WAREHOUSE_STATUS.test(body.Status);
  if (on('ProcessException')) return exceptionBody(body);
  if (on('PaymentLink')) return only(body, ['Status']) && body.Status === 'Disabled';
  return false;
}
// Every call the app may send: an allowlisted API call, or one of the record writes in its shape.
export const permitted = (method, path, body) => allowed(method, path) || recordWrite(method, path, body);

const fail = (message, code = 400, details) => Object.assign(new Error(message), { code, details });
const refused = () => fail('Refused: not a call this app makes', 400);

// ---------- input checks ----------
const anId = (v, what) => { if (typeof v !== 'string' || !ID_RE.test(v)) throw fail(`Bad ${what} Id`); return v; };
const whole = (v, what, min = 1, max = 9999) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw fail(`${what} must be a whole number from ${min} to ${max}`);
  return n;
};
const quoteAmount = (v, what) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < 0 || n > 1e9) throw fail(`${what} must be an amount of 0 or more`);
  return n;
};
const money = (v, what) => round2(quoteAmount(v, what));
const words = (v, what, { max = 255, required = true } = {}) => {
  const s = controlSpaces(v).trim();
  if (required && !s) throw fail(`${what} is required`);
  if (s.length > max) throw fail(`${what} is too long (${max} characters at most)`);
  return s;
};
// A line's own reason, where the agent gave one; else the action's reason, which every line takes. Checked like it.
const lineReason = (l, fallback, what = 'Reason') => (l?.reason == null || l.reason === '' ? fallback : words(l.reason, what));
// The most lines one cancel takes; every other action takes 100. The service page's Cancel panel keeps to the same number.
export const CANCEL_LINES = 2000;
// The most parts one change order takes (each line, new line and part, relationship, ship-to, tax line and discount). The
// service page's Edit counts the same before Preview.
export const CHANGE_PARTS_MAX = 100;
const some = (v, what, max = 100) => {
  if (!Array.isArray(v) || !v.length) throw fail(`Choose at least one ${what}`);
  if (v.length > max) throw fail(`At most ${max} ${what}s at a time`);
  return v;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, PHONE = /^[+\d][\d\s().-]{3,}$/;
// Who a B2C Commerce order is for (the checkout's contactInfo): an email it can reach, and a phone number when there is one.
function contact(c) {
  const email = words(c?.email, 'Email', { max: 120 }), phone = words(c?.phone, 'Phone', { max: 40, required: false });
  if (!EMAIL.test(email)) throw fail('Check the email address');
  if (phone && !PHONE.test(phone)) throw fail('Check the phone number');
  return { email, ...(phone && { phoneNumber: phone }), firstName: words(c?.firstName, 'First name', { max: 80, required: false }) || undefined,
    lastName: words(c?.lastName, 'Last name', { max: 80 }) };
}
const once = (ids, what) => { if (new Set(ids).size !== ids.length) throw fail(`The same ${what} appears twice`); };
const confirmed = (b) => { if (b.confirm !== true) throw fail('Preview the change and confirm it before submitting'); };
const round2 = (n) => Math.round(n * 100) / 100;

// Where the agent sends the money: payment credits (against a credit memo) and refunds, each to one of the order's payment
// methods (OrderPaymentSummary). Order Management decides when there is none. A credit needs a credit memo, so a change that
// makes none (`credit` false) can only refund.
const where = (v, { credit }) => {
  if (v == null) return null;
  if (!plain(v) || !only(v, ['credits', 'refunds'])) throw fail('Say where the money goes with credits and refunds only');
  const amountOf = (v, what) => {
    const n = Number(v);
    if (v === '' || v == null || !Number.isFinite(n) || !(round2(n) > 0) || n > 1e9) throw fail(`A ${what} must be more than 0`);
    return round2(n);
  };
  const list = (a, what, keys) => {
    if (a == null) return [];
    if (!Array.isArray(a)) throw fail(`The ${what} must be a list`);
    if (a.length > 10) throw fail(`At most 10 ${what}s at a time`);
    const out = a.map((x) => {
      if (!only(x, keys)) throw fail(`Check the ${what}`);
      const amount = amountOf(x.amount, what);
      // A refund's cap is what its payment method can still take back (the page knows it): checked like the amount, used to
      // cap the last refund, and never sent to Order Management.
      if (x.cap == null) return { paymentSummaryId: anId(x.paymentSummaryId, 'payment method'), amount };
      const cap = amountOf(x.cap, `${what}'s cap`);
      if (amount > cap) throw fail(`A ${what} can be at most what its payment method can take back`);
      return { paymentSummaryId: anId(x.paymentSummaryId, 'payment method'), amount, cap };
    });
    once(out.map((x) => x.paymentSummaryId), 'payment method');
    return out;
  };
  const credits = list(v.credits, 'credit', ['paymentSummaryId', 'amount', 'creditType']).map((c, i) => ({ ...c, creditType: words(v.credits[i].creditType ?? 'Credit', 'Credit type', { max: 40 }) }));
  if (credits.length && !credit) throw fail('A credit needs a credit memo: this change can only refund');
  return { credits, refunds: list(v.refunds, 'refund', ['paymentSummaryId', 'amount', 'cap']) };
};
// Shares the money out: credits first, from `total` (a credit memo's: excess funds can never be credit), each clipped to what's
// left; then refunds in order, from what's left of it plus `excess`. With refunds given, the last takes what's left, up to its
// cap; one with no cap takes only its own amount, since Order Management refuses the whole call when a refund is more than
// its payment method can take back. What's still left (or all of it, with no refunds) is `rest`, for Order Management to place.
export function allocate(w, total, excess = 0) {
  let left = round2(total);
  const take = (x, cap = Infinity) => { const amount = Math.min(x.amount, left, cap); left = round2(left - amount); return { paymentSummaryId: x.paymentSummaryId, amount: round2(amount), ...(x.creditType && { creditType: x.creditType }) }; };
  const credits = (w?.credits || []).map((x) => take(x)).filter((x) => x.amount > 0);
  left = round2(left + Math.max(0, Number(excess) || 0));
  const given = (w?.refunds || []).map((x) => [x, take(x, x.cap ?? Infinity)]).filter(([, r]) => r.amount > 0);
  if (given.length && left > 0) {
    const [x, last] = given.at(-1), more = Math.min(left, (x.cap ?? x.amount) - last.amount);
    if (more > 0) { last.amount = round2(last.amount + more); left = round2(left - more); }
  }
  return { credits, refunds: given.map(([, r]) => r), rest: left };
}

// Give a credit's store credit comes in the credit's own terms, before tax, as its amount does. Once Order Management has
// worked out the tax, the credits grow to the same share of the memo: all of the credit before tax is all of the memo. The
// growth goes on the last credit (the page fills each payment method before the next) and comes off that method's refund cap.
export function grossUp(w, beforeTax, memo) {
  const net = round2((w?.credits || []).reduce((s, c) => s + c.amount, 0));
  if (!(net > 0) || !(beforeTax > 0) || !(memo > 0)) return w;
  const want = net >= beforeTax - 0.005 ? round2(memo) : round2((net * memo) / beforeTax), last = w.credits.at(-1);
  const amount = round2(Math.max(0, want - (net - last.amount))), grown = round2(amount - last.amount);
  const refunds = (w.refunds || []).map((r) => {
    if (r.paymentSummaryId !== last.paymentSummaryId || r.cap == null || !(grown > 0)) return r;
    const cap = round2(Math.max(0, r.cap - grown));
    return { ...r, cap, amount: round2(Math.min(r.amount, cap)) };
  });
  return { ...w, credits: [...w.credits.slice(0, -1), { ...last, amount }], refunds };
}

// An address for a delivery group or a checkout. State and postal code are optional (not every country has them).
function address(a, what = 'Address') {
  if (!a || typeof a !== 'object') throw fail(`${what} is required`);
  return { name: words(a.name, 'Name', { max: 120, required: false }), street: words(a.street, 'Street', { max: 255 }), city: words(a.city, 'City', { max: 80 }),
    state: words(a.state, 'State', { max: 80, required: false }), postalCode: words(a.postalCode, 'Postal code', { max: 20, required: false }), country: words(a.country, 'Country', { max: 80 }) };
}

// The money a change moves, from Order Management's changeBalances. A positive grand total lowers the order total; a negative
// one raises it, and `required` is then what the customer owes. `excess` is what can be refunded.
export function balances(b) {
  if (!b) return null;
  const v = (k) => Number(b[k] || 0);
  return { amount: v('totalAmount'), tax: v('totalTaxAmount'), grandTotal: v('grandTotalAmount'), product: v('totalAdjustedProductAmount'), delivery: v('totalAdjustedDeliveryAmount'),
    fees: v('totalFeeAmount'), refundable: v('totalRefundableAmount'), excess: v('totalExcessFundsAmount'), required: v('totalRequiredFundsAmount') };
}

// send(method, path, body) → { status, body } for /services/data/vXX.X{path}. It throws only when there is no answer
// (network, timeout) or the session is gone; Order Management reports its own failures in the body, so those come back.
// version is that vXX.X (or a function giving it): a composite request names each step's full URL.
// policy(orderSummaryId, { bundles }) answers the order's policy facts (policyFacts in om-core-facts.js), with the catalog
// components of the bundle products the change adds (`bundles`). With it, every return, cancel and
// discount is checked against the store's policies before anything is sent: one a Block policy forbids is refused, and so
// is one whose policies can't be read. Without it (the sample org's record and customer gates) nothing is checked here.
// bundles(orderSummaryId) answers the order's bundle facts (bundleFacts in om-core-facts.js). With it, every operation that takes
// order lines is refused when it would split a bundle, a set or an add-on (bundleCheck in om-bundles.js), and so is one
// whose bundles can't be read.
// products(store, account, sku) answers what a B2C Commerce product needs made (productFacts in om-core-commerce.js); without
// it no product is made.
// pictures(productId, store, account) answers a product's details picture and the one saved on it (pictureFacts in
// om-core-commerce.js); without it no picture is saved.
// paylinks reads the cart's Pay Now facts, current lock and individual links (om-core-commerce.js).
export function createActions({ send, version = '60.0', policy = null, raiseLines = null, bundles = null, payments = null, products = null, pictures = null, paylinks = null, fulfillmentOrderState = null, reshipFacts = null }) {
  // Order Management and the actions say { message }; Commerce checkout says { title, detail } (with HTML entities).
  const errorsOf = (b) => (Array.isArray(b) ? b : [...(b?.errors || []), ...(b?.output?.errors || [])])
    .map((e) => (typeof e === 'string' ? e : e?.message || [e?.title, e?.detail].filter(Boolean).join(' ') || e?.errorCode)).filter(Boolean).map((t) => t.replace(/&#39;/g, '’').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));

  // Inside Salesforce, checkout and full cart pricing go through a named credential each agent allows once; until they have,
  // the relay answers NEEDS_AUTHORIZATION, and the page then offers the step (authorize: true).
  const authCode = (errs) => (Array.isArray(errs) ? errs : errs?.errors || []).some((e) => e?.errorCode === 'NEEDS_AUTHORIZATION');
  const authorize = (b) => Object.assign(fail(errorsOf(b).join('; ') || 'Allow OM Service Console to work as you first.', 403), { authorize: true });

  // `scope` names the order a payment call is for (om-actions-payments.js), or says a swap's agent overrode the cancel policy
  // (`overrideCancel`, om-actions-returns.js); only the relay inside Salesforce reads it.
  async function connect(method, path, body, scope = null) {
    if (!allowed(method, path)) throw refused();
    const { status, body: b } = await (scope ? send(method, path, body, scope) : send(method, path, body));
    if (status === 401) throw fail('Your session has expired. Sign in again.', 401);
    if (authCode(b)) throw authorize(b);
    const errs = errorsOf(b);
    // The answer's HTTP status and error codes ride along (httpStatus, errorCodes): a 5xx from a payment call may still have
    // held the card, and the relay's ACTION_FAILED can be a gateway that timed out.
    const codes = (Array.isArray(b) ? b : b?.errors || []).map((x) => x?.errorCode).filter(Boolean);
    if (status >= 300 || b?.success === false) throw Object.assign(fail(errs.join('; ') || `Salesforce answered HTTP ${status}`, 422, errs), { httpStatus: status, errorCodes: codes });
    return b ?? {};
  }

  // Standard invocable actions take a list of inputs and answer one result per input, in order.
  async function invoke(action, inputs, scope = null) {
    const path = `/actions/standard/${action}`;
    if (!allowed('POST', path)) throw refused();
    for (const cart of new Set(inputs.map((input) => cartMutationId(action, input)))) {
      if (cart !== null) await checkCartLink(anId(cart, 'cart'));
    }
    const { status, body: b } = await (scope ? send('POST', path, { inputs }, scope) : send('POST', path, { inputs }));
    if (status === 401) throw fail('Your session has expired. Sign in again.', 401);
    // A request-level failure is an array too ([{errorCode, message}]), with no per-input results in it.
    if (!Array.isArray(b) || b.some((r) => typeof r?.isSuccess !== 'boolean')) throw fail(errorsOf(b).join('; ') || `Salesforce answered HTTP ${status}`, 422);
    if (b.length !== inputs.length) throw fail(`Salesforce answered ${b.length} of ${inputs.length} inputs`, 502);
    return b.map((r) => ({ ok: !!r?.isSuccess, out: r?.outputValues || {}, error: (r?.errors || []).map((e) => e?.message).filter(Boolean).join('; ') || null, authorize: authCode(r?.errors) }));
  }
  function recordFailure(status, body, steps, failedSteps) {
    const errs = steps ? failedSteps.flatMap((x) => errorsOf(x.body)).filter((t) => !/processing halted|rolled back/i.test(t)) : errorsOf(body);
    // A save the org's duplicate rules refused names the records it matched, so the page can show them.
    const dups = (steps ? steps.map((x) => x.body) : [body]).flatMap((x) => (Array.isArray(x) ? x : [])).filter((e) => e?.errorCode === 'DUPLICATES_DETECTED');
    const ids = [...new Set(dups.flatMap((e) => (e.duplicateResult?.matchResults || []).flatMap((m) => (m.matchRecords || []).map((r) => r?.record?.Id))).filter(idOk))];
    // A 5xx may come after the org saved the write, so the outcome is unknown.
    return Object.assign(fail(errs.join('; ') || `Salesforce answered HTTP ${status}`, 422, errs),
      dups.length ? { duplicates: ids, allowSave: dups.every((e) => e.duplicateResult?.allowSave !== false) } : {}, status >= 500 ? { unsure: true } : {});
  }
  // Each composite step has its own status. Any failed step rolls back the whole record write.
  async function record(method, path, body, scope = null) {
    if (!recordWrite(method, path, body)) throw refused();
    const { status, body: b } = await (scope ? send(method, path, body, scope) : send(method, path, body));
    if (status === 401) throw fail('Your session has expired. Sign in again.', 401);
    if (scope?.fulfillmentModifiedAt && (status === 409 || status === 412)) throw fail('The fulfillment order changed. Reopen it and preview again.', 409);
    const steps = Array.isArray(b?.compositeResponse) ? b.compositeResponse : null;
    const failedSteps = steps?.filter((x) => x.httpStatusCode >= 300);
    if (status >= 300 || failedSteps?.length) throw recordFailure(status, b, steps, failedSteps);
    return steps ? Object.fromEntries(steps.map((x) => [x.referenceId, x.body])) : b ?? {};
  }
  const apiVersion = () => String(typeof version === 'function' ? version() || '60.0' : version).replace(/^v/, '');

  const first = async (action, input, what, scope = null) => {
    const [r] = await invoke(action, [input], scope);
    if (!r?.ok) throw fail(`${what}: ${r?.error || 'Salesforce gave no reason'}`, 422);
    return r.out;
  };

  const osPath = (os) => `/commerce/order-management/order-summaries/${os}`;
  // A refund that doesn't start doesn't undo the change that was just made, so its error is reported next to the result.
  const ensureRefunds = (os, input) => connect('POST', `${osPath(os)}/async-actions/ensure-refunds-async`, input)
    .then((r) => ({ started: true, operationId: r.backgroundOperationId ?? null, ...input })).catch((e) => ({ started: false, error: e.message, ...input }));
  // Where the money goes, after a change: a payment credit against the credit memo (if the agent chose one), then the refund.
  // With no `where`, Order Management decides, as it always has. A credit that can't be made is reported with the reason, and
  // the memo's money isn't refunded: money the agent meant as credit never goes to the card on its own. Excess funds can never
  // be credit, so they're refunded whatever happens to the credit: to the refunds chosen, else Order Management's way. The
  // memo is named only while something is left on it after the credit (Ensure Refunds refuses a memo with no balance, and the
  // whole call with it). Refunds short of the total are fine: Order Management refunds the rest its own way (we never send
  // isAllowPartial), as the page's preview says. It never throws.
  async function settle(os, { memoId = null, excess = 0, total = 0, where: w = null }) {
    const ex = round2(Math.max(0, Number(excess) || 0)), wanted = !!w?.credits?.length;
    const seq = (refunds) => (refunds.length ? { sequences: refunds.map((r) => ({ orderPaymentSummaryId: r.paymentSummaryId, amount: r.amount })) } : {});
    const excessOnly = async (credit) => ({ credit, refund: ex > 0 ? await ensureRefunds(os, { excessFundsAmount: ex, ...seq(allocate({ refunds: w?.refunds }, 0, ex).refunds) }) : null });
    if (wanted && !memoId) return excessOnly({ started: false, error: 'No credit memo was made, so nothing went on as credit.' });
    const a = w ? allocate(w, memoId ? total : 0, ex) : null;
    if (wanted && !a.credits.length) return excessOnly({ started: false, error: 'The change left no money to put on as credit; finish it with Finish a refund.' });
    let credit = null;
    if (wanted) {
      const amount = round2(a.credits.reduce((n, c) => n + c.amount, 0));
      credit = await connect('POST', `${osPath(os)}/actions/ensure-payment-credit`, { creditMemo: { id: memoId, amount },
        paymentCreditSequence: a.credits.map((c) => ({ orderPaymentSummaryId: c.paymentSummaryId, amount: c.amount, creditType: c.creditType })) })
        .then((r) => ({ started: true, paymentCreditIds: (r.paymentCredits || []).map((p) => p.paymentCreditId).filter(Boolean), amount }))
        .catch((e) => ({ started: false, error: e.message, amount }));
      if (!credit.started) return excessOnly(credit);
    }
    const memoLeft = !!memoId && !(credit && round2(total - credit.amount) <= 0);
    if (!memoLeft && !(ex > 0)) return { credit, refund: null };
    return { credit, refund: await ensureRefunds(os, { ...(memoLeft && { creditMemoId: memoId }), ...(ex > 0 && { excessFundsAmount: ex }), ...seq(a?.refunds || []) }) };
  }
  // Likewise a credit memo: the change it's for has already been made.
  const creditMemo = (os, changeOrderIds) => connect('POST', `${osPath(os)}/actions/create-credit-memo`, { changeOrderIds })
    .then((r) => ({ id: r.creditMemoId ?? null })).catch((e) => ({ id: null, error: e.message }));

  // ---------- Cancel (the Cancel Item flow) ----------
  // A big order is cancelled in one go (CANCEL_LINES lines at most): one preview, one change order, one refund.
  async function cancel(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), reason = words(b.reason, 'Reason');
    const changeItems = some(b.lines, 'line', CANCEL_LINES).map((l) => ({ orderItemSummaryId: anId(l.id, 'line'), quantity: whole(l.quantity, 'Quantity'), reason: lineReason(l, reason), shippingReductionFlag: !!b.shippingReduction }));
    once(changeItems.map((c) => c.orderItemSummaryId), 'line');
    const w = where(b.where, { credit: false });
    if (submit) confirmed(b);
    const out = await connect('POST', `${osPath(os)}/actions/${submit ? 'submit-cancel' : 'preview-cancel'}`, { changeItems });
    const bal = balances(out.changeBalances);
    if (!submit) return { preview: bal };
    return { submitted: true, changeOrderId: out.changeOrderId ?? null, balances: bal, ...await settle(os, { excess: bal?.excess, total: bal?.excess, where: w }) };
  }

  // ---------- Adjust (the Discount Item flow) ----------
  // A discount is a negative adjustment: by amount (before or after tax) or by percent of the line.
  function checkedAdjustments(b) {
    const reason = words(b.reason, 'Reason'), description = words(b.description, 'Note', { required: false });
    const type = b.kind === 'percent' ? 'Percentage' : b.withTax ? 'AmountWithTax' : 'AmountWithoutTax';
    const adjustItems = some(b.lines, 'line').map((l) => {
      const v = money(l.value, type === 'Percentage' ? 'Percent' : 'Amount');
      if (!(v > 0)) throw fail('Enter an amount above 0');
      if (type === 'Percentage' && v > 100) throw fail('A discount can be at most 100%');
      return { orderItemSummaryId: anId(l.id, 'line'), adjustmentType: type, amount: -v, reason: lineReason(l, reason), ...(description && { description }) };
    });
    once(adjustItems.map((a) => a.orderItemSummaryId), 'line');
    return adjustItems;
  }

  // `beforeTax` (Give a credit's amount, from om-actions-money.js only) says its store credit is before tax (grossUp).
  async function adjust(b, submit, { beforeTax = null, onRefused = null } = {}) {
    const os = anId(b.orderSummaryId, 'order'), adjustItems = checkedAdjustments(b);
    const w = where(b.where, { credit: true });
    if (submit) confirmed(b);
    const input = { adjustItems, allocatedItemsChangeOrderType: b.allocated === 'PreFulfillment' ? 'PreFulfillment' : 'InFulfillment' };
    const out = await sendAdjustment(os, input, submit, onRefused);
    const bal = balances(out.changeBalances), total = bal?.refundable || Math.abs(bal?.grandTotal || 0);
    const wt = beforeTax ? grossUp(w, beforeTax, total) : w;
    if (!submit) return { preview: bal, ...(wt !== w && { where: wt }) };
    // Fulfilled items were already invoiced, so their discount becomes a credit memo, and the refund follows it.
    const post = out.postFulfillmentChangeOrderId;
    const memo = post ? await creditMemo(os, [post]) : null;
    const { credit, refund } = await settle(os, { memoId: memo?.id, excess: bal?.excess, total, where: wt });
    return { submitted: true, changeOrderIds: { pre: out.preFulfillmentChangeOrderId ?? null, in: out.inFulfillmentChangeOrderId ?? null, post: post ?? null }, balances: bal, creditMemo: memo, credit, refund };
  }

  async function sendAdjustment(os, input, submit, onRefused) {
    try {
      return await connect('POST', `${osPath(os)}/actions/${submit ? 'adjust-item-submit' : 'adjust-item-preview'}`, input);
    } catch (error) {
      // These are the Apex relay's own refusals before adjustSubmit. ACTION_FAILED can include an uncertain write.
      const codes = error?.errorCodes || [];
      if (codes.length && codes.every((code) => (code === 'BAD_REQUEST' && error.httpStatus === 400) ||
        (code === 'POLICY_REFUSED' && error.httpStatus === 422))) onRefused?.();
      throw error;
    }
  }

  // ---------- Edit (change order, API 66+) ----------
  // Everything a change order can change, as a demo org's previews showed (2026-10-14):
  //   lines still in Ordered status: quantity (0 takes the line's value off), unit price; a delivery charge line the same way;
  //   new lines, on any order (on one already at a warehouse, more of a product is a new line); a new delivery group, which
  //   must get new lines of its own (an existing line can't move into it: it goes down and the product is added there);
  //   delivery groups' address and method; tax lines (amount, rate; new ones; no delete, so 0 takes one off); adjustment
  //   lines (amount; new discounts on a line). Change types are New and Update only.
  //   A line going down keeps its tax lines and discounts as they are (a demo org, 2026-10-26: a $14.50 line with $2 off, to
  //   0, took $14.50 off the order), and a new line gets none it isn't given: both are sent as lines, a new line's naming it
  //   by its reference ("@{new1}", accepted there for tax and discount lines alike).
  // A submitted change order's Id: Order Management names it preFulfillmentChangeOrderId (Apex and REST alike).
  const changeOrderOf = (out) => out.preFulfillmentChangeOrderId ?? out.changeOrderId ?? out.inFulfillmentChangeOrderId ?? null;
  const storedRaiseLine = Symbol('verified exchange line');
  function raiseChangeInput(b, os, previous) {
    const lines = b.lines.map((line) => ({ ...line, [storedRaiseLine]: previous.get(line.id) }));
    return changeInput({ ...b, lines }, os);
  }
  function changeInput(b, os = null) {
    const changeReason = words(b.reason, 'Reason');
    const items = (b.lines || []).map((l) => {
      const quantity = whole(l.quantity, 'Quantity', 0), unitPrice = money(l.unitPrice, 'Unit price');
      return { changeType: 'Update', orderItemSummary: { attributes: { type: 'OrderItemSummary' }, Id: anId(l.id, 'line'), Quantity: quantity, UnitPrice: unitPrice,
        TotalLineAmount: changeLineTotal(l.quantity, l.unitPrice, l.lineAmount, l[storedRaiseLine]) } };
    });
    once(items.map((i) => i.orderItemSummary.Id), 'line');
    const newGroups = (b.newGroups || []).map((g, i) => {
      const ship = address(g.address, 'New ship-to address');
      if (!ship.name) throw fail('The new ship-to needs a name');
      return { ref: g.ref, change: { changeType: 'New', referenceId: `grp${i + 1}`, orderDeliveryGroupSummary: { attributes: { type: 'OrderDeliveryGroupSummary' }, DeliverToName: ship.name, DeliverToStreet: ship.street,
        DeliverToCity: ship.city, DeliverToState: ship.state || null, DeliverToPostalCode: ship.postalCode || null, DeliverToCountry: ship.country, OrderDeliveryMethodId: anId(g.methodId, 'delivery method') } } };
    });
    once(newGroups.map((g) => g.ref), 'new ship-to');
    const groupFor = (l) => {
      if (l.newGroup == null) return anId(l.groupId, 'delivery group');
      const g = newGroups.find((x) => x.ref === l.newGroup);
      if (!g) throw fail('A product goes to a ship-to that isn’t there');
      return `@{${g.change.referenceId}}`; // a new group is named by its reference this way (plain "grp1" is an invalid field)
    };
    // A new line is a product, or a new ship-to's own delivery charge (one, on the order's delivery charge product). A bundle
    // is a product with `parts`: each part goes in as a new line of its own (its share of the bundle's quantity, at the price
    // it has in the bundle, $0 when it's in the bundle's price) and a new relationship ties it to the bundle (API 68), as
    // Order Management's own bundle change orders do.
    let n = 0;
    const rels = [], own = [], lineTaxes = [];
    // Tax lines: a changed amount (and rate), or a new one on a line. A rate is a percent (5 is 5%), as Order Management keeps it.
    // A new tax line on a new line (the store's tax on an added product, `tax` on it) names that line by its reference.
    const rate = (v) => { if (v == null || v === '') return undefined; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 100) throw fail('A tax rate is a percent from 0 to 100'); return n; };
    const taxType = (v) => { const t = v || 'Estimated'; if (!['Estimated', 'Actual'].includes(t)) throw fail('A tax line is Estimated or Actual'); return t; };
    const newTax = (t, line) => ({ OrderItemSummaryId: line, Name: t.name == null || t.name === '' ? 'Tax' : words(t.name, 'Tax name', { max: 80 }), Type: taxType(t.type), Amount: money(t.amount, 'Tax amount'),
      ...(rate(t.rate) !== undefined && { Rate: rate(t.rate) }), TaxEffectiveDate: /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : new Date().toISOString().slice(0, 10) });
    const added = (b.add || []).flatMap((l) => {
      const charge = l.kind === 'charge';
      if (l.kind != null && !charge) throw fail('A new line is a product or a delivery charge');
      if (charge && l.newGroup == null) throw fail('A delivery charge is added only with a new ship-to');
      const quantity = whole(l.quantity, 'Quantity'), unitPrice = money(l.unitPrice, 'Unit price');
      if (charge && quantity !== 1) throw fail('A delivery charge is one line of 1');
      const group = groupFor(l);
      const main = { changeType: 'New', referenceId: `new${++n}`, orderItemSummary: { attributes: { type: 'OrderItemSummary' }, Name: words(l.name, 'Product name'), Product2Id: anId(l.productId, 'product'),
        OrderDeliveryGroupSummaryId: group, Quantity: quantity, UnitPrice: unitPrice, ListPrice: l.listPrice != null ? money(l.listPrice, 'List price') : unitPrice,
        TotalLineAmount: changeLineTotal(l.quantity, l.unitPrice, l.lineAmount),
        ...(charge ? { Type: 'Delivery Charge', TypeCode: 'Charge' } : { Type: 'Order Product', TypeCode: 'Product' }) } };
      if (l.tax != null) {
        const list = Array.isArray(l.tax) ? l.tax : [l.tax];
        if (!list.length || list.length > 5 || list.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw fail('A new line’s tax is a tax line or a list of up to 5');
        for (const x of list) lineTaxes.push(newTax(x, `@{${main.referenceId}}`));
      }
      own.push([main.referenceId, l]);
      if (l.parts == null) return [main];
      if (charge) throw fail('A delivery charge isn’t a bundle');
      if (!Array.isArray(l.parts) || !l.parts.length || l.parts.length > 50) throw fail('A bundle lists its parts, 50 at most');
      if (Number(apiVersion()) < 68) throw fail('Adding a bundle needs API 68 or later');
      return [main, ...l.parts.map((x) => {
        const mainRole = x.mainRole ?? 'Bundle', partRole = x.partRole ?? ROLE_PAIRS[mainRole]?.[0];
        if (!MAIN_ROLES.includes(mainRole) || !ROLE_PAIRS[mainRole].includes(partRole)) throw fail('A bundle part’s role doesn’t go with its bundle’s role');
        if (x.scale != null && !['Proportional', 'Constant'].includes(x.scale)) throw fail('A part scales Proportional or Constant');
        const scale = x.scale ?? 'Proportional', per = whole(x.quantity, 'Part quantity', 1, 999), q = scale === 'Constant' ? per : quantity * per;
        const unit = x.unitPrice != null ? money(x.unitPrice, 'Part price') : 0, ref = `new${++n}`;
        rels.push({ changeType: 'New', referenceId: `rel${rels.length + 1}`, orderItemSummaryRelationship: { attributes: { type: 'OrderItemSummaryRelationship' },
          MainOrderItemSummaryId: `@{${main.referenceId}}`, AssociatedOrderItemSummaryId: `@{${ref}}`, ...(os && { MainOrderSummaryId: os }), MainOrderItemSummaryRole: mainRole, AssociatedOrderItemSummaryRole: partRole,
          AssociatedOrderItemSumPricing: x.included === false ? 'NotIncludedInBundlePrice' : 'IncludedInBundlePrice', AssociatedQuanScaleMethod: scale,
          ...(x.componentId != null && { ProductRelatedComponentId: anId(x.componentId, 'bundle component') }), ...(x.relationshipTypeId != null && { ProductRelationshipTypeId: anId(x.relationshipTypeId, 'relationship type') }) } });
        return { changeType: 'New', referenceId: ref, orderItemSummary: { attributes: { type: 'OrderItemSummary' }, Name: words(x.name, 'Part name'), Product2Id: anId(x.productId, 'product'),
          OrderDeliveryGroupSummaryId: group, Quantity: q, UnitPrice: unit, ListPrice: unit, TotalLineAmount: changeLineTotal(q, unit), Type: 'Order Product', TypeCode: 'Product' } };
      })];
    });
    for (const g of newGroups) if (added.filter((a) => a.orderItemSummary.TypeCode === 'Charge' && a.orderItemSummary.OrderDeliveryGroupSummaryId === `@{${g.change.referenceId}}`).length > 1) throw fail('A new ship-to has one delivery charge');
    for (const g of newGroups) if (!added.some((a) => a.orderItemSummary.TypeCode === 'Product' && a.orderItemSummary.OrderDeliveryGroupSummaryId === `@{${g.change.referenceId}}`)) throw fail('A new ship-to needs at least one product going to it');
    const groups = (b.groups || []).map((g) => {
      const ship = g.address ? address(g.address, 'Ship-to address') : null, method = g.methodId ? anId(g.methodId, 'delivery method') : null;
      if (!ship && !method) throw fail('Change the address or the delivery method');
      return { changeType: 'Update', orderDeliveryGroupSummary: { attributes: { type: 'OrderDeliveryGroupSummary' }, Id: anId(g.id, 'delivery group'),
        ...(ship && { ...(ship.name && { DeliverToName: ship.name }), DeliverToStreet: ship.street, DeliverToCity: ship.city, DeliverToState: ship.state || null, DeliverToPostalCode: ship.postalCode || null, DeliverToCountry: ship.country }),
        ...(method && { OrderDeliveryMethodId: method }) } };
    });
    once(groups.map((g) => g.orderDeliveryGroupSummary.Id), 'delivery group');
    // An added line's own discounts (`adjustments` on it, as a swap's replacement has) go on it as New lines that name it by its
    // reference, "@{new1}", as its tax does.
    const ownList = (v, what) => { if (v == null) return []; if (!Array.isArray(v) || v.length > 10) throw fail(`An added line's ${what} are a list of 10 at most`); return v; };
    // A discount's own tax line is negative, so a changed amount may be (a swap lowers each of an item's tax lines by its share).
    const signed = (v, what) => { const x = Number(v); if (v === '' || v == null || !Number.isFinite(x) || Math.abs(x) > 1e9) throw fail(`${what} must be an amount`); return round2(x); };
    const taxes = [...(b.taxes || []).map((t) => ({ changeType: 'Update', orderItemTaxLineItemSummary: { attributes: { type: 'OrderItemTaxLineItemSummary' }, Id: anId(t.id, 'tax line'),
        Amount: signed(t.amount, 'Tax amount'), ...(rate(t.rate) !== undefined && { Rate: rate(t.rate) }) } })),
      ...[...(b.newTaxes || []).map((t) => newTax(t, anId(t.lineId, 'line'))), ...lineTaxes].map((x, i) => ({ changeType: 'New', referenceId: `tax${i + 1}`,
        orderItemTaxLineItemSummary: { attributes: { type: 'OrderItemTaxLineItemSummary' }, ...x } }))];
    once(taxes.filter((t) => t.changeType === 'Update').map((t) => t.orderItemTaxLineItemSummary.Id), 'tax line');
    // Adjustment lines: a discount is an amount off (sent negative, as Order Management keeps adjustments).
    const off = (v, what) => -money(v, what);
    const newAdj = (a, line) => {
      const amount = off(a.amount, 'Discount');
      if (!(amount < 0)) throw fail('A discount is an amount above 0');
      return { OrderItemSummaryId: line, Name: words(a.name, 'Discount name', { max: 80 }), Amount: amount, ...(a.note && { Description: words(a.note, 'Note') }) };
    };
    const adjustments = [...(b.adjustments || []).map((a) => ({ changeType: 'Update', orderItemAdjustmentLineSummary: { attributes: { type: 'OrderItemAdjustmentLineSummary' }, Id: anId(a.id, 'adjustment'),
        Amount: off(a.amount, 'Discount') } })),
      ...[...(b.newAdjustments || []).map((a) => newAdj(a, anId(a.lineId, 'line'))), ...own.flatMap(([ref, l]) => ownList(l.adjustments, 'discounts').map((a) => newAdj(a, `@{${ref}}`)))]
        .map((rec, i) => ({ changeType: 'New', referenceId: `adj${i + 1}`, orderItemAdjustmentLineSummary: { attributes: { type: 'OrderItemAdjustmentLineSummary' }, ...rec } }))];
    once(adjustments.filter((a) => a.changeType === 'Update').map((a) => a.orderItemAdjustmentLineSummary.Id), 'adjustment');
    const all = items.length + added.length + rels.length + groups.length + newGroups.length + taxes.length + adjustments.length;
    if (!all) throw fail('Nothing to change yet');
    if (all > CHANGE_PARTS_MAX) throw fail(`At most ${CHANGE_PARTS_MAX} changes at a time`);
    return { changeReason, ...(items.length || added.length ? { orderItemSummaries: [...items, ...added] } : {}),
      ...(groups.length || newGroups.length ? { orderDeliveryGroupSummaries: [...groups, ...newGroups.map((g) => g.change)] } : {}),
      ...(taxes.length ? { orderItemTaxLineItemSummaries: taxes } : {}), ...(adjustments.length ? { orderItemAdjustmentLineSummaries: adjustments } : {}),
      ...(rels.length ? { orderItemSummaryRelationships: rels } : {}) };
  }
  async function change(b, submit) {
    const os = anId(b.orderSummaryId, 'order'), input = changeInput(b, os), w = where(b.where, { credit: false });
    if (submit) confirmed(b);
    const out = await connect('POST', `${osPath(os)}/actions/${submit ? 'submit-change' : 'preview-change'}`, input);
    const bal = balances(out.changeBalances);
    if (!submit) return { preview: bal };
    return { submitted: true, changeOrderId: changeOrderOf(out), balances: bal, due: bal?.required > 0 ? bal.required : 0,
      ...await settle(os, { excess: bal?.excess, total: bal?.excess, where: w }) };
  }

  // ---------- carts (Order on Behalf Of, and repricing an order) ----------
  const cartRef = (b) => ({ webStoreId: anId(b.storeId, 'store'), effectiveAccountId: anId(b.accountId, 'account'), cartStateOrId: anId(b.cartId, 'cart') });
  const uncheckedCart = (cause) => Object.assign(new Error('Couldn’t verify whether the cart has an active Pay Now link. Try again.', { cause }), { code: 503 });
  async function checkCartLink(cartId) {
    let active;
    try {
      active = await paylinks?.active?.(cartId);
    } catch (error) {
      if (error?.orgBlocked || error?.authorize || [error?.code, error?.status, error?.httpStatus].includes(401)) throw error;
      throw uncheckedCart(error);
    }
    if (typeof active !== 'boolean') throw uncheckedCart();
    if (active) throw fail('This cart already has an active link. Disable it first.', 409);
  }
  const lineList = (v) => some(v, 'product').map((l) => ({ productId: anId(l.productId, 'product'), quantity: whole(l.quantity, 'Quantity') }));
  // One call per input, in order. One call runs its inputs in one transaction, and a store that calls out while changing the
  // cart (a B2C Commerce site) refuses every input after the first ("Uncommitted Changes"). Sending them again one by one
  // isn't safe there: an input Salesforce reports as failed can already be in the B2C Commerce basket, and then lands twice
  // (seen in a demo org: one of a product added came back as two). So each goes in its own call from the start.
  async function eachInput(action, inputs) {
    const rs = [];
    for (const input of inputs) rs.push(...await invoke(action, [input]));
    return rs;
  }
  const addItems = async (ref, lines) => {
    if (!lines.length) return [];
    const rs = await eachInput('addCartItem', lines.map((l) => ({ ...ref, cartItemInput: { productId: l.productId, quantity: String(l.quantity), type: 'Product' } })));
    return rs.map((r, i) => (r.ok ? null : { productId: lines[i].productId, error: r.error })).filter(Boolean);
  };
  // The store prices each item as it goes in, so a pricing run that fails leaves the cart as it is. Only a missing authorization
  // is told: inside Salesforce, a B2C Commerce cart is taxed only by this run.
  const price = async (cartId) => { const [p] = await invoke('priceCart', [{ cartId }]); return { pricingOp: p?.ok ? p.out.backgroundOperationId ?? null : null, ...(p?.authorize && { authorize: p.error }) }; };

  // The flow's order: drop the previous cart, register a guest buyer when the account isn't one, create the cart for the
  // account (owned by the chosen buyer user for B2B), then add the products in one call.
  function buildCartInput(acct, owner, currencyIsoCode) {
    if (currencyIsoCode != null && (typeof currencyIsoCode !== 'string' || !/^[A-Z]{3}$/.test(currencyIsoCode))) throw fail('Bad cart currency');
    return { effectiveAccountId: acct, ...(owner && { orderOwnerId: owner }), ...(currencyIsoCode && { currencyIsoCode }) };
  }

  async function cartBuild(b) {
    const store = anId(b.storeId, 'store'), acct = anId(b.accountId, 'account'), owner = b.ownerId ? anId(b.ownerId, 'buyer user') : null, lines = lineList(b.lines);
    const cartInput = buildCartInput(acct, owner, b.currencyIsoCode);
    once(lines.map((l) => l.productId), 'product');
    if (b.replaceCartId) await invoke('deleteCart', [{ webStoreId: store, effectiveAccountId: acct, cartStateOrId: anId(b.replaceCartId, 'cart') }]);
    if (b.guest && !owner) {
      const [g] = await invoke('registerGuestBuyer', [{ webstoreId: store, accountId: acct }]);
      if (!g?.ok && !/already|exist/i.test(g?.error || '')) throw fail(`Couldn't make this customer a buyer in the store: ${g?.error || 'no reason given'}`, 422);
    }
    const exchange = b.exchangeOrderSummaryId == null ? null : { exchangeOrderSummaryId: anId(b.exchangeOrderSummaryId, 'exchange order') };
    const create = () => first('createCart', { webStoreId: store, cartInput }, "Couldn't create the cart", exchange);
    let c;
    try { c = await create(); } catch (e) {
      // The store keeps one current cart per agent and customer. One left by an earlier attempt that never finished (a closed
      // tab) is this agent's own, so it's dropped and the cart made again, as the flow drops its own. 'current' can't reach
      // the customer's cart: it's the context user's.
      if (!/no current carts/i.test(e.message)) throw e;
      const current = await connect('GET', `/commerce/webstores/${store}/carts/current?effectiveAccountId=${acct}`);
      const previous = anId(current.cartId, 'current cart');
      await invoke('deleteCart', [{ webStoreId: store, effectiveAccountId: acct, cartStateOrId: previous }]);
      c = await create();
    }
    const cartId = c.cartSummary?.cartId;
    if (!ID_RE.test(cartId || '')) throw fail('The store created no cart', 422);
    return { cartId, failed: await addItems({ webStoreId: store, effectiveAccountId: acct, cartStateOrId: cartId }, lines) };
  }

  // Quantities change in place and new products are added; the cart is priced again afterwards.
  async function cartUpdate(b) {
    const ref = cartRef(b);
    const items = (b.items || []).map((i) => ({ cartItemId: anId(i.cartItemId, 'cart item'), quantity: whole(i.quantity, 'Quantity') }));
    const add = b.add?.length ? lineList(b.add) : [];
    if (!items.length && !add.length) throw fail('Nothing to change in the cart');
    const upd = items.length ? await eachInput('updateCartItem', items.map((i) => ({ ...ref, cartItemId: i.cartItemId, cartItemInput: { quantity: String(i.quantity) } }))) : [];
    const failed = [...upd.map((r, i) => (r.ok ? null : { cartItemId: items[i].cartItemId, error: r.error })).filter(Boolean), ...await addItems(ref, add)];
    return { cartId: ref.cartStateOrId, failed, ...(await price(ref.cartStateOrId)) };
  }

  // Repricing an order: Order Management copies the order into a cart in its store, and the store prices it.
  async function repriceStart(b) {
    const os = anId(b.orderSummaryId, 'order');
    const out = await first('orderToCartAction', { orderSummaryID: os }, "Couldn't copy the order into a cart");
    const cartId = out.cartID;
    if (!ID_RE.test(cartId || '')) throw fail('The store created no cart', 422);
    return { cartId, unadded: out.unaddedProductList || null, failedCount: out.totalFailedProductCount ?? 0, ...(await price(cartId)) };
  }

  async function cartDiscard(b) {
    const ref = cartRef(b);
    const [result] = await invoke('deleteCart', [ref]);
    return { deleted: !!result?.ok, error: result?.error ?? null };
  }

  // ---------- checkout (Order on Behalf Of: ship-to, delivery method, payment, place) ----------
  const wsPath = (b) => `/commerce/webstores/${anId(b.storeId, 'store')}`;
  // The cart belongs to the customer's account, not the agent: without effectiveAccountId, Commerce answers CART_NOT_FOUND.
  const coPath = (b, rest = '') => `${wsPath(b)}/checkouts${rest}?effectiveAccountId=${anId(b.accountId, 'account')}`;
  // A checkout answers 202 while the store is still working (shipping, tax), and 422 when one of its integrations failed, with
  // the checkout itself in the body. Both are a checkout to show (with its errors), not a failed call.
  async function checkoutCall(method, path, body) {
    if (!allowed(method, path)) throw refused();
    const { status, body: b } = await send(method, path, body);
    if (status === 401) throw fail('Your session has expired. Sign in again.', 401);
    if (authCode(b)) throw authorize(b);
    if (status < 300 || (status === 422 && b?.checkoutId)) return shapeCheckout(b, status);
    const errs = errorsOf(b);
    throw fail(errs.join('; ') || `Salesforce answered HTTP ${status}`, 422, errs);
  }
  // The checkout as the panel shows it. Callers poll checkout.get while it's working.
  function checkoutTotals(s) {
    const amount = s.grandTotalAmount ?? s.totalAmount;
    return { products: Number(s.totalProductAmount ?? 0), charges: Number(s.totalChargeAmount ?? 0), tax: Number(s.totalTaxAmount ?? 0),
      total: amount == null || amount === '' ? null : Number(amount), currency: s.currencyIsoCode ?? null };
  }
  function checkoutGroup(g) {
    return { id: g.id ?? null, address: g.deliveryAddress ?? null, selected: g.selectedDeliveryMethod?.id ?? null,
      methods: (g.availableDeliveryMethods || []).map((m) => ({ id: m.id, name: m.name, fee: Number(m.shippingFee ?? 0), carrier: m.carrier ?? null, service: m.classOfService ?? null })) };
  }
  function shapeCheckout(c, http) {
    const s = c?.cartSummary || {};
    return { checkoutId: c?.checkoutId ?? null, cartId: s.cartId ?? null, status: c?.checkoutStatus ?? null, working: http === 202 || [202, 'InProgress', 'Processing'].includes(c?.checkoutStatus),
      totals: checkoutTotals(s), groups: (c?.deliveryGroups?.items || []).map(checkoutGroup),
      // Commerce reports a failed integration (tax, shipping, inventory) as a title and a detail; the agent needs both.
      errors: errorsOf(c) };
  }
  async function checkoutStart(b) {
    const path = coPath(b), cartId = anId(b.cartId, 'cart');
    await checkCartLink(cartId);
    return checkoutCall('POST', path, { cartId });
  }
  const checkoutGet = (b) => checkoutCall('GET', coPath(b, `/${anId(b.checkoutId, 'checkout')}`));
  async function editableCheckout(b) {
    const view = await checkoutGet(b);
    if (view.checkoutId !== b.checkoutId || !idOk(view.cartId)) throw fail('Couldn’t match the checkout to its cart.', 409);
    await checkCartLink(view.cartId);
    return view;
  }
  async function confirmedCheckout(b) {
    const total = quoteAmount(b.total, 'Checkout total'), currency = b.currency;
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw fail('Confirm the checkout currency first.');
    const view = await editableCheckout(b);
    if (view.working || view.errors.length || view.totals.total !== total || view.totals.currency !== currency) {
      throw fail('The checkout total or currency changed. Preview again.', 409);
    }
    return { checkout: view.checkoutId, total, currency };
  }
  async function checkoutUpdate(b) {
    const path = coPath(b, `/${anId(b.checkoutId, 'checkout')}`);
    const body = {};
    if (b.address) { const a = address(b.address, 'Ship-to address'); body.deliveryAddress = { ...(a.name && { name: a.name }), street: a.street, city: a.city, region: a.state || undefined, postalCode: a.postalCode || undefined, country: a.country }; }
    if (b.deliveryMethodId) body.deliveryMethodId = anId(b.deliveryMethodId, 'delivery method');
    // contactInfo only for a B2CE store, as Order on Behalf Of sends it there: B2C Commerce takes the order for that contact. A
    // Lightning store refuses it from a signed-in agent ("already authenticated") and takes the account's.
    if (b.contact) body.contactInfo = contact(b.contact);
    if (!Object.keys(body).length) throw fail('Nothing to change in the checkout');
    await editableCheckout(b);
    return checkoutCall('PATCH', path, body);
  }
  // Card details go to the store's payment gateway tokenizer and nowhere else: they aren't kept, logged or sent back.
  async function checkoutPay(b) {
    const co = anId(b.checkoutId, 'checkout'), { holder, number: digits, cvv, month, year } = kit.pay.card(b.card), bill = address(b.billing, 'Billing address');
    confirmed(b);
    const scope = await confirmedCheckout(b);
    const t = await connect('POST', `${wsPath(b)}/payments/token?effectiveAccountId=${anId(b.accountId, 'account')}`, { cardPaymentMethod: { cardHolderName: holder, cardNumber: digits, cvv, expiryMonth: month, expiryYear: year } }, scope);
    // The tokenizer answers { token } (a saved card payment method's Id); older releases said paymentToken.
    const token = t.token || t.paymentToken;
    if (!token) throw fail(`The store's payment gateway didn't accept the card${errorsOf(t).length ? `: ${errorsOf(t).join('; ')}` : ''}`, 422);
    await confirmedCheckout(b);
    await connect('POST', coPath(b, `/${co}/payments`), { paymentToken: token, requestType: 'Auth',
      billingAddress: { name: bill.name || holder, street: bill.street, city: bill.city, region: bill.state || undefined, postalCode: bill.postalCode || undefined, country: bill.country } }, scope);
    return { paid: true, last4: digits.slice(-4) };
  }
  async function checkoutPlace(b) {
    confirmed(b);
    const scope = await confirmedCheckout(b);
    const r = await connect('POST', coPath(b, `/${scope.checkout}/orders`), {}, scope);
    return { placed: true, orderReferenceNumber: r.orderReferenceNumber ?? null };
  }

  // ---------- New customer (Find's Create a new customer) ----------
  // A person account, or a business account and the caller as its contact, in one all-or-nothing composite with exactly the
  // fields the duplicate check ran on (customerRecords). Create anyway, after a rule that only alerts matched, sends the
  // duplicate rule header so the org saves it; without the header a match refuses the save, which is how a duplicate made
  // since the check is caught. The preview checks the inputs and sends nothing.
  function customerInput(b) {
    if (b.kind !== 'person' && b.kind !== 'business') throw fail('Choose a person or a business');
    const opt = (v, what, max) => words(v, what, { max, required: false });
    const email = (v) => { const s = opt(v, 'Email', 80); if (s && !EMAIL.test(s)) throw fail('Check the email address'); return s; };
    // A phone as callers give it, formatted any way Find reads one: (512) 555-0142, +1 512.555.0142.
    const phone = (v) => { const s = opt(v, 'Phone', 40); if (s && !(/^\+?[\d\s().-]+$/.test(s) && s.replace(/\D/g, '').length >= 4)) throw fail('Check the phone number'); return s; };
    const a = b.address || {}, address = { street: opt(a.street, 'Street', 255), city: opt(a.city, 'City', 40), state: opt(a.state, 'State', 80), postalCode: opt(a.postalCode, 'ZIP code', 20), country: opt(a.country, 'Country', 80) };
    const base = { kind: b.kind, recordTypeId: b.recordTypeId == null || b.recordTypeId === '' ? null : anId(b.recordTypeId, 'record type'), address };
    if (b.kind === 'person') {
      const o = { ...base, firstName: opt(b.firstName, 'First name', 40), lastName: words(b.lastName, 'Last name', { max: 80 }), email: email(b.email), phone: phone(b.phone) };
      if (!o.email && !o.phone) throw fail('Give an email or a phone number');
      return o;
    }
    const c = b.contact || {};
    const o = { ...base, company: words(b.company, 'Company name'), phone: phone(b.phone),
      contact: { firstName: opt(c.firstName, 'First name', 40), lastName: words(c.lastName, 'Last name', { max: 80 }), email: email(c.email), phone: phone(c.phone) } };
    if (!o.contact.email && !o.phone && !o.contact.phone) throw fail('Give an email or a phone number');
    return o;
  }
  async function customer(b, submit) {
    const o = customerInput(b), recs = customerRecords(o);
    if (!submit) return { kind: o.kind, account: recs.account, contact: recs.contact };
    confirmed(b);
    const v = `/services/data/v${apiVersion()}`, headers = b.anyway === true ? { httpHeaders: { ...DUP_HEADER } } : {};
    const steps = [{ method: 'POST', url: `${v}/sobjects/Account`, referenceId: 'acct', body: recs.account, ...headers }];
    if (o.kind === 'business') steps.push({ method: 'POST', url: `${v}/sobjects/Contact`, referenceId: 'con', body: { AccountId: '@{acct.id}', ...recs.contact }, ...headers });
    const r = await record('POST', '/composite', { allOrNone: true, compositeRequest: steps });
    return { created: true, accountId: r.acct?.id ?? null, contactId: r.con?.id ?? null };
  }

  // A B2C Commerce product Salesforce has no product for, made on the agent's click (no preview: the agent asked for it to be
  // one click, 2026-10-27). The page names only the store, the customer and a SKU; what's made comes from the gate's own read
  // of Order Management's details for it (`products`): one Product2 for each SKU of the product, or of its family, that has
  // none, at most PRODUCTS_MAX. Only in a B2C Commerce store. The relay reads the same and holds the write to it (scope). The
  // answer has each SKU's product: those made (`created`) and those Salesforce already had (`existing`).
  async function makeProducts(b) {
    const store = anId(b.store, 'store'), account = anId(b.account, 'customer');
    if (typeof b.sku !== 'string' || !SKU_RE.test(b.sku)) throw fail('Bad SKU');
    confirmed(b);
    if (!products) throw fail('Products can’t be made here', 400);
    let fx;
    try { fx = await products(store, account, b.sku); } catch (e) {
      if (e?.code === 400 || e?.status === 400) throw e;
      throw fail(`B2C Commerce’s product couldn’t be read, so nothing was made: ${e?.message || e}`, 503);
    }
    if (fx?.storeType !== 'B2CE') throw fail('Refused: only a B2C Commerce store’s products are made here', 422);
    const make = fx.missing || [], existing = fx.existing || {};
    if (!make.length) return { created: [], existing };
    if (make.length > PRODUCTS_MAX) throw fail(`B2C Commerce sells ${make.length} of these, more than the ${PRODUCTS_MAX} made at once`, 422);
    const v = `/services/data/v${apiVersion()}`;
    const steps = make.map((p, i) => ({ method: 'POST', url: `${v}/sobjects/Product2`, referenceId: `p${i + 1}`,
      body: { Name: p.name, Description: p.name, StockKeepingUnit: p.sku, ProductCode: p.sku, IsActive: true } }));
    const r = await record('POST', '/composite', { allOrNone: true, compositeRequest: steps }, { store, account, sku: b.sku });
    return { created: make.map((p, i) => ({ sku: p.sku, productId: r[`p${i + 1}`]?.id ?? null })), existing };
  }

  // The picture the page showed from a product's details, saved on the product (PICTURE_RE above). A product that has one
  // keeps it; a picture the details don't name is refused.
  async function savePicture(b) {
    const store = anId(b.store, 'store'), account = anId(b.account, 'customer'), id = anId(b.productId, 'product');
    if (!pictureOk(b.image)) throw fail('Bad picture');
    confirmed(b);
    if (!pictures) throw fail('Pictures can’t be saved here', 400);
    let fx;
    try { fx = await pictures(id, store, account); } catch (e) {
      if (e?.code === 400 || e?.status === 400) throw e;
      throw fail(`The product’s picture couldn’t be read, so nothing was saved: ${e?.message || e}`, 503);
    }
    if (fx?.saved) return { saved: false, image: fx.saved };
    if (!fx?.image || fx.image !== b.image) throw fail('Refused: not the picture Order Management shows for this product', 422);
    await record('PATCH', `/sobjects/Product2/${id}`, { DisplayUrl: fx.image }, { store, account });
    return { saved: true, image: fx.image };
  }

  // What the area modules get: the checked send functions and the input checks, nothing that reaches the network otherwise.
  // `paymentFacts` is the order's payment facts (paymentFacts in om-core-facts.js), read by the operations that take a payment;
  // `pay` is the hold sequence they share (paymentKit), made from this kit.
  const kit = { connect, invoke, first, record, eachInput, ensureRefunds, settle, allocate, creditMemo, osPath, apiVersion, balances, fail, changeInput, raiseChangeInput, changeOrderOf, policyGate, raiseLines, cancel: (b, submit) => cancel(b, submit), adjust: (b, submit, o) => adjust(b, submit, o),
    paymentFacts: payments, paylinks, checkCartLink, fulfillmentOrderState, reshipFacts, newKey: () => crypto.randomUUID(), settleMs: MONEY_SETTLE_MS,
    checks: { anId, whole, money, quoteAmount, words, controlSpaces, lineReason, some, once, confirmed, address, round2, where },
    limits: { PAYLINK_FIELDS, EXPIRES, STATUS_RE, WAREHOUSE_STATUS, RETURN_NOT_SET, fulfillmentStatusAllowed, NOTE_MAX, FULFILLED, SHIPMENT_COPY, SHIPMENT_READ, TRACKING_URL } };
  kit.pay = paymentKit(kit);
  const OPS = {
    ...returnOps(kit), ...fulfillmentOps(kit), ...moneyOps(kit), ...recordOps(kit), ...paymentOps(kit), ...paylinkOps(kit),
    'cancel.preview': (b) => cancel(b, false), 'cancel.submit': (b) => cancel(b, true),
    'adjust.preview': (b) => adjust(b, false), 'adjust.submit': (b) => adjust(b, true),
    'change.preview': (b) => change(b, false), 'change.submit': (b) => change(b, true),
    'reprice.start': repriceStart, 'cart.build': cartBuild, 'cart.update': cartUpdate, 'cart.price': (b) => price(anId(b.cartId, 'cart')), 'cart.discard': cartDiscard,
    'checkout.start': checkoutStart, 'checkout.get': checkoutGet, 'checkout.update': checkoutUpdate, 'checkout.pay': checkoutPay, 'checkout.place': checkoutPlace,
    'customer.preview': (b) => customer(b, false), 'customer.submit': (b) => customer(b, true),
    'product.create': makeProducts,
    'product.image': savePicture,
  };
  // The store's policies, read for the order this operation changes, then checked as the panels check them (policyCheck). A
  // bundle it adds is read with its catalog components (`bundles`: the main products added with parts), so only the parts
  // that aren't real components count against the discount policy.
  async function policyGate(b, action = String(b.op).split('.')[0]) {
    if (!policy || !POLICY_ACTIONS[action]) return;
    const bundles = [...new Set([].concat(b.add || []).filter((a) => a && Array.isArray(a.parts) && a.parts.length && typeof a.productId === 'string').map((a) => a.productId))];
    let d;
    try { d = await policy(anId(b.orderSummaryId, 'order'), { bundles, action }); } catch (e) {
      if (e?.code === 400 || e?.status === 400) throw e;
      throw fail(`The order’s policies couldn’t be checked, so nothing was sent: ${e?.message || e}`, 503);
    }
    const v = policyCheck(action, d, b);
    if (v?.block) throw fail(`Refused by policy: ${v.breach}`, 422);
  }
  // The order's bundles, read for the order this operation changes: one that takes order lines is refused when it would take
  // part of a bundle without the rest (bundleCheck), and when the bundles can't be read. A fulfillment or return order's lines
  // are checked with the order it's on (bundleFacts refuses one that isn't on the order the body names).
  const OWNER = { focancel: 'fulfillmentOrderId', fomove: 'fulfillmentOrderId', receive: 'returnOrderId', roexpected: 'returnOrderId' };
  async function bundleGate(b) {
    const action = String(b.op).split('.')[0];
    if (!bundles || !BUNDLE_OPS.has(action)) return;
    const id = anId(b.orderSummaryId, 'order'), key = OWNER[action];
    let fx;
    try { fx = await bundles(id, key ? { [key]: anId(b[key], key === 'fulfillmentOrderId' ? 'fulfillment order' : 'return order') } : {}); } catch (e) {
      if (e?.code === 400 || e?.status === 400) throw e;
      throw fail(`The order’s bundles couldn’t be checked, so nothing was sent: ${e?.message || e}`, 503);
    }
    const v = bundleCheck(action, fx, b);
    if (v) throw fail(`Refused: a bundle goes together (${v})`, 422);
  }
  async function run(body) {
    const b = body && typeof body === 'object' ? body : {};
    if (!Object.hasOwn(OPS, b.op)) throw fail('Unknown action', 400);
    await policyGate(b);
    await bundleGate(b);
    return { op: b.op, ...(await OPS[b.op](b)) };
  }
  return { run, changeInput, operations: Object.keys(OPS) };
}
// Every operation run() takes, read from the gate itself (building it sends nothing).
export const OPERATIONS = createActions({ send: async () => { throw refused(); } }).operations;

