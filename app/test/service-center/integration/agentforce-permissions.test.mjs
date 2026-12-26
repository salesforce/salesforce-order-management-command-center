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
import { readFileSync } from 'node:fs';
import { createPlatform } from '../../../public/service-center/transport/platform.js';

const permission = (project, name) => readFileSync(new URL(
  `../../../../org/${project}/force-app/main/default/permissionsets/${name}.permissionset-meta.xml`,
  import.meta.url,
), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

const enabledClasses = (xml) => [...xml.matchAll(/<classAccesses>\s*<apexClass>([^<]+)<\/apexClass>\s*<enabled>true<\/enabled>\s*<\/classAccesses>/g)]
  .map(([, name]) => name);

test('the Service permission set description fits the Salesforce metadata limit', () => {
  const xml = permission('service-app', 'SOM_Service_Access');
  const description = xml.match(/<description>([^<]+)<\/description>/)?.[1];
  assert.ok(description, 'Missing permission set description');
  const length = description.replace(/&(?:amp|apos|gt|lt|quot|#[0-9]+|#x[0-9a-f]+);/gi, 'x').length;
  assert.ok(length <= 255, `Permission set description is ${length} characters (maximum 255)`);
});

test('the opt-in Service Agentforce permission grants only the existing chat relay', () => {
  const relay = permission('service-app', 'SOM_Service_Agentforce_Access');
  assert.deepEqual(enabledClasses(relay), ['SomConsoleAgent']);
  assert.deepEqual([...relay.matchAll(/<([A-Za-z]+)(?:[\s>])/g)].map(([, tag]) => tag).sort(),
    ['PermissionSet', 'apexClass', 'classAccesses', 'description', 'enabled', 'hasActivationRequired', 'label']);
  assert.ok(!enabledClasses(permission('service-app', 'SOM_Service_Access')).includes('SomConsoleAgent'));
});

test('Service platform chat uses the relay with only the Service and Agentforce permission sets', async () => {
  const grants = [
    ...enabledClasses(permission('service-app', 'SOM_Service_Access')),
    ...enabledClasses(permission('service-app', 'SOM_Service_Agentforce_Access')),
    ...enabledClasses(permission('agent', 'SOM_Agent_Access')),
  ];
  const chat = [];
  const platform = createPlatform({ async fetchImpl(url, request) {
    if (url.endsWith('/ui-api/session/csrf')) return Response.json({ csrfToken: 'fixture-token' });
    assert.equal(url, '/services/apexrest/somconsole/agent');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers['X-CSRF-Token'], 'fixture-token');
    for (const name of ['SomConsoleAgent', 'SomAgentQuery', 'SomAgentDescribe']) {
      if (!grants.includes(name)) return Response.json([{ message: `Missing access to ${name}` }], { status: 403 });
    }
    chat.push(JSON.parse(request.body));
    return Response.json({ sessionId: 'agent-session', text: 'I can help with that order.' });
  } });
  const post = (route, body) => platform.route(route, { method: 'POST', body: JSON.stringify(body) });
  const { sessionId } = await post('/api/agent/session', {});
  const reply = await post('/api/agent/message', { sessionId, text: 'Summarize this order' });
  assert.equal(reply.text, 'I can help with that order.');
  await post('/api/agent/message', { sessionId, text: 'What else can I check?' });
  assert.deepEqual(chat, [
    { text: 'Summarize this order', sessionId: null },
    { text: 'What else can I check?', sessionId: 'agent-session' },
  ]);
});
