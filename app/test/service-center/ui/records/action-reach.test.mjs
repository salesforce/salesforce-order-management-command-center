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
// Each record action is reachable from its record page: open the record, click the action's own button, and its panel opens.
// The other record suites open an action by its address; this one is the only place that clicks the way a person does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, exception, openFo, openReturn, openAction, twoUnitReturn } from './fixture.mjs';

const reach = async (t, name, rec, label, options = {}) => {
  const session = await openAction(t, name, rec, options);
  const { page } = session;
  await page.locator('.rec-page').waitFor();
  assert.equal(await page.getByRole('region', { name: label, exact: true }).count(), 0, 'the action is not open before it is clicked');
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.getByRole('region', { name: label, exact: true }).waitFor();
  assert.match(page.url(), /\/r\/\w+\/\w+\/\w+$/, 'the action has its own address once opened');
  session.assertHealthy();
};

test('A process exception’s Change status is reachable from its record page', browser, (t) => reach(t, 'reach-exstatus', exception, 'Change status'));
test('A process exception’s Add a note is reachable from its record page', browser, (t) => reach(t, 'reach-exnote', exception, 'Add a note'));
test('A process exception’s Tie to a case is reachable from its record page', browser, (t) => reach(t, 'reach-excase', exception, 'Tie to a case'));
test('A fulfillment order’s Change status is reachable from its record page', browser, (t) => reach(t, 'reach-fostatus', openFo, 'Change status'));
test('A return’s Change status is reachable from its record page', browser, (t) => reach(t, 'reach-rostatus', openReturn, 'Change status'));
test('A return’s Cancel the return is reachable from its record page', browser, (t) => reach(t, 'reach-rocancel', openReturn, 'Cancel the return'));
test('A return’s Add a note is reachable from its record page', browser, (t) => reach(t, 'reach-ronote', openReturn, 'Add a note'));
test('A return’s Change what’s expected back is reachable from its record page', browser, async (t) => {
  const made = await twoUnitReturn();
  await reach(t, 'reach-roexpected', made.rec, 'Change what’s expected back', { demo: made.demo });
});
