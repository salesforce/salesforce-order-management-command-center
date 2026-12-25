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
// OM Service Console's screens and their addresses, in one place. route() reads an address into the screen it names, and hashOf
// writes the address of a screen: app.js routes by them, every link and button is made with them, and the agent's
// [[som:go]] steps (agent-fill.js) name the same screens. Pure: no DOM and no imports, so tests and agent-fill.js use it as is.
//   #/                                                       Find a customer
//   #/find/<account>                                         check who you're talking to, then open their page
//   #/c/<account>                                            the customer: right now, the last 90 days, all time
//   #/c/<account>/orders|cases|exceptions|conversations      everything of one kind
//   #/c/<account>/o/<order>[/activity|/timeline]             one order: details, activity feed or timeline
//   #/c/<account>/o/<order>/<action>                        one order, with an action open (edit, cancel, return, exchange, …)
//   #/c/<account>/o/<order>/<action>/<id>                   one order, with an action open on one of its fulfillment or return orders
//   #/c/<account>/r/<object>/<id>                            any record around them (a fulfillment order, shipment, payment, invoice, case, ...); r/Account/<account> lists them all
//   #/c/<account>/r/<object>/<id>/<action>                   a record with one of its actions open (an exception's status, a return's expected quantities, …)
//   #/c/<account>/new                                        a new order on their behalf
//   #/paynow-demo/<link>                                     demo mode's stand-in for the customer's Pay Now page
export const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
// The same record: both Ids, and the same in their first 15 characters (an 18-character Id adds a case-safe suffix).
export const sameId = (a, b) => ID.test(String(a || '')) && ID.test(String(b || '')) && String(a).slice(0, 15) === String(b).slice(0, 15);
export const TABS = ['orders', 'cases', 'exceptions', 'conversations'];
export const ORDER_VIEWS = ['activity', 'timeline'];
// The objects a record page opens: the server's CS_RECORDS (om-core-records.js), which a test keeps equal to this.
export const OPEN = new Set(['Account', 'OrderSummary', 'OrderItemSummary', 'OrderItemSummaryChange', 'FulfillmentOrder', 'Shipment', 'ReturnOrder', 'Case', 'ProcessException', 'OrderPaymentSummary', 'PaymentAuthorization', 'Payment', 'Refund', 'Invoice', 'CreditMemo', 'PaymentCredit']);

export const hashOf = {
  find: (acc = null) => (acc ? `#/find/${acc}` : '#/'),
  customer: (acc) => `#/c/${acc}`,
  tab: (acc, tab) => `#/c/${acc}/${tab}`,
  newOrder: (acc) => `#/c/${acc}/new`,
  // view: 'details' (the default), 'activity' or 'timeline'
  order: (acc, order, view = 'details') => `#/c/${acc}/o/${order}${ORDER_VIEWS.includes(view) ? `/${view}` : ''}`,
  action: (acc, order, action, target = null) => `#/c/${acc}/o/${order}/${action}${target ? `/${target}` : ''}`,
  // An order has its own page; every other record has a record page, with one of its actions open or none.
  record: (acc, obj, id, action = null) => (obj === 'OrderSummary' ? `#/c/${acc}/o/${id}` : `#/c/${acc}/r/${obj}/${id}${action ? `/${action}` : ''}`),
};

// The screen an address names. `actions` are the order actions (order.js ACTIONS) and `recordActions` the record pages'
// (record-actions.js); anything an address names that isn't one of them, or isn't an Id, falls back to the screen above it.
export function route(hash, { actions = [], recordActions = new Set() } = {}) {
  const [c, acc, kind, order, sub, target] = String(hash || '').replace(/^#\/?/, '').split('/');
  const isAction = (k) => actions.includes(k);
  if (c === 'find' && ID.test(acc || '')) return { acc: null, find: acc };
  if (c === 'paynow-demo' && ID.test(acc || '')) return { acc: null, paynow: acc };
  if (c !== 'c' || !ID.test(acc || '')) return { acc: null };
  if (kind === 'new') return { acc, view: 'new' };
  // A record page names its object and Id; an order has its own page, so r/OrderSummary/<id> goes there.
  if (kind === 'r' && ID.test(sub || '') && OPEN.has(order)) return order === 'OrderSummary' ? { acc, order: sub, action: null, orderView: 'details' } : { acc, rec: { obj: order, id: sub, action: recordActions.has(target) ? target : null } };
  if (kind === 'o' && ID.test(order || '')) return { acc, order, action: isAction(sub) ? sub : null, target: isAction(sub) && ID.test(target || '') ? target : null,
    orderView: ORDER_VIEWS.includes(sub) ? sub : 'details' };
  return { acc, tab: TABS.includes(kind) ? kind : null };
}
