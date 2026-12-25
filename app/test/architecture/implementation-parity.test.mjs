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
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const baseline = JSON.parse(fs.readFileSync(new URL('./implementation-baseline.json', import.meta.url)));
const sonarPatches = JSON.parse(fs.readFileSync(new URL('./sonar-compatibility-patches.json', import.meta.url)));
// The refactor snapshot remains immutable. Subsequent intentional feature changes are
// recorded separately with their work item and behavioral coverage, and remain hash-checked.
const features = JSON.parse(fs.readFileSync(new URL('./feature-implementations.json', import.meta.url)));
const localization = JSON.parse(fs.readFileSync(new URL('./localization-implementations.json', import.meta.url)));
const featurePatches = JSON.parse(fs.readFileSync(new URL('./feature-compatibility-patches.json', import.meta.url)));
const normalize = (s) => s.replace(/((?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)['"])(\.{1,2}\/[^'"]+\.js)(['"])/g, '$1<MODULE>$3');
// Keep the original hashes: undo only the exact, reviewed Sonar patches before comparing to main.
function baselineSource(source, patches = []) {
  for (const { before, after } of patches) {
    assert.ok(after && before !== after);
    assert.equal(source.split(after).length, 2, 'a compatibility patch matches exactly once');
    source = source.replace(after, () => before);
  }
  return source;
}
test('every unmixed UI, action, rule, read, style and asset keeps its baseline implementation', () => {
  assert.ok(Object.keys(baseline.files).length > 100);
  for (const [old, { source, sha256 }] of Object.entries(baseline.files)) {
    const data = fs.readFileSync(new URL('../../public/' + source, import.meta.url));
    if (localization[old]) {
      const change = localization[old];
      assert.equal(change.authorization, 'User-approved Command Console localization plan (2026-12-01)');
      assert.ok(change.reason && change.tests.length);
      for (const test of change.tests) assert.ok(fs.existsSync(new URL('../' + test, import.meta.url)), test);
      assert.equal(createHash('sha256').update(normalize(data.toString())).digest('hex'), change.sha256, `${old}: localization changed without updating its explicit implementation record`);
      continue;
    }
    if (features[old]) {
      const feature = features[old];
      assert.match(feature.workItem, /^W-\d+$/);
      assert.ok(feature.reason && feature.tests.length);
      for (const test of feature.tests) assert.ok(fs.existsSync(new URL('../' + test, import.meta.url)), test);
      assert.equal(createHash('sha256').update(normalize(data.toString())).digest('hex'), feature.sha256, `${old}: feature implementation changed without updating its reviewed record`);
      continue;
    }
    const hash = createHash('sha256').update(/\.(?:js|html)$/.test(old) ? normalize(baselineSource(baselineSource(data.toString(), featurePatches[old]?.patches), sonarPatches[old]?.patches)) : data).digest('hex');
    assert.equal(hash, sha256, `${old}: implementation changed beyond its module location`);
  }
  for (const [old, feature] of Object.entries(features)) {
    assert.ok(baseline.files[old], `${old}: feature entry must name an original implementation`);
    assert.match(feature.workItem, /^W-\d+$/);
    for (const item of feature.previousWorkItems || []) assert.match(item, /^W-\d+$/);
  }
});
test('Sonar compatibility patches are explicit and cannot hide unrelated source changes', () => {
  assert.equal(Object.keys(sonarPatches).length, 11);
  for (const [old, entry] of Object.entries(sonarPatches)) {
    assert.ok(baseline.files[old], old);
    assert.match(entry.rule, /^javascript:S(2189|6324|5852)$/);
    assert.ok(entry.reason && entry.patches.length);
  }
  const patches = [{ before: 'old cursor', after: 'new cursor' }];
  assert.equal(baselineSource('new cursor; return 2', patches), 'old cursor; return 2');
  assert.throws(() => baselineSource('unrelated change', patches));
  assert.throws(() => baselineSource('new cursor new cursor', patches));
});
test('implementation parity normalization cannot conceal changed action, query, markup or token values', () => {
  assert.equal(normalize("import { x } from './old.js';"), normalize("import { x } from '../new/x.js';"));
  for (const [a, b] of [['return 1', 'return 2'], ['SELECT Id FROM Account', 'SELECT Name FROM Account'], ['<p>A</p>', '<p>B</p>'], ['--space:1px', '--space:2px']]) assert.notEqual(normalize(a), normalize(b));
});

test('authorized feature deltas retain the immutable refactor baseline and name their regression coverage', () => {
  for (const [file, entry] of Object.entries(featurePatches)) {
    assert.ok(baseline.files[file], file);
    assert.equal(entry.workItem, 'W-24893092');
    assert.ok(entry.reason && entry.patches.length > 0);
    assert.ok(entry.regressionTests.length > 0);
    for (const path of entry.regressionTests) assert.ok(fs.existsSync(new URL('../../../' + path, import.meta.url)), path);
  }
});

test('localization changes keep the original refactor and feature records intact with explicit coverage', () => {
  assert.ok(Object.keys(localization).length > 0);
  for (const [old, change] of Object.entries(localization)) {
    assert.ok(baseline.files[old], old);
    assert.deepEqual(Object.keys(change).sort(), ['authorization', 'reason', 'sha256', 'tests']);
    assert.ok(change.tests.includes('operations-console/ui/localization.test.mjs'));
  }
});
