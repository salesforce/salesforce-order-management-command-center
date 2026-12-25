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
import { openLocalApi } from '../../support/service-center/local-api.mjs';

test('local action previews bind inputs and signed-in org to an expiring one-use approval', async (t) => {
  const ops = [], actor = { username: 'fixture@example.test', instanceUrl: 'https://fixture.my.salesforce.com' };
  let conn = actor;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const localApi = await openLocalApi(t, {
    createCore: () => ({}),
    connectionFactory: () => ({ requireConn: async () => conn }),
    createActions: () => ({
      operations: ['fostatus.preview', 'fostatus.submit'],
      run: async (body) => { ops.push(body); return { ok: true }; },
    }),
  });
  const action = (body) => localApi('/api/cs/action', {
    method: 'POST', body: JSON.stringify(body),
  });
  const preview = { op: 'fostatus.preview', from: { status: 'Allocated', description: 'Fixture record' }, status: 'Pick Complete' };
  const submit = { op: 'fostatus.submit', from: { description: 'Fixture record', status: 'Allocated' }, status: preview.status, confirm: true };
  const approval = async () => (await (await action(preview)).json()).approvalToken;
  assert.equal((await action(submit)).status, 409);
  const approvalToken = await approval();
  assert.match(approvalToken, /^[a-zA-Z0-9_-]+$/);
  assert.equal((await action({ ...submit, status: 'Pack Complete', approvalToken })).status, 409);
  conn = { ...actor, instanceUrl: 'https://another.my.salesforce.com' };
  assert.equal((await action({ ...submit, approvalToken })).status, 409);
  conn = actor;
  const results = await Promise.all([action({ ...submit, approvalToken }), action({ ...submit, approvalToken })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const lastApproval = await approval();
  now += 5 * 60_000;
  assert.equal((await action({ ...submit, approvalToken: lastApproval })).status, 409);
  assert.deepEqual(ops, [preview, submit, preview]);
});
