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
import { POLICY_CLS } from '../../support/apex-source.mjs';

test('the policy reader verifies order access before loading privileged facts', () => {
  const access = /\bSELECT\s+Id\s+FROM\s+OrderSummary\b[^;\]]*\bWITH\s+USER_MODE\b/i.exec(POLICY_CLS);
  const policyConfig = /containsKey\s*\(\s*'som_adjustment_policy__c'/i.exec(POLICY_CLS);
  const facts = /\bFROM\s+OrderSummary\b[^;\]]*\bAccessLevel\s*\.\s*SYSTEM_MODE\b/i.exec(POLICY_CLS);
  assert.ok(access && policyConfig && facts);
  assert.ok(access.index < policyConfig.index && policyConfig.index < facts.index,
    'verify access before discovering policies or loading privileged facts');
});
