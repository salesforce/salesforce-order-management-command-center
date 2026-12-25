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
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startHost } from '../../../node/shared/host.mjs';

const run = promisify(execFile);
const check = fileURLToPath(new URL('../../../tools/agent-check.mjs', import.meta.url));
const ORDER = '1Os000000000001AAA', EXCEPTION = '0oR000000000001AAA';

test('Agentforce rescoring opens a local session before fetching its record facts', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'agent-scoring-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const report = path.join(folder, 'saved.json');
  const status = {
    case: 'console', q: 'What is the status of order summary 00042?', text: '00042 is Fulfilled.',
    sent: 'Read only', hash: '', steps: [], fail: 'previous result', ok: false,
  };
  const blocked = { ...status, fail: "named an action that isn't a read" };
  const noRequest = { ...status, sent: '', fail: 'request timed out' };
  await writeFile(report, JSON.stringify({ label: 'fixture', results: [status, { ...status, text: ' ' }, blocked, noRequest] }));
  const reads = [];
  let opening;
  const server = startHost({
    port: 0, announce: (url) => { opening = new URL(url); },
    connectionFactory: () => ({ requireConn: async () => null }),
    createCore: () => ({ route: async (url) => {
      reads.push(url);
      if (url === `/api/cs/order/${ORDER}`) return { order: { AccountId: '001000000000001AAA', OrderNumber: '00042', Status: 'Fulfilled' } };
      if (url === `/api/cs/record/ProcessException/${EXCEPTION}`) return { accountId: '001000000000001AAA' };
      throw new Error('Unexpected fixture read');
    } }),
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  opening.hostname = '127.0.0.1';
  const args = [check, '--rescore', '--order', ORDER, '--exception', EXCEPTION, report];
  const env = { ...process.env, OM_LOCAL_SESSION_URL: opening.href };
  await assert.rejects(run(process.execPath, [...args, '--base', 'http://127.0.0.1:1'], { env }),
    (error) => error.stderr.includes('--base must match') && !error.stderr.includes(opening.href));
  assert.deepEqual(reads, []);
  await run(process.execPath, args, { env });
  assert.deepEqual(reads, [`/api/cs/order/${ORDER}`, `/api/cs/record/ProcessException/${EXCEPTION}`]);
  const updated = JSON.parse(await readFile(report, 'utf8'));
  assert.equal(updated.results[0].ok, true);
  assert.equal(updated.results[0].fail, null);
  assert.equal(updated.results[1].ok, false);
  assert.equal(updated.results[1].fail, 'empty reply');
  assert.deepEqual(updated.results.slice(2), [blocked, noRequest]);
  assert.ok(updated.rescoredAt);
  assert.ok(!JSON.stringify(updated).includes(opening.href));
});
