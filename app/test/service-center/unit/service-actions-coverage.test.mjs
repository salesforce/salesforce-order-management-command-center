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
// Every OM Service Console order action is reachable and runs everywhere it has to: on the page (the action bar or a fulfillment or
// return order's buttons), in the write gate (om-actions.js), and in the sample org behind ?demo=1 (service/demo.js), which
// answers some operations itself and passes the rest through the real gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS, PANELS, BAR } from "../../../public/service-center/order.js";
import { TARGET_ACTIONS } from "../../../public/service-center/order-view.js";
import { OPERATIONS } from "../../../public/service-center/actions/om-actions.js";
import { createDemo } from "../../../public/service-center/demo.js";
import { ORDER_ACTIONS, BAR_GROUPS, RECORD_ACTIONS_NAMED } from "../../../public/service-center/action-catalog.js";
import { RECORD_ACTIONS } from "../../../public/service-center/record-actions.js";

const scopeOf = (k) => PANELS[k].scope;

test('every order action has one button: the bar for the order, the order view for a fulfillment or return order', () => {
  const onBar = BAR.flatMap(([, ks]) => ks), onTarget = { fo: [...TARGET_ACTIONS.foOpen, ...TARGET_ACTIONS.foClosed], ro: TARGET_ACTIONS.ro };
  for (const k of [...onBar, ...onTarget.fo, ...onTarget.ro]) assert.ok(ACTIONS.includes(k), `${k} has a button but no panel`);
  assert.equal(new Set(onBar).size, onBar.length, 'an action is on the bar twice');
  for (const k of ACTIONS) {
    const s = scopeOf(k), where = s === 'order' ? onBar : onTarget[s];
    assert.ok(where?.includes(k), `${k} (${s}) has no button`);
  }
});

test('the catalog names every action once, and every panel takes its label and scope from it', () => {
  assert.deepEqual(Object.keys(ORDER_ACTIONS).sort(), [...ACTIONS].sort());
  const places = new Set([...BAR_GROUPS, ...Object.keys(TARGET_ACTIONS)]);
  for (const [k, x] of Object.entries(ORDER_ACTIONS)) {
    assert.ok(places.has(x.on), `${k} is on ${x.on}, which the page doesn't have`);
    assert.equal(BAR_GROUPS.includes(x.on), x.scope === 'order', `${k}: an order's own action goes on the bar, a fulfillment or return order's beside it`);
    assert.deepEqual([PANELS[k].label, PANELS[k].scope], [x.label, x.scope], k);
  }
  // A record page's own actions (not the ones it opens on the order page).
  const own = Object.entries(RECORD_ACTIONS).flatMap(([obj, acts]) => Object.entries(acts).filter(([, a]) => !a.away).map(([k, a]) => [k, { label: a.label, obj }]));
  assert.deepEqual(Object.fromEntries(own), RECORD_ACTIONS_NAMED);
});

test('the sample org runs every operation the gate takes', async () => {
  const demo = createDemo({ latency: false });
  for (const op of OPERATIONS) {
    // Empty input fails the operation's own checks; what must not come back is "Unknown action".
    const e = await demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify({ op }) }).then(() => null, (x) => x);
    assert.notEqual(e?.message, 'Unknown action', `service/demo.js doesn't answer ${op}`);
  }
});
