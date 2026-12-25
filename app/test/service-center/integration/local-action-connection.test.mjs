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
import { test } from 'node:test';
import { openLocalApi } from '../../support/service-center/local-api.mjs';

test('local Service Console actions require a fresh opt-in after the host changes orgs', async (t) => {
  const calls = [];
  let connection = { username: 'agent@example.test', instanceUrl: 'https://first.my.salesforce.com' };
  let changeDuringAction = false;
  const logoutStarted = Promise.withResolvers();
  const finishLogout = Promise.withResolvers();
  const localApi = await openLocalApi(t, {
    createCore: () => ({ reset() {} }),
    createActions: () => ({ run: async (body) => {
      if (changeDuringAction) {
        connection = { ...connection, username: 'different@example.test' };
        throw new Error('An operation wrapped a failed state read');
      }
      calls.push(body.op);
      return { ok: true };
    } }),
    connectionFactory: () => ({ current: () => connection, getConn: async () => connection, requireConn: async () => connection,
      sf: () => { logoutStarted.resolve(); return finishLogout.promise; }, clear() {} }),
  });
  const status = async () => (await localApi('/api/status')).json();
  const action = (proof) => localApi('/api/cs/action', {
    method: 'POST',
    headers: { 'X-OM-Source': 'service', ...(proof && { 'X-OM-Connection': proof }) },
    body: JSON.stringify({ op: 'fostatus.preview' }),
  });

  const first = await status();
  assert.equal((await action(first.connection)).status, 200);
  connection = { ...connection, instanceUrl: 'https://second.my.salesforce.com' };
  const stale = await action(first.connection);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).kind, 'local-connection-changed');
  assert.equal((await action()).status, 409);
  assert.deepEqual(calls, ['fostatus.preview']);

  const second = await status();
  assert.notEqual(second.connection, first.connection);
  assert.equal((await action(second.connection)).status, 200);
  assert.deepEqual(calls, ['fostatus.preview', 'fostatus.preview']);

  changeDuringAction = true;
  const changed = await action(second.connection);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).kind, 'local-connection-changed');
  assert.deepEqual(calls, ['fostatus.preview', 'fostatus.preview']);

  const logout = localApi('/api/logout', { method: 'POST' });
  try {
    await logoutStarted.promise;
    const pending = await status();
    assert.equal(pending.connected, false);
    assert.equal(pending.connection, undefined);
  } finally { finishLogout.resolve(); }
  assert.equal((await logout).status, 200);
});
