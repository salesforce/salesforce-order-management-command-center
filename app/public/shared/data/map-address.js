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
// Shared by map placement and its drilldown: country text must never be discarded
// before deciding whether a state belongs on the current US map.
export const US_STATES = Object.freeze({
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming'
});
const text = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
const addressKey = (value) => text(value).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const addressText = (value) => addressKey(value) === '(blank)' ? '' : text(value);
// Natural Earth v5.1.2 US aliases used by the world map. A unit contract checks
// every bundled US alias against this shared map/drawer classifier.
const STATE_ALIASES = Object.freeze({
  AL: ["Ala."],
  AR: ["Ark."],
  AZ: ["Ariz."],
  CA: ["Calif."],
  CO: ["Colo."],
  CT: ["Conn."],
  DC: ["D.C."],
  DE: ["Del."],
  FL: ["Fla."],
  GA: ["Ga."],
  IL: ["Ill."],
  IN: ["Ind."],
  KS: ["Kans."],
  KY: ["Commonwealth of Kentucky"],
  MA: ["Commonwealth of Massachusetts", "Mass."],
  MI: ["Mich."],
  MN: ["Minn."],
  MS: ["Miss."],
  MT: ["Mont."],
  NC: ["N.C."],
  ND: ["N.D."],
  NE: ["Nebr."],
  NH: ["N.H."],
  NJ: ["N.J."],
  NM: ["N.M."],
  NV: ["Nev."],
  NY: ["N.Y."],
  OK: ["Okla."],
  OR: ["Ore."],
  PA: ["Commonwealth of Pennsylvania"],
  RI: ["State of Rhode Island and Providence Plantations", "R.I."],
  SC: ["S.C."],
  SD: ["S.D."],
  TN: ["Tenn."],
  TX: ["Tex."],
  WA: ["Wash."],
  WI: ["Wis."],
  WV: ["W.Va."],
  WY: ["Wyo."],
});
const BY_NAME = Object.fromEntries(Object.entries(US_STATES).flatMap(([code, name]) =>
  [name, ...(STATE_ALIASES[code] || [])].map((alias) => [addressKey(alias), code])));
const US_ALIASES = new Set(['us', 'usa', 'united states', 'united states of america']);

/** Resolve a US state code or name without looking up inherited object properties. */
export function usStateOf(value) {
  const name = addressKey(addressText(value)), code = name.toUpperCase().replace(/^US-/, '');
  if (Object.hasOwn(US_STATES, code)) return code;
  const lower = name;
  return Object.hasOwn(BY_NAME, lower) ? BY_NAME[lower] : null;
}

/** Classify an address for the US map and the blank/unknown delivery-group drawer.
 * A country-only address is a country destination, never a blank address. Unknown
 * country text is kept as data, not used as a bucket identifier or query fragment.
 */
export function usMapPlace(stateText, countryText) {
  const state = addressText(stateText), country = addressText(countryText);
  const isUS = US_ALIASES.has(addressKey(country));
  if (country && !isUS) return { state: null, bucket: 'country', country };
  const code = usStateOf(state);
  if (code) return { state: code, bucket: null, country: 'US' };
  if (state) return { state: null, bucket: 'unknown', country: isUS ? 'US' : null };
  return { state: null, bucket: isUS ? 'country' : 'blank', country: isUS ? 'US' : null };
}

/** Resolve an optional country leaf through described, single-target relationships. */
export async function countryPath(describe, object, statePath) {
  const parts = statePath.split('.');
  const leaf = parts.pop().replace(/State$/, 'Country');
  for (const relation of parts) {
    const d = await describe(object), targets = d?.to[relation];
    if (!targets || targets.length !== 1) return null;
    object = targets[0];
  }
  const schema = await describe(object);
  if (!schema?.fields.has(leaf)) return null;
  return [...parts, leaf].join('.');
}
