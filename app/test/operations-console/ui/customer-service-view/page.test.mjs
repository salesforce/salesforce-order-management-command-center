import assert from 'node:assert/strict';
import { test } from 'node:test';
import { html, pageScript } from '../../../support/console-source.mjs';

test('retired embedded Service page is absent from Operations Console navigation', () => {
  assert.doesNotMatch(html, /href="#service"|id="service"/);
  assert.match(pageScript, /if \(page === 'service'\) \{\s*history\.replaceState/);
});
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
