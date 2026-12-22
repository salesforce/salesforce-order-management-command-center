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
// Pure status-donut geometry and markup. Counts at or below zero do not make a slice; labels, counts and shares beside the
// ring ensure colour is never the only way a status is communicated.
import { msg } from './console-i18n.js';
import { esc, num, pct } from './console-kit.js';

export const OUTER = 45;
export const RING = { r: OUTER - 7, w: 14, gap: 2 };
const ringOf = (width, gap) => ({ r: OUTER - width / 2, w: width, gap });

export function ringNow(el = typeof document !== 'undefined' ? document.documentElement : null) {
  try {
    const style = getComputedStyle(el), width = parseFloat(style.getPropertyValue('--chart-ring')), gap = parseFloat(style.getPropertyValue('--chart-ring-gap'));
    const cap = style.getPropertyValue('--chart-ring-cap').trim();
    return { ...ringOf(width > 0 ? width : RING.w, gap >= 0 ? gap : RING.gap), cap: cap === 'round' || cap === 'butt' ? cap : null };
  } catch { return { ...RING, cap: null }; }
}
export const circumference = (ring = RING) => 2 * Math.PI * ring.r;

export function donutSlices(list, sorted = true, ring = RING) {
  const rows = (Array.isArray(list) ? list : []).map((row) => ({ ...row, n: Number(row.n) })).filter((row) => Number.isFinite(row.n) && row.n > 0);
  const total = rows.reduce((sum, row) => sum + row.n, 0), circ = circumference(ring);
  if (sorted) rows.sort((a, b) => b.n - a.n);
  let offset = 0;
  return rows.map((row) => {
    const share = row.n / total, own = share * circ;
    // Keep even a very small positive status visible: a fixed gap must never consume the whole slice.
    const gap = rows.length > 1 ? Math.min(ring.gap, own / 2) : 0;
    const slice = { ...row, share, len: own - gap, offset };
    offset += own;
    return slice;
  });
}
export function sliceDash(slice, solo, flat = false, ring = RING) {
  const round = !solo && !(ring.cap ? ring.cap === 'butt' : flat) && slice.len > ring.w * 1.5;
  return round ? { cap: 'round', len: slice.len - ring.w, at: slice.offset + ring.w / 2 } : { cap: 'butt', len: slice.len, at: slice.offset };
}
export const donutTotal = (list) => (Array.isArray(list) ? list : []).reduce((sum, row) => {
  const value = Number(row.n); return sum + (Number.isFinite(value) && value > 0 ? value : 0);
}, 0);

export function donutBody({ id, title, noun, list, color, ring: shape = ringNow() }) {
  const slices = donutSlices(list, true, shape), total = donutTotal(list);
  if (!slices.length) return '';
  const summary = slices.map((slice) => `${slice.key} ${num(slice.n)}, ${pct(slice.share)}`).join('; '), circ = circumference(shape);
  const arcs = slices.map((slice, index) => {
    const dash = sliceDash(slice, slices.length === 1, false, shape);
    return `<circle class="dn-seg" data-seg="${index}" cx="50" cy="50" r="${shape.r}" fill="none" stroke-width="${shape.w}" stroke-linecap="${dash.cap}" stroke-dasharray="${dash.len.toFixed(2)} ${(circ - dash.len).toFixed(2)}" stroke-dashoffset="${(-dash.at).toFixed(2)}" transform="rotate(-90 50 50)" style="stroke:${color(slice.key, index)}"><title>${esc(slice.key)}: ${num(slice.n)} (${pct(slice.share)})</title></circle>`;
  }).join('');
  const keys = slices.map((slice, index) => `<li id="dn-${esc(encodeURIComponent(id))}-key-${esc(encodeURIComponent(slice.key))}" class="dn-key" data-seg="${index}" tabindex="0"><s style="background:${color(slice.key, index)}"></s><span class="dn-k">${esc(slice.key)}</span><b>${num(slice.n)}</b><span class="dn-p">${pct(slice.share)}</span></li>`).join('');
  const aria = msg('charts.donut_summary', { v0: title, v1: num(total), v2: summary });
  return `<div class="dn-ring"><svg class="dn" viewBox="0 0 100 100" role="img" aria-label="${esc(aria)}"><circle class="dn-track" cx="50" cy="50" r="${shape.r}" fill="none" stroke-width="${shape.w}"/>${arcs}</svg><div class="dn-c" aria-hidden="true"><b>${num(total)}</b><span>${esc(noun)}</span></div></div><ul class="dn-keys" aria-label="${esc(title)}">${keys}</ul>`;
}

export function donutCard({ id, title, noun, list, color, ring }) {
  const body = donutBody({ id, title, noun, list, color, ...(ring && { ring }) });
  return `<section class="zone dnz" data-sec="${esc(id)}" aria-labelledby="dn-${esc(id)}-t"><h2 id="dn-${esc(id)}-t">${esc(title)}</h2>${body ? `<div class="dn-body">${body}</div>` : `<p class="dn-none">${msg('charts.no_records_in_this_range')}</p>`}</section>`;
}

// Pointer and keyboard focus use the same highlight contract for a donut arc and its text key.
export function wireDonutLegend(root) {
  if (!root || root.dataset.donutLegend === 'true') return;
  root.dataset.donutLegend = 'true';
  const state = new WeakMap();
  const paint = (body) => {
    const active = state.get(body), index = active?.focus ?? active?.pointer;
    body.querySelectorAll('[data-seg]').forEach((node) => node.classList.toggle('hot', index != null && node.dataset.seg === index));
  };
  const set = (target, kind, on) => {
    const item = target.closest?.('[data-seg]'), body = item?.closest('.dn-body');
    if (!body) return;
    const active = state.get(body) || { focus: null, pointer: null };
    active[kind] = on ? item.dataset.seg : null;
    state.set(body, active); paint(body);
  };
  root.addEventListener('pointerover', (event) => set(event.target, 'pointer', true));
  root.addEventListener('pointerout', (event) => set(event.target, 'pointer', false));
  root.addEventListener('focusin', (event) => set(event.target, 'focus', true));
  root.addEventListener('focusout', (event) => set(event.target, 'focus', false));
}
