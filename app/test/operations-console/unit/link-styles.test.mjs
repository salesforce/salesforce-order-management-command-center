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
import { test } from 'node:test';
import { consoleText } from '../../support/console-source.mjs';

test('Operations Console links share the Ghost tokens and keep a themed anchor fallback', () => {
  assert.match(consoleText, /^a\{color:var\(--signal-ink\)\}/m);
  const shared = consoleText.match(/^:is\(a\[href\].*\.record-link\)\{([^}]+)\}/m)?.[1];
  assert.ok(shared);
  for (const declaration of [
    'color:var(--signal-ink)',
    'font-weight:var(--fw-semibold)',
    'text-decoration:none',
    'padding:var(--sp-1) var(--sp-4)',
    'margin:calc(-1 * var(--sp-1)) calc(-1 * var(--sp-4))',
    'border-radius:var(--radius-md)',
  ]) assert.ok(shared.includes(declaration), declaration);
  assert.match(consoleText, /:is\(:hover,:focus-visible\)\{\s*background:var\(--row-hover\);text-decoration:underline/);
});
