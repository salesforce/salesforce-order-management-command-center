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
import { baselineMoves, caseParity } from '../../tools/shared/check-case-parity.mjs';

const options = { files: { 'old.test.mjs': [[0, 'same name'], [0, 'same name'], [1, 'nested']] }, moves: { 'old.test.mjs': 'owned/new.test.mjs' } };
const records = ['same name', 'same name', 'nested'].map((name, i) => ({ file: 'owned/new.test.mjs', name, nesting: i === 2 ? 1 : 0, passed: true, skipped: false }));
test('case parity retains duplicate names, nesting and moved registration files', () => {
  assert.deepEqual(caseParity(records, options), { baseline: 3, executed: 3, added: 0 });
});
test('case parity recognizes renamed Orders cases at their shared registration path', () => {
  const oldKit = 'app/test/om-command-center/dashboard/dashboard-kit.mjs';
  const cases = [
    ['Dashboard returns: every period updates cards dates grain and export', 'Dashboard orders: every period updates order KPIs and returns dates grain and export'],
    ['Dashboard orders: view controls routes and all eight keyboard shortcuts', 'Dashboard customers: sidebar links preserve reporting controls and legacy routes'],
  ];
  const reported = cases.map(([, name]) => ({ file: baselineMoves[oldKit], name, nesting: 0, passed: true }));
  const files = { [oldKit]: cases.map(([name]) => [0, name]) };
  assert.deepEqual(caseParity(reported, { files }), { baseline: 2, executed: 2, added: 0 });
});
test('case parity recognizes the renamed theme-menu case after Graphite was removed', () => {
  const oldFile = 'app/test/themes.test.mjs';
  const reported = [{ file: baselineMoves[oldFile], name: 'both theme controls offer Light and Dark only, and no Graphite theme is left', nesting: 0, passed: true }];
  const files = { [oldFile]: [[0, 'both theme controls offer the three themes']] };
  assert.deepEqual(caseParity(reported, { files }), { baseline: 1, executed: 1, added: 0 });
});
test('a replacement case cannot conceal a lost baseline case behind the same count', () => {
  assert.throws(() => caseParity([records[0], records[2], { ...records[1], name: 'replacement' }], options), /Missing baseline case/);
});
test('skipped, failing and incorrectly nested baseline cases fail the gate', () => {
  for (const change of [{ skipped: true }, { passed: false }, { nesting: 1 }, { file: 'wrong.test.mjs' }]) {
    assert.throws(() => caseParity([{ ...records[0], ...change }, ...records.slice(1)], options), /did not pass|Missing baseline case/);
  }
});
test('the case gate rejects a failing added case even when every baseline case passed', () => {
  assert.throws(() => caseParity([...records, { ...records[0], name: 'added', passed: false }], options), /Case did not pass: owned\/new.test.mjs: added/);
});
