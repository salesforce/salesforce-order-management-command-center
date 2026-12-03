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
// Equal Earth (Šavrič, Patterson and Jenny), in a fixed world canvas.
export const WORLD_W = 1600;
export const WORLD_H = 800;
export function projectWorld(lon, lat) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return [NaN, NaN];
  const theta = Math.asin(Math.sqrt(3) / 2 * Math.sin(lat * Math.PI / 180));
  const t2 = theta ** 2, t6 = theta ** 6;
  const divisor = Math.sqrt(3) / 2 * (1.340264 - 3 * .081106 * t2 + t6 * (7 * .000893 + 9 * .003796 * t2));
  const x = lon * Math.PI / 180 * Math.cos(theta) / divisor;
  const y = theta * (1.340264 - .081106 * t2 + t6 * (.000893 + .003796 * t2));
  return [WORLD_W / 2 + 286 * x, WORLD_H / 2 - 286 * y];
}

export function fitWorld(points, padding = .15) {
  const valid = points.filter((p) => p.every(Number.isFinite));
  if (!valid.length) return { x: 0, y: 0, w: WORLD_W };
  const xs = valid.map(([x]) => x), ys = valid.map(([, y]) => y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const w = Math.min(WORLD_W, Math.max(180, (right - left) * (1 + padding * 2), (bottom - top) * WORLD_W / WORLD_H * (1 + padding * 2)));
  return { x: Math.max(0, Math.min(WORLD_W - w, (left + right - w) / 2)),
    y: Math.max(0, Math.min(WORLD_H - w * WORLD_H / WORLD_W, (top + bottom - w * WORLD_H / WORLD_W) / 2)), w };
}
