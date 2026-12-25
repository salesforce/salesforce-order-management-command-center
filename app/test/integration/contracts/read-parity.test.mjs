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
import fs from 'node:fs';
import { createCore } from '../../../public/composition/om-core.js';
import { recordedRead, withFixedDate } from '../../support/read-parity.mjs';

const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/read-parity.json', import.meta.url)));
test('read-parity fixtures declare UTC and restore the host environment after a failure', async () => {
  assert.equal(baseline.timeZone, 'UTC');
  const clock = globalThis.Date, timezone = process.env.TZ;
  await assert.rejects(withFixedDate(async () => {
    assert.equal(process.env.TZ, 'UTC');
    assert.equal(new Date().getHours(), 12);
    throw new Error('fixture failure');
  }), /fixture failure/);
  assert.equal(globalThis.Date, clock); assert.equal(process.env.TZ, timezone);
});
for (const { url, mode, expected } of baseline.cases) {
  test(`baseline read response and outbound call order: ${mode} ${url}`, async () => {
    const actual = await withFixedDate(() => recordedRead(createCore, url, mode));
    if (url.startsWith('/api/console?')) {
      // Country-leaf describes change scheduling between independent read panels.
      // Preserve every request (including duplicate counts) and exact response.
      const stable = (r) => ({ ...r, calls: [...r.calls].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) });
      assert.deepEqual(stable(actual), stable(expected));
    } else assert.deepEqual(actual, expected);
  });
}
