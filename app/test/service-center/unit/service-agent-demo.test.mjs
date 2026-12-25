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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoReply } from '../../../public/service-center/agent-demo.js';
import { parseDirectives } from '../../../public/service-center/agent-fill.js';
import { createDemo } from '../../../public/service-center/demo.js';
import { S } from '../../../public/service-center/ui.js';

test('the demo proposes a case for the focused exception before proposing a note', (t) => {
  const original = { cust: S.cust, order: S.order, rec: S.rec };
  t.after(() => Object.assign(S, original));
  const record = 'aPe000000000002';
  S.order = null;
  S.rec = null;
  S.cust = { exc: { groups: [
    { open: true, category: 'Payment', order: { number: '000001' }, rows: [{ id: 'aPe000000000001' }] },
    { open: true, category: 'Routing', order: { number: '000002' }, rows: [{ id: record }] },
  ] } };
  const reply = demoReply('Create a new case and add a note', { fields: { ProcessException: [record] } });
  const { items, text } = parseDirectives(reply.text);
  assert.match(text, /a new case for the Routing exception on order 000002/);
  assert.deepEqual(items.map(({ spec }) => spec), [{
    action: 'excase', record, case: 'new', subject: 'Routing exception on order 000002',
    priority: 'High', note: 'Case opened from OM Service Console.',
  }]);
});

test('the demo targets the open fulfillment order when order cancellation is unavailable', async (t) => {
  const original = { cust: S.cust, order: S.order, rec: S.rec };
  t.after(() => Object.assign(S, original));
  const demo = createDemo({ latency: false });
  const order = await demo.route('/api/cs/order/DOS000000000007');
  const target = order.fulfillment.find((fo) => fo.open);
  S.order = { data: { ...order, can: { ...order.can, cancel: false } } };
  S.rec = null;
  const reply = demoReply('Cancel 1 trail', { fields: {} });
  const { items } = parseDirectives(reply.text);
  assert.deepEqual(items.map(({ spec }) => spec), [{
    action: 'focancel', target: target.number, lines: [{ item: 'Trail runner', quantity: 1 }],
    reason: order.reasonsFor.cancel[0],
  }]);
});
