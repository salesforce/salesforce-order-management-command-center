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
// Combined Service hosting uses the Operations Console callback. Service-only static hosting uses its own callback.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.sessionStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { consolePath } = await import("../../../public/composition/browser.js");

test('the service page signs in with the console page as its callback, on Pages and on localhost', () => {
  assert.equal(consolePath('/pages/acme/om-command-console/service/'), '/pages/acme/om-command-console/');
  assert.equal(consolePath('/pages/acme/om-command-console/service/index.html'), '/pages/acme/om-command-console/');
  assert.equal(consolePath('/service/'), '/');
  assert.equal(consolePath('/'), '/');
  assert.equal(consolePath('/index.html'), '/');
  assert.equal(consolePath('/pages/acme/om-command-console/'), '/pages/acme/om-command-console/');
});

test('hosted Service reads are published to the meter with their app source', async (t) => {
  t.mock.method(globalThis.sessionStorage, 'getItem', () => JSON.stringify({ accessToken: 'fixture', instanceUrl: 'https://fixture.my.salesforce.com', apiVersion: '68.0' }));
  const api = t.mock.method(globalThis, 'fetch', async () => Response.json({ records: [{ Id: '005000000000001AAA' }] }));
  const service = await import('../../../public/service-center/transport/browser.js');
  t.after(() => { service.meter.reset(); service.meter.close(); });
  await service.route('/api/cs/me?username=reader@example.com');
  assert.equal(api.mock.callCount(), 1);
  assert.deepEqual(service.meter.entries().map(({ source }) => source), ['service']);
});

test('the Service-only static build publishes the Service callback and excludes Operations assets', (t) => {
  const output = mkdtempSync(join(tmpdir(), 'om-service-static-site-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../../../tools/shared/static-site.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--service', output], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);

  const html = readFileSync(join(output, 'service/index.html'), 'utf8');
  assert.match(html, /<html data-service-only lang="en">/);
  assert.match(html, /service-center\/app.js/);
  for (const name of ['index.html', 'operations-console', 'composition', 'om-command-browser.js', 'source-layout.js']) {
    assert.equal(existsSync(join(output, name)), false, name);
  }
  const source = new URL('../../../public/service-center/index.html', import.meta.url);
  assert.doesNotMatch(readFileSync(source, 'utf8'), /data-service-only/);
});
