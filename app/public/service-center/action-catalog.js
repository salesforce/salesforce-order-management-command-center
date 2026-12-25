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
// Every action OM Service Console offers, named once.
//   ORDER_ACTIONS: the order page's. Its English name, what it works on (the order, or one of its fulfillment orders 'fo' or
//     return orders 'ro'), and where its button is (`on`): a group of the order's action bar (BAR_GROUPS), or beside an open
//     fulfillment order ('foOpen'), a closed one ('foClosed') or a return order ('ro') on the Shipping card.
//   RECORD_ACTIONS_NAMED: a record page's own, and the object it's on. The ones a record page opens on the order page instead
//     (cancel here, move, reship, receive) are the order page's, and aren't here.
// The names are the ones Agentforce reads (agent-fill.js's FILLS and RECORD_FILLS), so they stay English. What a button says on
// screen is its panel's own word in the person's language (i18n-en.js and its translations); a test keeps the English pack
// equal to these. The order page takes its buttons' places from here (order.js, order-view.js). Pure: it imports nothing.

// i18n:agent-english begin (the agent's names for the actions; test/i18n-packs.test.mjs skips them)
export const ORDER_ACTIONS = {
  edit: { label: 'Edit order', scope: 'order', on: 'change' },
  swap: { label: 'Swap an item', scope: 'order', on: 'change' },
  cancel: { label: 'Cancel items', scope: 'order', on: 'change' },
  adjust: { label: 'Adjust price', scope: 'order', on: 'change' },
  focreate: { label: 'Fulfil', scope: 'order', on: 'fulfillment' },
  return: { label: 'Return items', scope: 'order', on: 'afterDelivery' },
  rma: { label: 'Return order', scope: 'order', on: 'afterDelivery' },
  exchange: { label: 'Exchange', scope: 'order', on: 'afterDelivery' },
  pay: { label: 'Take the payment', scope: 'order', on: 'money' },
  credit: { label: 'Give a credit', scope: 'order', on: 'money' },
  settle: { label: 'Finish a refund', scope: 'order', on: 'money' },
  focancel: { label: 'Cancel here', scope: 'fo', on: 'foOpen' },
  fovoid: { label: 'Cancel fulfillment order', scope: 'fo', on: 'foOpen' },
  fomove: { label: 'Move', scope: 'fo', on: 'foOpen' },
  fofulfil: { label: 'Mark fulfilled', scope: 'fo', on: 'foOpen' },
  reship: { label: 'Reship', scope: 'fo', on: 'foClosed' },
  receive: { label: 'Receive return', scope: 'ro', on: 'ro' },
};
export const RECORD_ACTIONS_NAMED = {
  exstatus: { label: 'Change status', obj: 'ProcessException' }, exnote: { label: 'Add a note', obj: 'ProcessException' },
  excase: { label: 'Tie to a case', obj: 'ProcessException' },
  fostatus: { label: 'Change status', obj: 'FulfillmentOrder' },
  rostatus: { label: 'Change status', obj: 'ReturnOrder' }, rocancel: { label: 'Cancel the return', obj: 'ReturnOrder' },
  roexpected: { label: 'Change what’s expected back', obj: 'ReturnOrder' }, ronote: { label: 'Add a note', obj: 'ReturnOrder' },
  collect: { label: 'Collect the balance', obj: 'Invoice' }, memorefund: { label: 'Refund it', obj: 'CreditMemo' },
};
// i18n:agent-english end

// The order's action bar, in order (order.js names each group in the person's language). An action's place in its group
// is its place above.
export const BAR_GROUPS = ['change', 'fulfillment', 'afterDelivery', 'money'];
// The order page's actions whose button is at `on`, in the order above.
export const actionsOn = (on) => Object.keys(ORDER_ACTIONS).filter((k) => ORDER_ACTIONS[k].on === on);
