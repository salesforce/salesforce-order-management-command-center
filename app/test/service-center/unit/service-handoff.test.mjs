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
// Inside Salesforce, what needs an API with no Apex method opens in the full app instead (ui.js handOff): New order's Commerce
// checkout, and an exchange in a B2C Commerce store (only the store's own cart pricing taxes the replacements). Once the agent
// allows OM Service Console's API access (the relay's named credential), they run in Salesforce too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hooks, handOff, FULL_APP } from "../../../public/service-center/ui.js";
import { ACTIONS } from "../../../public/service-center/order.js";

test('inside Salesforce New order hands off, and Exchange in a B2C Commerce store; nothing does outside it', () => {
  const kinds = ['new'], b2ce = { store: { type: 'B2CE' } }, b2c = { store: { type: 'B2C' } };
  hooks.inOrg = false;
  assert.ok(kinds.every((k) => !handOff(k)) && !handOff('exchange', b2ce), 'outside Salesforce every screen runs here');
  hooks.inOrg = true;
  try {
    assert.deepEqual(kinds.filter(handOff), kinds);
    assert.deepEqual(ACTIONS.filter((k) => handOff(k, b2c)), [], 'on a Lightning store’s order every action runs in Salesforce');
    assert.deepEqual(ACTIONS.filter((k) => handOff(k, b2ce)), ['exchange'], 'on a B2C Commerce order, only Exchange hands off');
    assert.ok(['edit', 'swap', 'exchange', 'cancel', 'adjust', 'return', 'rma', 'receive', 'focancel', 'fomove', 'focreate', 'reship'].every((k) => ACTIONS.includes(k)));
    hooks.apiAccess = true;
    assert.deepEqual([...kinds, ...ACTIONS].filter((k) => handOff(k, b2ce)), [], 'once the agent allows API access, nothing hands off');
  } finally { hooks.inOrg = false; hooks.apiAccess = false; }
  assert.match(FULL_APP, /^https?:\/\/[^/]+\/service\/$/, 'the full app is the service page, so a #/… route lands on the same screen');
});
