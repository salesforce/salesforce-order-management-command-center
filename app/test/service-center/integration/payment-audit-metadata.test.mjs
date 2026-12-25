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
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const metadata = new URL('../../../../org/service-app/force-app/main/default/', import.meta.url);
const read = (name) => readFileSync(new URL(name, metadata), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

test('the payment audit package persists after-commit events through its active subscriber', () => {
  const event = read('objects/SomServicePaymentAuditEvent__e/SomServicePaymentAuditEvent__e.object-meta.xml');
  const flow = read('flows/SomServicePersistPaymentAudit.flow-meta.xml');
  const start = flow.match(/<start>([\s\S]*?)<\/start>/)?.[1] ?? '';
  const create = flow.match(/<recordCreates>([\s\S]*?)<\/recordCreates>/)?.[1] ?? '';
  assert.match(event, /<publishBehavior>PublishAfterCommit<\/publishBehavior>/);
  assert.match(flow, /<status>Active<\/status>/);
  assert.match(start, /<object>SomServicePaymentAuditEvent__e<\/object>/);
  assert.match(start, /<triggerType>PlatformEvent<\/triggerType>/);
  const action = start.match(/<targetReference>(\w+)<\/targetReference>/)?.[1];
  assert.ok(action);
  assert.equal(create.match(/<name>(\w+)<\/name>/)?.[1], action);
  assert.match(create, /<object>SomServicePaymentAudit__c<\/object>/);
  assert.match(create, /<inputAssignments>\s*<field>EventData__c<\/field>\s*<value>\s*<elementReference>\$Record\.EventData__c<\/elementReference>/);
});
