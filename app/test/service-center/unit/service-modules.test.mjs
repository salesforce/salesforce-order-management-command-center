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
// Every OM Service Console module parses. `node --check` doesn't prove it: it reads a .js file here as CommonJS and passes an ES module
// with a syntax error (horizons.js lost a parenthesis that way, and no other test imports it). Importing each one does. A module
// that touches the page when it loads (app.js) fails with a ReferenceError here, which is fine: only a SyntaxError counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from "../../support/source-view.mjs";

const DIR = new URL("../../../public/service-center/", import.meta.url);
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.js'));

test('every OM Service Console module parses', async () => {
  const bad = [];
  for (const f of FILES) await import(new URL(f, DIR).href).catch((e) => { if (e instanceof SyntaxError) bad.push(`${f}: ${e.message}`); });
  assert.deepEqual(bad, []);
  assert.ok(FILES.length > 30, 'the folder was read');
});
