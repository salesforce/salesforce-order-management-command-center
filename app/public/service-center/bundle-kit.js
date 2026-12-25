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
// The order page's bundles: an order's lines as the panels show them, where a bundle (or a set, or an add-on) is one unit
// with its parts under it and is picked whole. A panel keeps its inputs by line Id, a bundle's under its main line's Id;
// picksOf() turns them into the lines a request sends, which the write gate checks again (bundleCheck in om-bundles.js).
import { h, num } from './ui.js';
import { t } from './i18n.js';
import { expandBundle, spreadOver, bundleIndex, groupFoLines } from '../shared/data/om-bundles.js';

const whole = (v) => { const n = Math.trunc(Number(v)); return v === '' || v == null || !Number.isFinite(n) ? 0 : n; };
const byIdOf = (d) => new Map((d.lines || []).map((l) => [l.id, l]));

// The units among lines (the order's, or a subset in its order): each free line, and each bundle once, where its main line is.
export function unitsOf(d, lines = d.lines) {
  const bundles = new Map((d.bundles || []).map((b) => [b.id, b])), byId = byIdOf(d), out = [];
  for (const l of lines) {
    if (!l.bundleId) { out.push({ kind: 'line', line: l }); continue; }
    const b = bundles.get(l.bundleId);
    if (b && l.id === b.id) out.push({ kind: 'bundle', bundle: b, main: l, parts: b.parts.map((p) => byId.get(p.id)).filter(Boolean) });
  }
  return out;
}
export const unitMax = (d, u, field) => (u.kind === 'bundle' ? u.bundle[field] ?? 0 : u.line[field] ?? 0);
const unitName = (u) => (u.kind === 'bundle' ? u.bundle.name : u.line.name);
const unitId = (u) => (u.kind === 'bundle' ? u.main.id : u.line.id);

// What a panel's quantities send: each line asked for, and each bundle as all its lines (expandBundle).
export function picksOf(d, qty, field) {
  const byId = byIdOf(d), out = [];
  for (const u of unitsOf(d)) {
    const k = whole(qty[unitId(u)]);
    if (k <= 0) continue;
    if (u.kind === 'line') out.push({ id: u.line.id, quantity: k });
    else out.push(...expandBundle(u.bundle, byId, k, field));
  }
  return out;
}

// The first unit asked for more than it allows, in the panels' words (`sentence`: a key with {max} and {name}, one per action,
// since "can be cancelled" agrees with its noun differently in each language); a bundle that can't go says why.
export function overUnits(d, qty, field, sentence) {
  for (const u of unitsOf(d)) {
    const k = whole(qty[unitId(u)]), max = unitMax(d, u, field);
    if (k <= max) continue;
    if (u.kind === 'bundle' && u.bundle.why?.[field]) return u.bundle.why[field];
    return t(sentence, { max: num(max), name: unitName(u) });
  }
  return null;
}

// What goes with k of a bundle, for the line under its row: "Cancels with it: 1 Trailhead 2 tent, …". A part that comes
// once whatever the number of bundles stays until the last of the bundle goes.
export function goesWith(d, b, k, field, lead) {
  const byId = byIdOf(d), lines = expandBundle(b, byId, k, field).filter((x) => x.id !== b.id);
  const named = lines.map((x) => `${num(x.quantity)} ${byId.get(x.id)?.name || t('bundleKit.item')}`).join(', ');
  const staying = b.parts.filter((p) => p.per === null && (byId.get(p.id)?.[field] ?? 0) > 0 && !lines.some((x) => x.id === p.id)).map((p) => p.name);
  return t('bundleKit.goesWith', { lead, named: named || t('bundleKit.nothingElse') })
    + (staying.length ? ' ' + t('bundleKit.stays', { n: staying.length, parts: staying.join(t('bundleKit.andThe')), name: b.name }) : '');
}

// A discount (or a credit's amounts) by unit: a line takes its own; a bundle's goes on its priced lines (spreadOver).
export function spreadPicks(d, values, kind) {
  const byId = byIdOf(d), out = [];
  for (const u of unitsOf(d)) {
    const v = Number(values[unitId(u)]);
    if (!(v > 0)) continue;
    if (u.kind === 'line') out.push({ id: u.line.id, value: v });
    else out.push(...spreadOver(u.bundle, byId, v, kind));
  }
  return out;
}

// The tag on a bundle's row, and the line under it in a panel's table (what goes with it, or why it can't go).
export const bundleTag = (b) => h('span', { class: 'kind btag' }, b?.role === 'Set' ? t('bundleKit.set') : t('bundleKit.bundle'));
// What one of a bundle comes with, as New order and Edit say it under the bundle's line.
export const comesWith = (parts) => (parts?.length ? t('bundleKit.comesWith', { parts: parts.map((x) => `${num(x.quantity)} ${x.name}`).join(', ') }) : null);
export const bundleNote = (text, cols, warn = false) => h('tr', { class: ['bnote', warn && 'warn'] }, h('td', { colSpan: cols }, h('div', { class: 'muted small' }, text)));

// ---------- a fulfillment order's or a return order's lines ----------
// Their lines ({ id, orderItemSummaryId }) as units: each free line, and each bundle once, with its lines there and how many
// whole bundles they hold (`unit`, groupFoLines in om-bundles.js, by `qty(line)`). A unit that's split over fulfillment
// orders is shown and never picked.
export function recUnits(lines, bundles, qty) {
  if (!bundles?.length) return lines.map((line) => ({ kind: 'line', line }));
  const index = bundleIndex(bundles), groups = groupFoLines(lines.map((x) => ({ id: x.id, orderItemSummaryId: x.orderItemSummaryId, qty: qty(x) })), bundles).units;
  const byId = new Map(lines.map((x) => [x.id, x])), seen = new Set(), out = [];
  for (const line of lines) {
    const bid = index.get(line.orderItemSummaryId);
    if (!bid) { out.push({ kind: 'line', line }); continue; }
    if (seen.has(bid)) continue;
    seen.add(bid);
    const unit = groups.find((g) => g.bundleId === bid), ls = unit.lines.map((id) => byId.get(id)), bundle = bundles.find((b) => b.id === bid);
    out.push({ kind: 'bundle', bundle, unit, main: ls.find((x) => x.orderItemSummaryId === bid) || ls[0], lines: ls });
  }
  return out;
}
// k whole bundles of a unit, as its lines: the main line k, each Proportional part k × per, a Constant part with the last.
export function recPicks(u, k, qty) {
  return u.lines.map((x) => { const p = u.bundle.parts.find((y) => y.id === x.orderItemSummaryId);
    return { line: x, quantity: x.orderItemSummaryId === u.bundle.id ? k : p?.per != null ? k * p.per : k === u.unit.units ? qty(x) : 0 }; }).filter((x) => x.quantity > 0);
}
// What comes with k of a unit, in words, for the line under its row.
export const recWith = (u, k, qty, lead) => t('bundleKit.goesWith', { lead, named: recPicks(u, k, qty).filter((x) => x.line.orderItemSummaryId !== u.bundle.id).map((x) => `${num(x.quantity)} ${x.line.name}`).join(', ') || t('bundleKit.nothingElse') });
