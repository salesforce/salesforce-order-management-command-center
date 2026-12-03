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
import test from 'node:test';
import assert from 'node:assert/strict';
import { US_STATES, usStateOf, usMapPlace } from '../../../public/shared/data/map-address.js';
import { STATES } from '../../../public/operations-console/console-geo.js';

test('the map and drilldown use the same 50 states and DC', () => {
  assert.deepEqual(US_STATES, Object.fromEntries(Object.entries(STATES).map(([code, [name]]) => [code, name])));
  assert.equal(Object.keys(US_STATES).length, 51);
});

test('US state resolution accepts names and codes without inherited properties', () => {
  for (const input of ['tx', ' Texas ', 'US-TX']) assert.equal(usStateOf(input), 'TX');
  assert.equal(usStateOf('New   York'), 'NY');
  for (const input of [null, '', '(blank)', 'ROO', 'toString', 'constructor', '__proto__']) assert.equal(usStateOf(input), null);
});

test('a missing country retains US placement but explicit foreign countries take priority', () => {
  for (const country of [null, '', ' US ', 'usa', 'United States', 'United   States of America'])
    assert.deepEqual(usMapPlace('California', country), { state: 'CA', bucket: null, country: 'US' });
  for (const country of ['CA', 'CAN', 'Canada', 'MX', 'Mexico', 'unknown', '<script>'])
    assert.deepEqual(usMapPlace('CA', country), { state: null, bucket: 'country', country });
});

test('country-only, blank and invalid US states have distinct bucket meanings', () => {
  assert.deepEqual(usMapPlace('', 'US'), { state: null, bucket: 'country', country: 'US' });
  assert.deepEqual(usMapPlace(null, 'MX'), { state: null, bucket: 'country', country: 'MX' });
  for (const state of [null, '', '  ', '(blank)', '(BLANK)'])
    assert.deepEqual(usMapPlace(state, null), { state: null, bucket: 'blank', country: null });
  assert.deepEqual(usMapPlace('ROO', 'US'), { state: null, bucket: 'unknown', country: 'US' });
  assert.deepEqual(usMapPlace('ROO', null), { state: null, bucket: 'unknown', country: null });
});
