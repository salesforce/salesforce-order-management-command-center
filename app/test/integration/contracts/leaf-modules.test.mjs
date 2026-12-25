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
// The rules two places enforce live in modules that import nothing (docs/adr/0003-pure-rule-modules.md): the page, the write
// gate, the read model and the tests all load the same copy, and none of them drags in the network or the DOM with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";

const LEAVES = ['om-rules.js', 'shared/transport/om-http.js', 'om-config.js', 'om-mode.js', 'om-bundles.js', 'console-state.js', 'service/routes.js', 'service/submit-rule.js', 'service/action-catalog.js', 'service/undo.js',
  'om-actions-returns.js', 'om-actions-fulfillment.js', 'om-actions-money.js', 'om-actions-records.js', 'om-actions-payments.js'];
const read = (f) => readFileSync(new URL(`../../../public/${f}`, import.meta.url), 'utf8');
// The code without its comments (a comment may well mention the page or a fetch).
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

test('each leaf module imports nothing', () => {
  for (const f of LEAVES) {
    const s = code(read(f));
    assert.doesNotMatch(s, /^\s*import\b/m, `${f} imports something`);
    assert.doesNotMatch(s, /\bimport\(/, `${f} imports something later`);
    // om-mode.js reads the page's address and sign-in state, once, to say which mode it's in; nothing else may.
    if (f !== 'om-mode.js') assert.doesNotMatch(s, /\b(?:document|window|location|localStorage|sessionStorage)\.|\bfetch\(|XMLHttpRequest/, `${f} reaches the page or the network`);
  }
});

test('what used to hold a rule hands on the leaf’s copy, not its own', async () => {
  const rules = await import("../../../public/shared/data/om-rules.js"), core = await import("../../../public/composition/om-core.js"), actions = await import("../../../public/service-center/actions/om-actions.js");
  for (const k of ['CUSTOMER_FIELDS', 'customerRecords', 'policyCheck', 'policyRule', 'creditRoom', 'moneyState', 'MONEY_SETTLE_MS', 'CHARGE_SETTLE_MS']) assert.equal(core[k], rules[k], `om-core.js ${k}`);
  for (const k of ['STATUS_RE', 'WAREHOUSE_STATUS', 'RETURN_NOT_SET']) assert.equal(actions[k], rules[k], `om-actions.js ${k}`);
  const http = await import("../../../public/shared/transport/om-http.js");
  for (const k of ['READ_ONLY_POSTS', 'errorText']) assert.equal(core[k], http[k], `om-core.js ${k}`);
});
