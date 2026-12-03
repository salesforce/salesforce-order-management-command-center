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
import { createPlaces } from '../shared/data/world-places.js';
import { projectWorld, fitWorld, WORLD_W, WORLD_H } from '../shared/data/world-projection.js';
export { projectWorld, fitWorld, WORLD_W, WORLD_H };
const resolved = createPlaces(globalThis.WORLD_PLACES);
export const PLACES = resolved.places;
export const placeOf = resolved.placeOf;
export function countryMapPreset(orgCountry) {
  for (const candidate of [orgCountry?.code, orgCountry?.name]) {
    const place = placeOf(null, candidate);
    const bounds = globalThis.WORLD_GEO?.countryBounds?.[place.key];
    if (bounds) return { label: place.label, view: fitWorld(bounds, .08) };
  }
  return null;
}
export function placeLabel(key) {
  const place = PLACES[key];
  if (!place) return key;
  const suffix = place.key.length > 2 ? ', ' + place.cc : '';
  return place.label + suffix;
}
