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
// Generate offline world data from Natural Earth v5.1.2 GeoJSON inputs.
// Usage: node app/tools/operations-console/build-world.mjs <countries.geojson> <regions.geojson>
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { projectWorld, WORLD_W, WORLD_H } from '../../public/shared/data/world-projection.js';
const DETAIL = new Set(['US', 'CA', 'MX', 'BR', 'GB', 'DE', 'FR', 'AU', 'IN', 'JP']);
const aliases = (...values) => [...new Set(values.filter((v) => v && v !== '-99').flatMap((v) => String(v).split('|')).map((s) => s.trim()).filter(Boolean))];
const finite = (lat, lon) => lat != null && lon != null && Number.isFinite(+lat) && Number.isFinite(+lon);
// Prefer canonical metadata while retaining the alternate names of dependencies.
function retain(map, row, rank, bounds) {
  const previous = map.get(row[0]);
  const key = JSON.stringify([row, bounds]);
  if (!previous) { map.set(row[0], { row, rank, bounds, key }); return; }
  const preferred = rank > previous.rank || (rank === previous.rank && key.localeCompare(previous.key, 'en') < 0);
  const chosen = preferred ? { row, rank, bounds, key } : previous;
  const merged = aliases(...row.at(-1), ...previous.row.at(-1)).sort((a, b) => a.localeCompare(b, 'en'));
  map.set(row[0], { ...chosen, row: [...chosen.row.slice(0, -1), merged] });
}
function countryBounds(geometry, longitude) {
  const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
  const outlines = polygons.map(([outline]) => outline).filter(Boolean);
  // With a fixed world seam, polygons across the date line from the country label appear on the opposite edge.
  const nearby = outlines.filter((ring) => ring.some(([lon]) => Math.abs(lon - longitude) <= 180));
  const points = (nearby.length ? nearby : outlines).flatMap((ring) => ring.map(([lon, lat]) => projectWorld(lon, lat)))
    .filter((point) => point.every(Number.isFinite));
  if (!points.length) return null;
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]]
    .map((point) => point.map((coordinate) => +coordinate.toFixed(1)));
}
function countryRow(p, geometry, rows) {
  const cc = /^[A-Z]{2}$/.test(p.ISO_A2_EH) ? p.ISO_A2_EH : p.ISO_A2;
  if (!/^[A-Z]{2}$/.test(cc) || !finite(p.LABEL_Y, p.LABEL_X)) return;
  const rank = (p.ISO_A2 === cc ? 2 : 0) + (p.TYPE === 'Country' || p.TYPE === 'Sovereign country' ? 1 : 0);
  retain(rows, [cc, p.ISO_A3 === '-99' ? p.ADM0_A3 : p.ISO_A3, p.NAME_EN || p.ADMIN, +p.LABEL_Y, +p.LABEL_X,
    aliases(p.NAME_EN, p.NAME, p.NAME_LONG, p.NAME_ALT, p.ADMIN, p.FORMAL_EN, p.ISO_A3, p.ADM0_A3, cc === 'US' && 'USA|United States', cc === 'GB' && 'UK|Great Britain')], rank, countryBounds(geometry, +p.LABEL_X));
}
function regionRow(p, rows) {
  if (!DETAIL.has(p.iso_a2) || !p.iso_3166_2?.startsWith(p.iso_a2 + '-') || !finite(p.latitude, p.longitude)) return;
  // Natural Earth's English DC label is "Washington", which is the state's name.
  const name = p.iso_3166_2 === 'US-DC' ? 'District of Columbia' : p.name_en || p.name;
  retain(rows, [p.iso_3166_2, name, +p.latitude, +p.longitude, aliases(name, p.name, p.name_alt, p.postal)],
    ['State', 'Province'].includes(p.type_en) ? 1 : 0);
}
function ringPath(ring) {
  const points = []; let last = null;
  for (const ll of ring) {
    const xy = projectWorld(...ll);
    if (xy.every(Number.isFinite) && (!last || Math.hypot(xy[0] - last[0], xy[1] - last[1]) >= 1.2)) { points.push(xy); last = xy; }
  }
  if (points.length < 3) return '';
  return 'M' + points.map((p) => p.map((n) => +n.toFixed(1)).join(',')).join('L') + 'Z';
}
function polygonPaths(g) {
  if (g.type === 'Polygon') return g.coordinates.map(ringPath).filter(Boolean);
  if (g.type === 'MultiPolygon') return g.coordinates.flatMap((rings) => rings.map(ringPath)).filter(Boolean);
  return [];
}
export function buildWorld(countries, regions) {
  const countryRows = new Map(), regionRows = new Map(), paths = [];
  for (const { properties, geometry } of countries.features) {
    countryRow(properties, geometry, countryRows);
    paths.push(...polygonPaths(geometry));
  }
  for (const { properties } of regions.features) regionRow(properties, regionRows);
  const cs = [...countryRows.values()].map((p) => p.row), rs = [...regionRows.values()].map((p) => p.row);
  cs.sort((a, b) => a[0].localeCompare(b[0], 'en')); rs.sort((a, b) => a[0].localeCompare(b[0], 'en'));
  for (const cc of DETAIL) if (!rs.some((r) => r[0].startsWith(cc + '-'))) throw new Error('Missing regions for ' + cc);
  const bounds = Object.fromEntries(cs.filter(([cc]) => countryRows.get(cc).bounds).map(([cc]) => [cc, countryRows.get(cc).bounds]));
  return { geo: { w: WORLD_W, h: WORLD_H, land: paths.join(''), countryBounds: bounds }, places: { countries: cs, regions: rs } };
}
export async function main(args = process.argv.slice(2), output = new URL('../../public/operations-console/world.js', import.meta.url)) {
  if (args.length !== 2) throw new Error('Expected countries and regions GeoJSON paths');
  const buffers = await Promise.all(args.map((f) => readFile(f)));
  const { geo, places } = buildWorld(...buffers.map((b) => JSON.parse(b)));
  const hashes = buffers.map((b) => createHash('sha256').update(b).digest('hex'));
  const js = '// Generated by app/tools/operations-console/build-world.mjs; Natural Earth v5.1.2 (public domain). See NOTICE.\n'
    + '// Input SHA-256 (countries, regions): ' + hashes.join(', ') + '\n'
    + 'window.WORLD_GEO = ' + JSON.stringify(geo) + ';\nwindow.WORLD_PLACES = ' + JSON.stringify(places) + ';\n';
  if (Buffer.byteLength(js) > 450 * 1024 || js.includes('<!--')) throw new Error('World data exceeds size/content budget');
  await writeFile(output, js); console.log('Built world data (' + Buffer.byteLength(js) + ' bytes)');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
