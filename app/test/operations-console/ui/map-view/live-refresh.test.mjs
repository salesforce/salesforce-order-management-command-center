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

import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlaywright, T0 } from '../../../../tools/browser-kit.mjs';
import { demoData } from '../../../../public/operations-console/console-demo.js';
import { commandDataTestOptions, openCommandData } from '../../../support/operations-console/data.mjs';

const pw = await loadPlaywright();
const interval = 300_000;

async function setupPolling(page) {
  await page.clock.install({ time: T0 });
  await page.clock.pauseAt(T0 + 1000);
  await page.addInitScript(() => {
    const request = window.fetch;
    window.commandPollReads = 0;
    window.commandVisible = true;
    window.commandFocused = true;
    // Count at dispatch so the paused-clock assertions do not depend on when
    // the request reaches Playwright's route handler in another process.
    window.fetch = (input, ...args) => {
      const url = input instanceof Request ? input.url : input;
      if (new URL(url, location.href).pathname === '/api/console') window.commandPollReads++;
      return request(input, ...args);
    };
    Object.defineProperty(document, 'hidden', { get: () => !window.commandVisible });
    document.hasFocus = () => window.commandFocused;
  });
}

function setPresence(page, visible, focused, events) {
  return page.evaluate(({ visible, focused, events }) => {
    window.commandVisible = visible;
    window.commandFocused = focused;
    for (const type of events) {
      const target = type === 'visibilitychange' ? document : window;
      target.dispatchEvent(new Event(type));
    }
  }, { visible, focused, events });
}

test('Command polling stays passive by default, resumes a missed poll once and stops when switched off', commandDataTestOptions(pw), async (t) => {
  const s = await openCommandData(t, pw, 'command-polling', { setup: setupPolling });
  const { page } = s;
  const count = () => page.evaluate(() => window.commandPollReads);
  const pollAfter = async (action) => {
    const read = s.next('/api/console');
    await action();
    await read.expectQuery({ range: '90d', money: 'record' });
    await read.reply(demoData('90d'));
  };

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const cadence = page.locator('#every');
  assert.equal(await cadence.inputValue(), 'off');
  await page.clock.fastForward(interval * 2);
  assert.equal(await count(), 1);

  await pollAfter(() => cadence.selectOption(String(interval / 1000)));
  assert.equal(await count(), 2);

  await pollAfter(() => page.clock.fastForward(interval));
  assert.equal(await count(), 3);

  await setPresence(page, false, true, ['visibilitychange']);
  await page.clock.fastForward(interval * 2);
  assert.equal(await count(), 3, 'a hidden page stays passive even if focused');
  await pollAfter(() => setPresence(page, true, true, ['visibilitychange', 'visibilitychange']));
  assert.equal(await count(), 4, 'becoming visible runs the missed refresh once without a focus event');

  await setPresence(page, true, false, ['blur']);
  await page.clock.fastForward(interval);
  assert.equal(await count(), 4, 'a visible page also pauses when it loses focus');
  await setPresence(page, true, false, ['visibilitychange']);
  await page.clock.fastForward(interval);
  assert.equal(await count(), 4, 'a visibility event cannot resume polling without focus');
  await pollAfter(() => setPresence(page, true, true, ['focus', 'visibilitychange', 'focus']));
  assert.equal(await count(), 5, 'refocusing runs the missed refresh once');
  await page.clock.fastForward(interval - 1);
  assert.equal(await count(), 5);

  await pollAfter(() => page.clock.runFor(1));
  assert.equal(await count(), 6, 'the resumed interval runs once at the selected cadence');
  await cadence.selectOption('off');
  await page.clock.fastForward(interval * 2);
  assert.equal(await count(), 6);
  s.healthy();
});
