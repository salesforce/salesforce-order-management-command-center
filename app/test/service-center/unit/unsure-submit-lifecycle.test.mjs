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
// Take the payment and Collect an invoice: a submit with no answer is sent once, never again, even after every timer has run.
// The UI tests only see the page right after the answer; this drives the shared runner with a fake clock instead.
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from '../../support/fake-dom.mjs';
installDom();
const { S, hooks } = await import('../../../public/service-center/ui.js');
const { runSubmit } = await import('../../../public/service-center/panel-kit.js');
const { keyOf, canSubmit } = await import('../../../public/service-center/submit-rule.js');
const saved = { ...hooks };
beforeEach(() => { S.panel = null; S.rec = null; hooks.render = () => {}; hooks.gate = () => {}; });
afterEach(() => { Object.assign(hooks, saved); });

for (const op of ['pay', 'collect']) test(`${op}: a submit with no answer is sent once, and not again after every timer has run`, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const body = { op: `${op}.preview`, orderSummaryId: '1Os000000000001AAA', amount: 25 };
  const x = { preview: { key: keyOf(body) }, confirm: true, busy: false, error: null };
  const calls = []; let reloads = 0;
  hooks.j = async (url, opts) => { calls.push(JSON.parse(opts.body)); throw Object.assign(new Error('Timed out'), { status: 504, unsure: true }); };
  await runSubmit(x, body, { done: () => assert.fail('no answer is not a result'), reload: async () => { reloads++; }, unsureText: 'unsure' });
  t.mock.timers.tick(60 * 60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((c) => c.op), [`${op}.submit`]);
  assert.equal(calls[0].confirm, true);
  assert.equal(reloads, 1); assert.equal(x.error, 'unsure');
  assert.equal(x.preview, null); assert.equal(x.confirm, false); assert.equal(canSubmit(x, body), false);
});
