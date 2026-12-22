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
// Line heights come from Figma's text styles (W-25302676). Figma gives px; code writes rem at a 16px root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const tokens = read('../../../public/shared/ui/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
const consoleCss = read('../../../public/operations-console/index.html');

// Figma text style -> [font size, line height] in px, and the token that carries the line height.
const FIGMA = {
  caption: [12, 16, '--lh-xs'], body: [14, 20, '--lh-sm'], 'body-large': [16, 24, '--lh-md'], subheading: [20, 28, '--lh-lg'],
  heading: [24, 32, '--lh-xl'], page: [28, 36, '--lh-2xl'], title: [30, 36, '--lh-2xl'], kpi: [36, 40, '--lh-3xl'], display: [48, 52, '--lh-4xl'],
};
// Every top-level block as [selector, body]. The scale lives in the plain :root block that holds --lh-tight.
const blocks = [...tokens.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
const root = blocks.find(([sel, body]) => sel === ':root' && body.includes('--lh-tight'))[1];
const remOf = (name) => {
  const m = new RegExp(`${name}:(\\d*\\.?\\d+)rem;`).exec(root);
  assert.ok(m, `${name} is set in rem in :root`);
  return Number(m[1]) * 16;
};

test('each Figma text style has a line-height token with its value', () => {
  for (const [style, [, px, name]] of Object.entries(FIGMA)) assert.equal(remOf(name), px, `${style}: ${name}`);
});

test('the scale is the eight Figma line heights, in order', () => {
  const names = ['--lh-xs', '--lh-sm', '--lh-md', '--lh-lg', '--lh-xl', '--lh-2xl', '--lh-3xl', '--lh-4xl'];
  assert.deepEqual(names.map(remOf), [16, 20, 24, 28, 32, 36, 40, 52]);
});

test('no theme block changes the line-height scale', () => {
  const themes = blocks.filter(([sel]) => sel.includes('data-theme'));
  assert.ok(themes.length > 0, 'tokens.css has theme blocks');
  for (const [sel, body] of themes) assert.doesNotMatch(body, /--lh-(xs|sm|md|lg|xl|2xl|3xl|4xl)\s*:/, sel);
});

test('the console sets no line height in px', () => {
  assert.doesNotMatch(consoleCss, /line-height:\s*\d*\.?\d+px/);
});

// The console runs only in the V4 themes (sf-light, sf-dark), which set their own font sizes. A token's size is read
// from the V4 block first, then from :root, following var() references, so --label-size resolves through --fs-xs.
const v4 = blocks.find(([sel]) => sel === ':root[data-theme^="sf-"]')[1];
const declared = (body, name) => new RegExp(`(?:^|[;\\s])${name}:([^;]+);`).exec(body)?.[1].trim();
const sizeOf = (name) => {
  const v = declared(v4, name) ?? declared(root, name);
  assert.ok(v, `${name} is declared in tokens.css`);
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (ref) return sizeOf(ref[1]);
  const m = /^(\d*\.?\d+)(rem|px)$/.exec(v);
  assert.ok(m, `${name} is a size in rem or px`);
  return Number(m[1]) * (m[2] === 'rem' ? 16 : 1);
};
// Figma's font size -> line height, both in px.
const FIGMA_LH = Object.fromEntries(Object.values(FIGMA).map(([size, lh]) => [size, lh]));
const styles = [...consoleCss.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const rules = [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);

test('each console text rule takes the line height Figma pairs with its font size', () => {
  let paired = 0;
  for (const [sel, body] of rules) {
    const fs = /font-size:var\((--[a-z0-9-]+)\)/.exec(body);
    if (!fs || !/line-height:var\(--lh-(xs|sm|md|lg|xl|2xl|3xl|4xl)\)/.test(body)) continue;
    const want = FIGMA_LH[sizeOf(fs[1])];
    if (want === undefined) continue;
    const lh = /line-height:var\((--lh-[a-z0-9]+)\)/.exec(body)[1];
    assert.equal(remOf(lh), want, `${sel}: ${fs[1]} is ${sizeOf(fs[1]) / 16}rem (${sizeOf(fs[1])}px), so Figma's line height is ${want / 16}rem (${want}px)`);
    paired++;
  }
  assert.ok(paired >= 128, `at least 128 rules are paired, found ${paired}`);
});

test('a console rule with a Figma font size and no line height of its own gets one', () => {
  for (const [sel, body] of rules) {
    const fs = /font-size:var\((--[a-z0-9-]+)\)/.exec(body);
    if (!fs || /line-height/.test(body)) continue;
    assert.equal(FIGMA_LH[sizeOf(fs[1])], undefined, `${sel}: ${fs[1]} is ${sizeOf(fs[1]) / 16}rem (${sizeOf(fs[1])}px) and needs its Figma line height`);
  }
});
