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
import { msg, htmlMsg, locale, language, displayText } from './console-i18n.js';

// The dashboard's chart pieces, as HTML strings for its panels: horizontal bars, stat rows, the empty and "not in this org"
// notes, durations and changes against the prior period, and a column chart over a period filled with empty buckets.
import { esc, num, pct } from './console-kit.js';

export function hbars(list, { color = 'var(--signal)', fmt = num, unit = '', share = true } = {}) {
  unit = displayText(unit);
  if (!list || !list.length) return `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("charts.nothing_in_this_period")}</div>`;
  const total = share ? list.reduce((s, r) => s + (r.n || 0), 0) : 0, mx = Math.max(1e-9, ...list.map((r) => r.n || 0));
  return `<div class="hb" role="list">${list.map((r) => { const sm = r.s != null ? r.s : total ? pct((r.n || 0) / total) : '';
    // A row says its label and value; one whose tooltip adds more (r.tip) takes focus so the keyboard can open it.
    return `<div class="row" role="listitem"${r.tip ? ' tabindex="0"' : ''} data-tip="${esc(`<b>${esc(r.key)}</b><div class='r'><span>${unit || msg("charts.count")}</span><span>${fmt(r.n)}</span></div>${total ? `<div class='r'><span>${htmlMsg("charts.share")}</span><span>${pct((r.n || 0) / total)}</span></div>` : ''}${r.tip || ''}`)}">
    <span class="lab" title="${esc(r.key)}">${esc(r.key)}</span><div class="bar"><i style="width:${Math.max(1.5, 100 * (r.n || 0) / mx)}%;background:${color}"></i></div><span class="val">${fmt(r.n)}${sm ? `<small>${esc(sm)}</small>` : ''}</span></div>`; }).join('')}</div>`;
}
export const dur = (h) => h == null ? '—' : h < 1 ? msg("kit.minutes", { n: Math.max(1, Math.round(h * 60)) }) : h < 48 ? msg("kit.hours", { n: new Intl.NumberFormat(locale(), { minimumFractionDigits: h < 10 ? 1 : 0, maximumFractionDigits: h < 10 ? 1 : 0 }).format(h) }) : msg("kit.days", { n: new Intl.NumberFormat(locale(), { minimumFractionDigits: h < 240 ? 1 : 0, maximumFractionDigits: h < 240 ? 1 : 0 }).format(h / 24) });
export const pct1 = (v) => v == null || !isFinite(v) ? '—' : new Intl.NumberFormat(locale(), { style: 'percent', useGrouping: false, minimumFractionDigits: v < 0.1 ? 1 : 0, maximumFractionDigits: v < 0.1 ? 1 : 0 }).format(v);
export const ratio = (a, b) => (b ? (a || 0) / b : null);
export function mdelta(c, p) {
  if (c == null || p == null) return '';
  if (!p) return c ? msg("charts.new_vs_prior") : '';
  const x = (c - p) / p; return msg("charts.vs_prior", { v0: x > 0.005 ? '▲' : x < -0.005 ? '▼' : '■', v1: Math.abs(Math.round(x * 100)) });
}
export const stats = (list) => `<div class="mini">${list.map(([l, v, s]) => `<div><span>${l}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`).join('')}</div>`;
export const na = (obj) => `<div class="empty" style="padding:var(--sp-3) 0">${htmlMsg("charts.is_not_available_in_this_org", { v0: obj })}</div>`;
// Pointer and keyboard focus use the same highlight contract for stacked bars and their text keys.
export function wireStackLegends(root) {
  if (!root || root.dataset.stackLegends === 'true') return;
  root.dataset.stackLegends = 'true';
  const state = new WeakMap();
  const paint = (group) => {
    const active = state.get(group), index = active?.focus ?? active?.pointer;
    group.querySelectorAll('[data-status-index]').forEach((node) => {
      node.classList.toggle('hot', index != null && node.dataset.statusIndex === index);
      node.classList.toggle('dim', index != null && node.dataset.statusIndex !== index);
    });
  };
  const set = (target, kind, on) => {
    const item = target.closest?.('[data-status-index]'), group = item?.closest('.sb > div');
    if (!group) return;
    const active = state.get(group) || { focus: null, pointer: null };
    active[kind] = on ? item.dataset.statusIndex : null;
    state.set(group, active); paint(group);
  };
  root.addEventListener('pointerover', (event) => set(event.target, 'pointer', true));
  root.addEventListener('pointerout', (event) => set(event.target, 'pointer', false));
  root.addEventListener('focusin', (event) => set(event.target, 'focus', true));
  root.addEventListener('focusout', (event) => set(event.target, 'focus', false));
}
// Fill the period with empty buckets so gaps read as zero, not as missing axis ticks. `from` is the period's start (the dashboard's).
export function buckets(series, grain, from) {
  const by = Object.fromEntries((series || []).map((r) => [r.key, r.n])), out = [], now = new Date();
  const pad = (n) => String(n).padStart(2, '0'), MON = Array.from({ length: 12 }, (_, month) => new Intl.DateTimeFormat(locale(), { month: 'short' }).format(new Date(2026, month, 1)));
  if (grain === 'hour') for (let h = 0; h <= now.getHours(); h++) out.push({ key: String(h), label: language() === 'en' ? `${(h % 12) || 12}${h < 12 ? 'a' : 'p'}` : new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).format(new Date(2026, 0, 1, h)), long: new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(2026, 0, 1, h)), n: by[h] || 0 });
  else if (grain === 'day') for (let d = new Date(from); d <= now; d = new Date(d.setDate(d.getDate() + 1))) { const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; out.push({ key: k, label: `${MON[d.getMonth()]} ${d.getDate()}`, long: d.toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric' }), n: by[k] || 0 }); }
  else {
    const keys = Object.keys(by).sort(), s0 = from ? new Date(from) : keys.length ? new Date(+keys[0].slice(0, 4), +keys[0].slice(5) - 1, 1) : now;
    for (let d = new Date(s0.getFullYear(), s0.getMonth(), 1); d <= now; d = new Date(d.setMonth(d.getMonth() + 1))) { const k = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; out.push({ key: k, label: d.getMonth() === 0 || !out.length ? `${MON[d.getMonth()]} '${String(d.getFullYear()).slice(2)}` : MON[d.getMonth()], long: `${MON[d.getMonth()]} ${d.getFullYear()}`, n: by[k] || 0 }); }
  }
  return out;
}
export const niceMax = (v) => { if (v <= 4) return 4; const p = 10 ** Math.floor(Math.log10(v)), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
// Chart geometry comes from the shared tokens. These helpers keep the pure fallback usable in tests and release tools where
// there is no browser document.
export function chartToken(el, name, fallback) {
  try { const value = parseFloat(getComputedStyle(el).getPropertyValue(name)); return value >= 0 ? value : fallback; } catch { return fallback; }
}
export const chartCorner = (el, fallback = 6) => chartToken(el, '--chart-bar-radius', fallback);
export const COL_GAP = 2;
export const columnGap = (gap, step) => Math.max(0, Math.min(gap, step * (gap > COL_GAP ? 0.5 : 0.25)));
const fixed = (value) => +value.toFixed(2);
// A positive column stands on its baseline and rounds away from it. A negative column hangs from the same baseline and rounds
// at the bottom, so direction is visible from shape and position as well as colour.
export function roundedColumn(x, baseline, width, height, radius) {
  const down = height < 0, size = Math.abs(height), edge = down ? baseline + size : baseline - size;
  const r = Math.max(0, Math.min(radius, width / 2, size));
  if (!r) return `M${fixed(x)},${fixed(baseline)}V${fixed(edge)}H${fixed(x + width)}V${fixed(baseline)}Z`;
  return down
    ? `M${fixed(x)},${fixed(baseline)}V${fixed(edge - r)}A${fixed(r)} ${fixed(r)} 0 0 0 ${fixed(x + r)},${fixed(edge)}H${fixed(x + width - r)}A${fixed(r)} ${fixed(r)} 0 0 0 ${fixed(x + width)},${fixed(edge - r)}V${fixed(baseline)}Z`
    : `M${fixed(x)},${fixed(baseline)}V${fixed(edge + r)}A${fixed(r)} ${fixed(r)} 0 0 1 ${fixed(x + r)},${fixed(edge)}H${fixed(x + width - r)}A${fixed(r)} ${fixed(r)} 0 0 1 ${fixed(x + width)},${fixed(edge + r)}V${fixed(baseline)}Z`;
}
export const topRounded = (x, y, width, height, radius) => roundedColumn(x, y + height, width, height, radius);
export function columns(el, list, { color = 'var(--d1)', unit = 'orders', h = 190 } = {}) {
  unit = displayText(unit);
  list = Array.isArray(list) ? list : [];
  const W = Math.max(280, el.clientWidth), L = 34, B = 22, T = 8, iw = W - L - 6, ih = h - T - B;
  const values = list.map((b) => Number(b.n)).map((n) => Number.isFinite(n) ? n : 0), hi = niceMax(Math.max(0, ...values)), lo = Math.min(0, ...values);
  const floor = lo < 0 ? -niceMax(Math.abs(lo)) : 0, span = hi - floor || 1, step = iw / Math.max(1, list.length);
  const gap = columnGap(chartToken(el, '--chart-col-gap', COL_GAP), step), bw = Math.max(1, Math.min(step - gap, chartToken(el, '--chart-col-max', Infinity))), pad = (step - bw) / 2;
  const y = (v) => T + ih * (hi - v) / span, baseline = y(0), every = Math.ceil(list.length / Math.max(2, Math.floor(iw / 58)));
  const tickValues = floor < 0 ? [floor, 0, hi] : [0, hi / 2, hi];
  const ticks = [...new Set(tickValues)].map((v) => `<line class="grid-l" x1="${L}" x2="${W - 6}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${num(Math.round(v))}</text>`).join('');
  const corner = chartCorner(el);
  const cols = list.map((b, i) => {
    const value = values[i], x = L + i * step + pad, bar = value ? `<path class="col" data-sign="${value < 0 ? 'negative' : 'positive'}" fill="${color}" d="${roundedColumn(x, baseline, bw, baseline - y(value), corner)}"/>` : '';
    const lab = i % every === 0 ? `<text class="ax" x="${x + bw / 2}" y="${h - 6}" text-anchor="middle">${esc(b.label)}</text>` : '';
    return `${bar}${lab}<rect class="hit" x="${L + i * step}" y="${T}" width="${step}" height="${ih}" data-tip="${esc(`<b>${esc(b.long)}</b><div class='r'><span>${unit}</span><span>${num(value)}</span></div>`)}" data-say="${esc(`${b.long}: ${num(value)}`)}"/>`;
  }).join('');
  // One tab stop: the label sums the chart up, and ← → (Home, End) step through the columns (chartKeys below).
  const total = list.reduce((s, b) => s + (b.n || 0), 0), peak = list.reduce((a, b) => (b.n > (a?.n ?? -1) ? b : a), null);
  const say = list.length ? msg("charts.over_time_to_in_all_arrow_keys_read", { v0: unit, v1: list[0].long, v2: list[list.length - 1].long, v3: num(total), v4: peak?.n ? msg("charts.the_most_on", { v0: num(peak.n), v1: peak.long }) : '' }) : msg("charts.over_time_none", { v0: unit });
  el.innerHTML = `<svg class="chart" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" role="img" tabindex="0" aria-label="${esc(say)}">${ticks}${cols}<line class="baseline" x1="${L}" x2="${W - 6}" y1="${baseline}" y2="${baseline}" stroke="var(--line2)"/></svg>`;
}
