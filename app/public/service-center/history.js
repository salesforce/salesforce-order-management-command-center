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
// An order's Activity feed and Timeline board, from /api/order/:id/history (om-core-console.js orderHistory), as in the Salesforce Order Management Operations Console's
// order drawer. Colour is the kind of record and products are marked by initials, so they stay readable on top of it.
// Selecting a record on the board lights up what it touched; the products bar shows one product's records only.
import { S, hooks, h, j, $, money, num, pill, statusColor, problem, rerender, onKey } from './ui.js';
import { hashOf, OPEN } from './routes.js';
import { t, locale } from './i18n.js';

// Each lane's label is a key; t(label) says it.
const LANES = [['order', 'history.lane.order', 'var(--signal)'], ['change', 'history.lane.change', 'var(--d5)'], ['fo', 'history.lane.fo', 'var(--d1)'], ['exc', 'history.lane.exc', 'var(--st-warn)'],
  ['ship', 'history.lane.ship', 'var(--d6)'], ['money', 'history.lane.money', 'var(--d3)'], ['case', 'history.lane.case', 'var(--d2)'], ['ret', 'history.lane.ret', 'var(--d4)']];
const LANE = Object.fromEntries(LANES.map(([k, label, c]) => [k, { label, c }]));

const ini = (name) => (String(name).match(/[A-Za-z0-9]+/g) || ['?']).filter((w) => !/^(the|and|of|a)$/i.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const dur = (ms) => (ms < 3600e3 ? t('history.min', { n: String(Math.max(1, Math.round(ms / 60e3))) }) : ms < 48 * 3600e3 ? t('history.hours', { n: String(+(ms / 3600e3).toFixed(ms < 36e6 ? 1 : 0)) }) : t('history.days', { n: String(Math.round(ms / 864e5)) }));
const time = (d) => new Date(d).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
const day = (d, long = true) => (long ? new Date(d).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })
  : `${new Date(d).toLocaleDateString(locale(), { weekday: 'short' })} ${new Date(d).getDate()}`);
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth() + 1}-${x.getDate()}`; };
const signed = (v) => (v == null ? '' : v < 0 ? `−${money(-v)}` : money(v));
const start = (e) => +new Date(e.start);
// Open records run to now; finished ones to their end; points (money, the order itself) have no length.
const end = (e) => (e.end ? +new Date(e.end) : e.tone === 'open' || e.tone === 'warn' ? Math.max(Date.now(), start(e)) : start(e));
// How long a record took, or has been open: ['took' | 'open', '3 h'], or null for a point.
const span = (e) => (e.end && +new Date(e.end) > start(e) ? ['took', dur(+new Date(e.end) - start(e))] : !e.end && (e.tone === 'open' || e.tone === 'warn') ? ['open', dur(Date.now() - start(e))] : null);
const took = (e) => { const s = span(e); return !s ? '' : s[0] === 'took' ? t('history.took', { time: s[1] }) : t('history.openFor', { time: s[1] }); };

// ---------- data ----------
let seq = 0;
export async function loadHistory(id) {
  if (S.hx?.id === id && (S.hx.data || S.hx.loading || S.hx.error)) return;
  const mine = ++seq;
  S.hx = { id, loading: true, data: null, error: null, prod: null, sel: null, zoom: 'all' }; // called from a render, which shows the loading state
  try { const d = await j(`/api/order/${encodeURIComponent(id)}/history`); if (mine === seq) Object.assign(S.hx, { data: d, loading: false }); }
  catch (e) { if (mine === seq) Object.assign(S.hx, { error: problem(e), loading: false }); }
  if (mine === seq) hooks.render();
}
// After a change to an order, read that order's history again next time it's shown.
export const dropHistory = (id = null) => { if (!id || S.hx?.id === id) { seq++; S.hx = null; } };

// ---------- rendering ----------
export function renderHistory(view, acc) {
  const x = S.hx;
  if (!x || x.loading) return h('div', { class: 'card' }, h('p', { class: 'muted' }, t('history.loading')), h('div', { class: 'sk line' }), h('div', { class: 'sk line w60' }));
  if (x.error) return h('div', { class: 'err' }, x.error, ' ', h('button', { class: 'ghost', onclick: () => { dropHistory(); hooks.render(); } }, t('common.tryAgain')));
  const d = x.data;
  if (!d.events.length) return h('div', { class: 'card' }, h('p', { class: 'muted' }, t('history.empty')));
  return h('div', { class: 'card hx' }, bar(d), view === 'activity' ? activity(d, acc) : timeline(d));
}
const shows = (e) => !S.hx.prod || e.lane === 'order' || e.products.some((p) => p.key === S.hx.prod);
const product = (k) => S.hx.data.products.find((p) => p.key === k);
const chips = (list, full) => list.map((p) => {
  const x = product(p.key);
  if (!x) return null;
  const on = S.hx.prod === p.key;
  return full ? h('span', { class: ['hx-chip', on && 'on'] }, h('span', { class: 'hx-ini' }, ini(x.name)), x.name, p.qty > 1 ? h('span', { class: 'muted' }, ` × ${num(p.qty)}`) : null)
    : h('span', { class: ['hx-ini', on && 'on'], title: `${x.name}${p.qty > 1 ? ` × ${p.qty}` : ''}` }, ini(x.name), p.qty > 1 ? h('small', num(p.qty)) : null);
});

function bar(d) {
  const ev = d.events, a = Math.min(...ev.map(start)), b = Math.max(...ev.map(end)), open = ev.filter((e) => !e.end && (e.tone === 'open' || e.tone === 'warn')).length;
  const pick = (k) => { S.hx.prod = k && k !== S.hx.prod ? k : null; rerender(); };
  return h('div', { class: 'hx-bar' },
    h('p', { class: 'hx-span' }, open ? t('history.spanOpen', { n: h('b', num(ev.length)), time: h('b', b > a ? dur(b - a) : t('history.oneMoment')), open: h('b', num(open)) })
      : t('history.spanClosed', { n: h('b', num(ev.length)), time: h('b', b > a ? dur(b - a) : t('history.oneMoment')) })),
    h('div', { class: 'hx-pf', role: 'group', 'aria-label': t('history.showOne') },
      h('button', { class: S.hx.prod ? null : 'on', 'aria-pressed': String(!S.hx.prod), onclick: () => pick(null) }, t('history.allProducts')),
      d.products.map((p) => h('button', { class: [S.hx.prod === p.key && 'on', p.qty && p.canceled >= p.qty && 'gone'], 'aria-pressed': String(S.hx.prod === p.key),
        title: p.qty && p.canceled >= p.qty ? t('history.cancelled') : money(p.price), onclick: () => pick(p.key) }, h('span', { class: 'hx-ini' }, ini(p.name)), p.name, p.qty > 1 ? h('span', { class: 'muted' }, ` × ${num(p.qty)}`) : null))));
}

function activity(d, acc) {
  const days = [];
  for (const e of d.events.filter(shows)) { const k = dayKey(e.start); let g = days.at(-1); if (g?.k !== k) days.push(g = { k, at: e.start, list: [] }); g.list.push(e); }
  // A record opens on the board, selected, so what it touched is lit up.
  const open = (e) => { S.hx.sel = e.id; hooks.go(hashOf.order(acc, d.order.Id, 'timeline')); };
  return h('div', { class: 'hx-act' }, days.map((g) => h('section', { class: 'hx-day' },
    h('header', h('b', day(g.at)), h('span', t('history.nRecords', { n: g.list.length }))),
    h('ol', g.list.map((e) => {
      const L = LANE[e.lane] || LANE.order, tk = took(e), sp = span(e);
      return h('li', { class: 'hx-ev', tabindex: '0', style: { '--c': L.c }, onclick: () => open(e), onkeydown: onKey(() => open(e)) },
        h('time', { datetime: e.start }, time(e.start)), h('i', { class: ['hx-dot', e.tone] }),
        h('div', { class: 'hx-main' }, h('div', { class: 'hx-t' }, e.title, e.ref ? h('span', { class: 'hx-ref' }, e.ref) : null),
          h('div', { class: 'hx-sub' }, h('span', { class: 'hx-kind' }, t(L.label)), pill(e.status), e.sub ? h('span', e.sub) : null, tk ? h('span', { class: sp[0] === 'open' ? 'hx-open' : null }, tk) : null),
          e.products.length ? h('div', { class: 'hx-chips' }, chips(e.products, true)) : null),
        h('div', { class: ['hx-amt', e.amount < 0 && 'neg'] }, signed(e.amount)));
    })))));
}

function windowOf(d) {
  const ev = S.hx.zoom === 'all' ? d.events : d.events.filter((e) => dayKey(e.start) === S.hx.zoom);
  if (!ev.length) { S.hx.zoom = 'all'; return windowOf(d); }
  const a = Math.min(...ev.map(start));
  let b = Math.max(...ev.map(end));
  if (S.hx.zoom !== 'all') {
    const d0 = new Date(ev[0].start); d0.setHours(0, 0, 0, 0); b = Math.min(b, +d0 + 864e5);
    const pad = Math.max((b - a) * 0.06, 30 * 60e3); return [Math.max(+d0, a - pad), Math.min(+d0 + 864e5, b + pad)];
  }
  const pad = Math.max((b - a) * 0.03, 30 * 60e3); return [a - pad, b + pad];
}
function ticks(a, b) {
  const gap = b - a, out = [];
  if (gap > 36 * 3600e3) {
    const step = Math.max(1, Math.ceil(gap / 864e5 / 9)), d0 = new Date(a); d0.setHours(0, 0, 0, 0);
    for (let tick = d0.setDate(d0.getDate() + 1); tick < b; tick = d0.setDate(d0.getDate() + step)) out.push([tick, day(d0, false)]);
  } else {
    const step = (gap <= 6 * 3600e3 ? 1 : gap <= 14 * 3600e3 ? 2 : 3) * 3600e3, d0 = new Date(a); d0.setMinutes(0, 0, 0);
    for (let x = +d0 + 3600e3; x < b; x += 3600e3) if (new Date(x).getHours() % (step / 3600e3) === 0) out.push([x, time(x)]);
  }
  return out;
}

function timeline(d) {
  const [a, b] = windowOf(d), len = b - a, X = (ms) => (ms - a) / len * 100;
  // Box widths are a share of the track; the track is the work area less the lane labels and padding.
  const trackW = Math.max(320, ($('#work')?.clientWidth || 900) - 112 - 60), minW = Math.min(70, 200 / trackW * 100), gap = 6 / trackW * 100;
  const vis = d.events.filter((e) => end(e) >= a && start(e) <= b);
  const sel = S.hx.sel && d.events.find((e) => e.id === S.hx.sel), lit = new Set(sel ? [sel.id, ...sel.rel] : []);
  const tk = ticks(a, b), now = Date.now();
  const grid = () => [...tk.map(([ms]) => h('i', { class: 'hx-gl', style: { left: `${X(ms)}%` } })), now > a && now < b ? h('i', { class: 'hx-now', style: { left: `${X(now)}%` } }) : null];
  const days = [...new Map(d.events.map((e) => [dayKey(e.start), e.start])).entries()];
  const select = (id) => { S.hx.sel = S.hx.sel === id ? null : id; rerender(); };
  const lanes = LANES.filter(([k]) => vis.some((e) => e.lane === k)).map(([k, label, c]) => {
    const ends = [];
    const boxes = vis.filter((e) => e.lane === k).sort((p, q) => start(p) - start(q)).map((e) => {
      const s = X(start(e)), en = X(end(e)), w = Math.max(Math.min(en, 100) - Math.max(s, 0), minW), x = Math.max(0, Math.min(Math.max(s, 0), 100 - w));
      let r = ends.findIndex((v) => v + gap <= x); if (r < 0) r = ends.push(0) - 1; ends[r] = x + w;
      const ds = (Math.max(s, 0) - x) / w * 100, dw = Math.max(0, (Math.min(en, 100) - Math.max(s, 0)) / w * 100);
      const cls = ['hx-box', e.tone, e.end && end(e) === start(e) && 'point', !e.end && (e.tone === 'open' || e.tone === 'warn') && 'live', sel && e.id === sel.id && 'sel', sel && e.id !== sel.id && lit.has(e.id) && 'rel', !shows(e) && 'dim'];
      return h('button', { class: cls, style: { left: `${x}%`, width: `${w}%`, top: `${r * 74 + 8}px` }, 'aria-pressed': String(!!sel && e.id === sel.id), title: [e.title, e.status, took(e)].filter(Boolean).join(', '), onclick: () => select(e.id) },
        h('i', { class: 'hx-dur', style: { left: `${ds}%`, width: `${dw}%` } }),
        h('span', { class: 'hx-b1' }, h('b', e.ref || t(label)), e.status ? h('span', { class: 'hx-st' }, h('s', { style: { background: statusColor(e.status) } }), e.status) : null),
        h('span', { class: 'hx-b2' }, e.title),
        h('span', { class: 'hx-b3' }, chips(e.products, false), e.amount != null ? h('em', { class: e.amount < 0 ? 'neg' : null }, signed(e.amount)) : null));
    });
    return h('div', { class: 'hx-lane', style: { '--c': c } }, h('div', { class: 'hx-ln' }, h('s'), t(label), h('span', String(boxes.length))),
      h('div', { class: 'hx-track', style: { height: `${Math.max(1, ends.length) * 74 + 14}px` } }, grid(), boxes));
  });
  return [h('div', { class: 'hx-tools' },
    h('div', { class: 'seg', role: 'group', 'aria-label': t('history.zoom') }, [['all', t('history.wholeOrder')], ...days.slice(0, 8).map(([k, x]) => [k, day(x, false)])].map(([k, l]) =>
      h('button', { class: S.hx.zoom === k ? 'on' : null, 'aria-pressed': String(S.hx.zoom === k), onclick: () => { S.hx.zoom = k; rerender(); } }, l))),
    h('span', { class: 'muted small' }, t('history.selectHint'))),
  h('div', { class: ['hx-tl', sel && 'picking'] },
    h('div', { class: 'hx-axis' }, h('div'), h('div', { class: 'hx-track' }, tk.map(([ms, l]) => h('span', { style: { left: `${X(ms)}%` } }, l)))), lanes),
  sel ? detail(sel, d) : null];
}

const OBJ = { OrderSummary: 'history.open.order', FulfillmentOrder: 'history.open.fo', Shipment: 'history.open.shipment', ProcessException: 'history.open.exception', Case: 'history.open.case', ReturnOrder: 'history.open.return' };
function detail(e, d) {
  const L = LANE[e.lane] || LANE.order, sp = span(e), rel = e.rel.map((r) => d.events.find((x) => x.id === r)).filter(Boolean);
  const facts = [[t('history.started'), `${day(e.start, false)}, ${time(e.start)}`], [t('history.finished'), e.end && end(e) > start(e) ? `${day(e.end, false)}, ${time(e.end)}` : !e.end && sp ? t('history.stillOpen') : ''],
    [sp && sp[0] === 'open' ? t('history.openForLabel') : t('history.tookLabel'), sp ? sp[1] : ''], [t('common.amount'), signed(e.amount)], [t('history.note'), e.sub]].filter(([, v]) => v);
  return h('div', { class: 'hx-det', style: { '--c': L.c } },
    h('div', { class: 'hx-dh' },
      h('div', h('span', { class: 'hx-dk' }, t(L.label)), h('b', e.ref || e.title), pill(e.status), h('div', { class: 'hx-dt' }, e.title)),
      h('div', { class: 'hx-da' }, e.obj && e.obj !== 'OrderSummary' && OPEN.has(e.obj) && S.cust ? h('a', { class: 'sf', href: hashOf.record(S.cust.id, e.obj, e.id) }, Object.hasOwn(OBJ, e.obj) ? t(OBJ[e.obj]) : t('history.open.record')) : null,
        h('button', { class: 'ghost tiny', 'aria-label': t('history.clearSelection'), onclick: () => { S.hx.sel = null; rerender(); } }, '✕'))),
    h('dl', { class: 'hx-facts' }, facts.map(([k, v]) => h('div', h('dt', k), h('dd', v)))),
    e.products.length ? [h('h4', t('common.products')), h('table', { class: 'lines' }, h('tbody', e.products.map((p) => { const x = product(p.key) || {};
      return h('tr', h('td', h('span', { class: 'hx-ini' }, ini(x.name || '?')), ' ', x.name || t('common.item')), h('td', p.qty != null ? `× ${num(p.qty)}` : ''), h('td', money(x.price))); })))] : null,
    rel.length ? [h('h4', t('history.related')), h('div', { class: 'hx-rel' }, rel.map((r) => h('button', { style: { '--c': (LANE[r.lane] || L).c }, onclick: () => { S.hx.sel = r.id; rerender(); } },
      h('s'), h('b', r.ref || r.title), ` ${r.title}`)))] : null);
}
