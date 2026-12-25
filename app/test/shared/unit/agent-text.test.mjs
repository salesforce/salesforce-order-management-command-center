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
import { cleanAgentText } from '../../../public/shared/agent/agent-text.js';

test('Agentforce record text keeps labels, omits URL destinations and caps the result', () => {
  assert.equal(cleanAgentText('Read [the shipment](https://example.test/shipment) before calling.', 200), 'Read the shipment before calling.');
  assert.equal(cleanAgentText('Use [www.example.test](https://example.test/reference)', 200), 'Use');
  assert.equal(cleanAgentText('See https://example.test/shipment', 200), 'See');
  assert.equal(cleanAgentText('See //example.test/shipment', 200), 'See');
  assert.equal(cleanAgentText('Follow up tomorrow https://example.test', 9), 'Follow up');
  assert.equal(cleanAgentText(null, 200), '');
});

test('Agentforce record text omits bare host links and URLs without an authority', () => {
  assert.equal(cleanAgentText('A sample.test/shipment, B tel:+15550100, C sms:+15550101, D mailto:customer@example.test.', 200), 'A , B , C , D .');
  assert.equal(cleanAgentText('Reference=https://example.test/shipment', 200), 'Reference=');
  assert.equal(cleanAgentText('Keep the order label, e.g. Exp. 12, version 1.2 and customer@example.test.', 200),
    'Keep the order label, e.g. Exp. 12, version 1.2 and customer@example.test.');
});

test('Agentforce record text keeps separate Markdown labels and scans a bounded input', () => {
  assert.equal(cleanAgentText('Keep [status](orders/1) and [update](orders/2).\r\nUnfinished [shipment](pending', 200),
    'Keep status and update.\r\nUnfinished [shipment](pending');
  const longNote = 'A [summary](pending\n' + 'A separate update.\n'.repeat(4000);
  const cleaned = cleanAgentText(longNote, 32_000);
  assert.ok(cleaned.startsWith('A [summary](pending\nA separate update.'));
  assert.equal(cleaned.length, 32_000);
  assert.equal(cleanAgentText(' '.repeat(64_000) + ' Beyond the scan ceiling', 200), '');
});
