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
// End-to-end tests of OM Service Console's change reasons in demo mode, one per action: open an order, open Edit, Cancel, Adjust or Return,
// and check that its Reason picker offers its own list (REASONS_BY_ACTION in om-reads.js). Each keeps its own video, so the actions
// can be shown one by one: app/artifact/ui-test-videos/service-reasons-<action>.webm. Same setup and switches as walkthrough.test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPlaywright, until } from '../../../tools/browser-kit.mjs';
import { openServiceSession } from '../../support/service-center/session.mjs';
import { REASONS_BY_ACTION } from "../../../public/shared/data/om-reads.js";
const pw = await loadPlaywright();
const skip = pw ? false : 'Playwright is needed (PLAYWRIGHT=<path to playwright-core/index.mjs>)';
const ACCOUNT = 'DACC00000000001';
const ORDERS = { edit: 'DOS000000000007', cancel: 'DOS000000000007', adjust: 'DOS000000000007', return: 'DOS000000000012' }; // Return needs a fulfilled order
// What each action must not offer, to show the lists differ.
const NOT = { edit: 'Damaged', cancel: 'Damaged', adjust: 'Duplicate Order', return: 'Unknown' };

for (const action of Object.keys(REASONS_BY_ACTION)) {
  test(`${action} offers its own change reasons`, { skip }, async () => {
    const session = await openServiceSession(pw, `service-reasons-${action}`, { path: '/service/?demo=1' });
    const { page, url } = session;
    const step = (fn) => fn();
    try {
      assert.ok(await until(page, '#q, #fq', 15000), 'OM Service Console drew');
      await step(() => page.goto(`${url}/service/?demo=1#/c/${ACCOUNT}/o/${ORDERS[action]}/${action}`));
      assert.ok(await until(page, 'select[aria-label="Reason"]', 10000), `${action} shows a Reason picker`);

      // Lay the picker's list out open (it is only drawn that way, for the video), then choose the last reason.
      const reasons = await page.evaluate(() => {
        const s = document.querySelector('select[aria-label="Reason"]');
        s.scrollIntoView({ block: 'center' });
        s.size = s.options.length;
        return [...s.options].map((o) => o.value).filter(Boolean);
      });
      await step(() => page.locator('select[aria-label="Reason"]').first().selectOption(reasons.at(-1)));

      assert.deepEqual([...reasons].sort(), [...REASONS_BY_ACTION[action]].sort(), action); // the demo org has every value of the map
      assert.ok(!reasons.includes(NOT[action]), `${action} has no ${NOT[action]}`);
      session.assertHealthy();
    } finally {
      await session.close();
    }
  });
}
