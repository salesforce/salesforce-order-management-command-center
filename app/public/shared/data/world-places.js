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
import { usMapPlace } from './map-address.js';
const norm = (value) => String(value ?? '').trim().toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
const clean = (value) => norm(value) === '(blank)' ? '' : String(value ?? '').trim();
const index = () => ({ codes: new Map(), names: new Map(), aliases: new Map() });
// Dataset aliases cannot invalidate an ISO code or canonical name. Ambiguity
// within the same priority is retained rather than guessing across places.
const lookup = (idx, value) => {
  const key = norm(value);
  for (const map of [idx.codes, idx.names, idx.aliases]) if (map.has(key)) return map.get(key);
  return null;
};
const add = (map, alias, place) => {
  const key = norm(alias); if (!key) return;
  if (!map.has(key)) map.set(key, place);
  else if (map.get(key)?.key !== place.key) map.set(key, null); // an ambiguous alias is never guessed
};
function addCountries(rows, places, countries, regions) {
  for (const [cc, iso3, name, lat, lon, aliases] of rows) {
    const p = { key: cc, cc, label: name, country: name, short: cc, lat, lon };
    places[cc] = p; regions.set(cc, index());
    for (const a of [cc, iso3]) add(countries.codes, a, p);
    add(countries.names, name, p);
    for (const a of aliases) add(countries.aliases, a, p);
  }
}
function addRegions(rows, places, regions) {
  for (const [key, name, lat, lon, aliases] of rows) {
    const cc = key.slice(0, 2), country = places[cc]; if (!country) continue;
    const p = { key, cc, label: name, country: country.label, short: key.slice(3), lat, lon };
    places[key] = p;
    const idx = regions.get(cc);
    for (const a of [key, key.slice(3)]) add(idx.codes, a, p);
    add(idx.names, name, p);
    for (const a of aliases) add(idx.aliases, a, p);
  }
}
export function createPlaces(data = {}) {
  const places = Object.create(null), countries = index(), regions = new Map();
  addCountries(data.countries || [], places, countries, regions);
  addRegions(data.regions || [], places, regions);
  function placeOf(stateText, countryText) {
    const state = clean(stateText), country = clean(countryText);
    if (!country) {
      const us = usMapPlace(state, null);
      return us.state && places['US-' + us.state] || { unplaced: us.bucket, rawCountry: null };
    }
    const c = lookup(countries, country);
    if (!c) return { unplaced: 'country', rawCountry: country };
    if (!state) return c;
    // The map, live drilldown and demo drilldown share the same US classifier.
    if (c.cc === 'US') {
      const us = usMapPlace(state, 'US');
      return us.state && places['US-' + us.state] || { unplaced: 'unknown', rawCountry: country };
    }
    return lookup(regions.get(c.cc), state) || c;
  }
  return { places, placeOf };
}
