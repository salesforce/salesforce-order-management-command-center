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
import { once } from 'node:events';
import { startHost } from '../../../node/shared/host.mjs';

export async function openLocalApi(t, options) {
  let opening;
  const host = startHost({ ...options, port: 0, announce: (url) => { opening = new URL(url); } });
  await once(host, 'listening');
  t.after(() => new Promise((resolve) => host.close(resolve)));
  opening.hostname = '127.0.0.1';
  const bootstrap = await fetch(opening, { headers: { Accept: 'application/json' } });
  assert.equal(bootstrap.status, 200);
  const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
  const { originProof } = await bootstrap.json();
  assert.ok(cookie && originProof, 'the local session supplies a cookie and proof');

  return (path, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Cookie', cookie);
    headers.set('X-OM-Local-Session', originProof);
    if (init.method && init.method !== 'GET') {
      headers.set('Origin', opening.origin);
      headers.set('Content-Type', 'application/json');
    }
    return fetch(opening.origin + path, { ...init, headers });
  };
}
