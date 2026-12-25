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
// Real shared runners with controlled responses: cancellation failures must require fresh human approval.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from '../../support/fake-dom.mjs';
installDom();
const { S, hooks } = await import('../../../public/service-center/ui.js');
const { runPreview, runSubmit } = await import('../../../public/service-center/panel-kit.js');
const { keyOf, canSubmit } = await import('../../../public/service-center/submit-rule.js');
const body = { op: 'cancel.preview', orderSummaryId: 'DOS000000000007', reason: 'Other', shippingReduction: false, lines: [{ id: 'DOI000000000009', quantity: 1 }] };
beforeEach(() => { S.panel = null; S.rec = null; hooks.render = () => {}; hooks.gate = () => {}; });
const panel = () => ({ preview: { key: keyOf(body), raw: { preview: { grandTotal: 100 } } }, confirm: true, busy: false, error: null });

for (const [name, error, expected] of [
  ['known conflict', Object.assign(new Error('Policy changed'), { status: 409 }), 'Policy changed'],
  ['gateway timeout', Object.assign(new Error('Gateway timeout'), { status: 504 }), 'Check the reloaded order'],
  ['lost connection', new TypeError('Failed to fetch'), 'Check the reloaded order'],
]) test(`Cancel request lifecycle: ${name} clears approval reloads once and never resubmits`, async () => {
  const x = panel(), calls = []; let reloads = 0, done = 0;
  hooks.j = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); throw error; };
  await runSubmit(x, body, { done: () => { done++; }, reload: async () => { reloads++; }, unsureText: 'Check the reloaded order' });
  assert.deepEqual(calls, [{ url: '/api/cs/action', body: { ...body, op: 'cancel.submit', confirm: true } }]);
  assert.equal(reloads, 1); assert.equal(done, 0); assert.equal(x.error, expected);
  assert.equal(x.preview, null); assert.equal(x.confirm, false); assert.equal(x.busy, false);
  assert.equal(canSubmit(x, body), false);
  hooks.j = async () => ({ preview: { grandTotal: 90 } });
  await runPreview(x, body, { current: () => true });
  assert.equal(x.error, null); assert.equal(canSubmit(x, body), false, 'retrying Preview still needs a new agreement');
});

test('Cancel request lifecycle: a pending submit locks submission until its one response completes', async () => {
  const x = panel(); let finish, received;
  hooks.j = (_url, opts) => { received = JSON.parse(opts.body); return new Promise((resolve) => { finish = resolve; }); };
  const done = [], request = runSubmit(x, body, { done: (value) => done.push(value), reload: () => assert.fail('success must not take the failure reload path') });
  assert.equal(x.busy, 'submit'); assert.equal(canSubmit(x, body), false);
  finish({ changeOrderId: 'change-1' }); await request;
  assert.equal(received.confirm, true); assert.deepEqual(done, [{ changeOrderId: 'change-1' }]); assert.equal(x.busy, false);
});

test('Cancel request lifecycle: failed preview clears an older preview and consent before retry', async () => {
  const x = panel(); hooks.j = async () => { throw new Error('Preview unavailable'); };
  await runPreview(x, body, { current: () => true });
  assert.equal(x.preview, null); assert.equal(x.confirm, false); assert.equal(x.error, 'Preview unavailable');
  hooks.j = async () => ({ preview: { grandTotal: 80 } });
  await runPreview(x, body, { current: () => true });
  assert.equal(x.preview.raw.preview.grandTotal, 80); assert.equal(x.error, null); assert.equal(canSubmit(x, body), false);
});

test('Cancel request lifecycle: a preview arriving after the panel closes is discarded', async () => {
  const x = { ...panel(), preview: null }; let finish, current = true;
  hooks.j = () => new Promise((resolve) => { finish = resolve; });
  const request = runPreview(x, body, { current: () => current });
  assert.equal(x.busy, 'preview'); assert.equal(x.confirm, false);
  current = false; finish({ preview: { grandTotal: 80 } }); await request;
  assert.equal(x.preview, null); assert.equal(x.busy, false);
});
