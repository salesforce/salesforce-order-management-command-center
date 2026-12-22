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
// Font sizes and spacing are rem, so text and layout follow the browser's font size (W-25305399).
// Figma stays in px; code maps 16px = 1rem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const FILES = { shared: '../../../public/shared/ui/tokens.css' };
const decls = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--(?:fs|sp)-[a-z0-9]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]);

for (const [name, path] of Object.entries(FILES)) {
  test(`${name}: every --fs-* and --sp-* token is rem or another token, never px`, () => {
    const all = decls(read(path));
    assert.ok(all.length > 30, 'the scale is there');
    for (const [prop, val] of all) {
      assert.ok(/^(\d*\.?\d+rem|var\(--(fs|sp)-[a-z0-9]+\))$/.test(val), `${prop}:${val} should be rem or a token`);
    }
  });
}

test('the rem values are the old px values at a 16px root', () => {
  const css = read(FILES.shared);
  const rem = (prop) => Number(new RegExp(`${prop}:(\\d*\\.?\\d+)rem`).exec(css)[1]) * 16;
  const base = { '--sp-1': 2, '--sp-4': 8, '--sp-8': 16, '--sp-11': 32, '--fs-3xs': 10.5, '--fs-md': 12.5, '--fs-base': 13, '--fs-body': 14, '--fs-lg': 16, '--fs-hero': 48 };
  for (const [prop, px] of Object.entries(base)) assert.equal(rem(prop), px, prop);
});


test('nothing sets the root font size in px, so the browser default is kept', () => {
  for (const p of Object.values(FILES)) assert.doesNotMatch(read(p), /(^|[},\s])(html|:root)\s*\{[^}]*font-size\s*:\s*[\d.]+px/);
});
