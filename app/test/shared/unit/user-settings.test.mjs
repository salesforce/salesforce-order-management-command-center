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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from '../../support/fake-org.mjs';
import { createCore as command } from '../../../public/operations-console/data/core.js';
import { createCore as service } from '../../../public/service-center/data/core.js';
const fields = ['Id','Username','LanguageLocaleKey','LocaleSidKey','TimeZoneSidKey'].map((name) => ({ name }));
const row = { LanguageLocaleKey: 'fr', LocaleSidKey: 'fr_CA', TimeZoneSidKey: 'America/Toronto' };
test('shared settings read retains the Service alias and returns only preferences', async () => {
  const org = fakeOrg({ objects: ['User'], schema: { User: fields }, queries: [[/FROM User/, [row]]] });
  for (const path of ['/api/me', '/api/cs/me']) assert.deepEqual(await org.core.route(path + '?username=agent%40example.com'), { language: 'fr', locale: 'fr_CA', timeZone: 'America/Toronto' });
  assert.ok(org.soql().every((q) => q === "SELECT LanguageLocaleKey, LocaleSidKey, TimeZoneSidKey FROM User WHERE Username = 'agent@example.com' LIMIT 1"));
  for (const value of ["a'b", 'a\\b', 'a b', '', 'x'.repeat(81)]) await assert.rejects(org.core.route('/api/me?username=' + encodeURIComponent(value)), /Bad username/);
});
test('both standalone app profiles expose shared settings and handle inaccessible fields', async () => {
  for (const make of [command, service]) {
    const request = async (path, post) => {
      assert.equal(post, undefined);
      if (path === '/sobjects') return { sobjects: [{ name: 'User', queryable: true }] };
      if (path.endsWith('/describe')) return { fields };
      if (path.startsWith('/query?')) return { records: [row] };
      throw new Error(path);
    };
    const core = make({ request, instanceUrl: () => 'https://example.my.salesforce.com' });
    assert.equal((await core.route('/api/me?username=005000000000001AAA')).locale, 'fr_CA');
  }
  const hidden = fakeOrg({ objects: ['User'], schema: { User: [{ name: 'Id' }] } });
  assert.deepEqual(await hidden.core.route('/api/me?username=agent%40example.com'), { language: null, locale: null, timeZone: null });
  assert.deepEqual(hidden.soql(), []);
});
