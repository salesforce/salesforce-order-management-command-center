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
// Font weights match Figma's text styles in every theme (W-25304809): Light 300 for big numbers
// and titles, Semibold 600 for strong text and controls. No theme remaps them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const css = read('../../../public/shared/ui/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
const FIGMA = { light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, black: 800 };

// Each top-level rule's selector and body.
const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
const weights = (body) => [...body.matchAll(/--fw-([a-z]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]);

test('every --fw-* token has its Figma weight', () => {
  const root = blocks.filter(([sel]) => sel === ':root').flatMap(([, body]) => weights(body));
  assert.deepEqual(Object.fromEntries(root.map(([k, v]) => [k, Number(v)])), FIGMA);
});

test('no theme overrides a weight, so Light and Dark draw Semibold at a real 600', () => {
  const themed = blocks.filter(([sel]) => sel !== ':root').flatMap(([sel, body]) => weights(body).map(([k]) => `${sel} --fw-${k}`));
  assert.deepEqual(themed, []);
});

test('--fw-display is gone: big numbers use --fw-light', () => {
  for (const p of ['../../../public/shared/ui/tokens.css', '../../../public/operations-console/index.html',
    '../../../public/shared/design/index.html', '../../../public/service-center/index.html']) {
    assert.ok(!read(p).includes('--fw-display'), `${p} still uses --fw-display`);
  }
});

test('pages that draw --fw-light in Archivo load its 300 face', () => {
  // Standard draws in Archivo from Google Fonts; a weight outside the requested range falls back to the nearest face.
  for (const p of ['../../../public/operations-console/index.html', '../../../public/shared/design/index.html']) {
    const range = read(p).match(/family=Archivo:wdth,wght@[\d.]+,(\d+)\.\.(\d+)/);
    assert.ok(range, `${p} has no Archivo request`);
    assert.ok(Number(range[1]) <= FIGMA.light && Number(range[2]) >= FIGMA.bold, `${p} requests Archivo ${range[1]}..${range[2]}`);
  }
});
