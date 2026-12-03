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
import { usMapPlace } from '../../../public/shared/data/map-address.js';
import { demoOutside } from '../../../public/operations-console/console-demo.js';
import { createPlaces } from '../../../public/shared/data/world-places.js';
import { projectWorld, fitWorld, WORLD_W, WORLD_H } from '../../../public/shared/data/world-projection.js';
import { buildWorld } from '../../../tools/operations-console/build-world.mjs';
// Exercise the same classic-data -> ES-module load sequence used by the page.
const oldWindow = globalThis.window;
globalThis.window = globalThis;
await import('../../../public/operations-console/world.js');
const { PLACES, placeOf, placeLabel, countryMapPreset } = await import('../../../public/operations-console/console-places.js');
globalThis.window = oldWindow;

test('the committed world data resolves international countries, aliases and regions', () => {
  for (const country of ['CA', 'CAN', 'Canada']) assert.equal(placeOf('Ontario', country).key, 'CA-ON');
  for (const country of ['MX', 'MEX', 'Mexico']) assert.equal(placeOf('Quintana Roo', country).key, 'MX-ROO');
  assert.equal(placeOf('BY', 'DE').key, 'DE-BY');
  assert.equal(placeOf('Bayern', 'Germany').key, 'DE-BY');
  assert.equal(placeOf('TX', null).key, 'US-TX');
  assert.equal(placeOf('ROO', 'US').unplaced, 'unknown');
  assert.equal(placeOf(null, null).unplaced, 'blank');
  assert.equal(placeOf('CA', 'Narnia').unplaced, 'country');
  for (const country of ['NL', 'ES', 'IT', 'FR', 'JP']) assert.equal(placeOf(null, country).key, country);
  assert.equal(placeOf('not a region', 'Canada').key, 'CA');
  assert.equal(placeOf('CA', 'US').key, 'US-CA');
  assert.equal(placeOf(null, 'CA').key, 'CA');
  assert.match(placeLabel('CA-ON'), /Ontario, CA/);
});

test('all ten detailed countries have valid, country-qualified places', () => {
  for (const cc of ['US', 'CA', 'MX', 'BR', 'GB', 'DE', 'FR', 'AU', 'IN', 'JP']) {
    const regions = Object.values(PLACES).filter((p) => p.key.startsWith(cc + '-'));
    assert.ok(regions.length > 0, cc);
    for (const p of regions) assert.ok(projectWorld(p.lon, p.lat).every(Number.isFinite), p.key);
  }
  assert.equal(PLACES['CA-ON'].cc, 'CA');
  assert.ok(Object.keys(PLACES).length > 500);
});

test('org-country presets prefer a recognized code and use the bundled country footprint', () => {
  const canada = countryMapPreset({ code: 'CA', name: 'United States' });
  assert.equal(canada.label, 'Canada');
  assert.deepEqual(countryMapPreset({ code: null, name: ' CAN ' }), canada);
  assert.deepEqual(countryMapPreset({ code: 'ZZ', name: 'Canada' }), canada);
  assert.equal(countryMapPreset({ name: 'Narnia' }), null);
  assert.equal(countryMapPreset(null), null);

  const { x, y, w } = canada.view, h = w * WORLD_H / WORLD_W;
  const bounds = globalThis.WORLD_GEO.countryBounds.CA;
  assert.ok(w < WORLD_W);
  for (const [px, py] of bounds) assert.ok(px >= x && px <= x + w && py >= y && py <= y + h);
  assert.notDeepEqual(countryMapPreset({ name: 'Germany' }).view, canada.view);
  assert.ok(countryMapPreset({ code: 'FJ' }).view.w < WORLD_W / 2, 'Fiji views the main islands at the fixed map seam');
});

test('ambiguous subdivision aliases cannot silently pick the last matching region', () => {
  const { placeOf } = createPlaces({ countries: [['CA', 'CAN', 'Canada', 50, -100, []]],
    regions: [['CA-ON', 'Ontario', 50, -85, ['Same']], ['CA-QC', 'Quebec', 50, -70, ['Same']]] });
  assert.equal(placeOf('Same', 'CA').key, 'CA');
  assert.equal(placeOf('__proto__', 'constructor').unplaced, 'country');
});

test('world projection, fit and date-line extremes remain finite and bounded', () => {
  for (const [lon, lat] of [[-79.38,43.65],[-100.32,25.69],[2.35,48.86],[139.69,35.68],[-180,-90],[180,90]]) {
    const [x, y] = projectWorld(lon, lat);
    assert.ok(x >= 0 && x <= WORLD_W && y >= 0 && y <= WORLD_H);
  }
  assert.deepEqual(fitWorld([]), { x: 0, y: 0, w: WORLD_W });
  assert.ok(fitWorld([projectWorld(2,48)]).w >= 180);
  assert.ok(fitWorld([projectWorld(-179,0), projectWorld(179,0)]).w > 1400);
  assert.ok(projectWorld(NaN,20).every(Number.isNaN));
  assert.ok(projectWorld(200,0).every(Number.isNaN));
});

test('world generation is deterministic, bounded and keeps provenance', () => {
  const text = fs.readFileSync(new URL('../../../public/operations-console/world.js', import.meta.url), 'utf8');
  assert.ok(Buffer.byteLength(text) < 450 * 1024);
  assert.doesNotMatch(text, /<!--/);
  assert.match(text, /Input SHA-256.*[a-f0-9]{64}/);
  const cc = ['US', 'CA', 'MX', 'BR', 'GB', 'DE', 'FR', 'AU', 'IN', 'JP'];
  const countries = { features: cc.map((c) => ({ properties: { ISO_A2_EH: c, ISO_A3: c, ADMIN: c, LABEL_X: 0, LABEL_Y: 0 }, geometry: { type: 'Polygon', coordinates: [[[0,0],[10,0],[0,10],[0,0]]] } })) };
  const regions = { features: cc.map((c) => ({ properties: { iso_a2: c, iso_3166_2: c + '-1', name: 'Region', latitude: 1, longitude: 1 } })) };
  assert.deepEqual(buildWorld(countries, regions), buildWorld(countries, regions));
  assert.match(buildWorld(countries, regions).geo.land, /^M/);
  assert.equal(buildWorld(countries, regions).geo.countryBounds.CA.length, 2);
  assert.throws(() => buildWorld(countries, { features: [] }), /Missing regions/);
});


test('generated identifiers are unique and Australia retains its mainland metadata', () => {
  const data = globalThis.WORLD_PLACES;
  for (const rows of [data.countries, data.regions]) assert.equal(new Set(rows.map((r) => r[0])).size, rows.length);
  assert.equal(PLACES.AU.label, 'Australia');
  assert.equal(PLACES['AU-NSW'].label, 'New South Wales');
  assert.ok(PLACES.AU.lat < -20 && PLACES.AU.lon > 130 && PLACES.AU.lon < 140);
  assert.ok(PLACES['AU-NSW'].lon > 140 && PLACES['AU-NSW'].lon < 150);
  assert.strictEqual(placeOf(null, 'Australia'), PLACES.AU);
  assert.strictEqual(placeOf('NSW', 'AU'), PLACES['AU-NSW']);
});

test('canonical codes and names take priority over conflicting source aliases', () => {
  for (const p of Object.values(PLACES).filter((p) => p.key.includes('-'))) {
    assert.equal(placeOf(p.key, p.cc).key, p.key);
    assert.equal(placeOf(p.short, p.cc).key, p.key);
  }
  assert.equal(placeOf('Washington', 'US').key, 'US-WA');
  assert.equal(placeOf('District of Columbia', 'US').key, 'US-DC');
  assert.equal(placeOf('BE', 'DE').key, 'DE-BE');
  assert.equal(placeOf('Berlin', 'DE').key, 'DE-BE');
});

test('duplicate source identifiers select canonical geography and merge aliases independently of order', () => {
  const cc = ['US', 'CA', 'MX', 'BR', 'GB', 'DE', 'FR', 'AU', 'IN', 'JP'];
  const country = (c) => ({ properties: { ISO_A2_EH: c, ISO_A2: c, ISO_A3: c, TYPE: 'Country', NAME_EN: c, LABEL_X: 10, LABEL_Y: 20 }, geometry: { type: 'Polygon', coordinates: [] } });
  const subdivision = (c) => ({ properties: { iso_a2: c, iso_3166_2: c + '-1', name: 'Mainland', type_en: 'State', latitude: 20, longitude: 10 } });
  const countries = cc.map(country), regions = cc.map(subdivision);
  countries.push({ ...country('AU'), properties: { ...country('AU').properties, ISO_A2: '-99', TYPE: 'Dependency', NAME_EN: 'Island', NAME: 'Island alias', LABEL_X: 99 } });
  regions.push({ properties: { ...subdivision('AU').properties, name: 'Offshore', type_en: 'Territory', longitude: 99 } });
  const forward = buildWorld({ features: countries }, { features: regions });
  const reverse = buildWorld({ features: [...countries].reverse() }, { features: [...regions].reverse() });
  assert.deepEqual(forward, reverse);
  assert.equal(forward.places.countries.find((r) => r[0] === 'AU')[4], 10);
  assert.equal(forward.places.regions.find((r) => r[0] === 'AU-1')[3], 10);
  const { placeOf } = createPlaces(forward.places);
  assert.equal(placeOf(null, 'Island alias').key, 'AU');
  assert.equal(placeOf('Offshore', 'AU').key, 'AU-1');
});


test('all bundled US aliases use the same map live-drawer and demo-drawer classification', () => {
  const aliases = globalThis.WORLD_PLACES.regions.filter((r) => r[0].startsWith('US-'));
  const countries = globalThis.WORLD_PLACES.countries.find((r) => r[0] === 'US');
  for (const [key, name, , , extra] of aliases) {
    for (const alias of [key, name, key.slice(3), ...extra]) {
      for (const country of [null, countries[0], countries[1], countries[2], ...countries[5]]) {
        assert.equal(placeOf(alias, country).key, key, `${alias}/${country}`);
        assert.equal(usMapPlace(alias, country).state, key.slice(3), `${alias}/${country}`);
      }
    }
  }
  const data = { range: '7d', demand: { data: [
    { key: 'Wash.', country: 'US', n: 1 }, { key: 'D.C.', country: 'US', n: 1 }, { key: 'ROO', country: 'US', n: 1 }
  ] }, orderPool: [{ Id: 'ORDER', OrderNumber: '10001' }] };
  assert.deepEqual(demoOutside('unknown', data).rows.map((r) => r.state), ['ROO']);
  assert.equal(placeOf('Wash.', 'MX').key, 'MX');
  assert.equal(placeOf('D.C.', 'Narnia').unplaced, 'country');
});
