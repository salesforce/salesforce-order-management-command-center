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
import { msg, htmlMsg, localized, locale, richMsg, trustedHtml, displayText } from './console-i18n.js';

// Salesforce Order Management Operations Console's Operations Console view: KPIs, the fulfillment network map (layers, focus, zoom and pan), product search with
// its inventory layer, exceptions and the activity stream. Page state is S (console-state.js); the console's other functions
// come in on `page`.
import { keepFocus, $, ago, esc, num, money, moneySum, pct, pressed, tipAt } from './console-kit.js';
import { currencyValueHtml, currencyBreakdown, bindCurrencyHints } from './console-currency.js';
import { compareMoney } from '../shared/currency.js';
import { S } from './console-state.js';
import { RANGE_LABEL, scopeQuery } from './console-labels.js';
import { RAMP, LAYERS, rampAt, ringArc } from './console-geo.js';
import { PLACES, placeOf, placeLabel, countryMapPreset, projectWorld as proj, fitWorld, WORLD_W, WORLD_H } from './console-places.js';
const STATES = Object.fromEntries(Object.entries(PLACES).map(([k, p]) => [k, [placeLabel(k), p.lat, p.lon]]));
const spendHtml = (result) => {
  const value = esc(money(result));
  if (!result?.converted) return value;
  return value + `<span class="note">${htmlMsg("map-view.converted_details_in_map_legend")}</span>`;
};
const resolve = (state, country) => placeOf(state, country).key;
import { na, wireStackLegends } from './console-charts.js';
import { DEMO } from '../shared/transport/om-mode.js';
import { DEMO_PRODUCTS, demoInventory } from './console-demo.js';

// page: the console's functions and constants this part uses.
export function createMapView(page) {
  const { REDUCED, j, mapOnPage, openAny, openRecord, openOutside, rangeText, syncTitle } = page;
  // ---------- render ----------
  function render() { keepFocus(() => { buildGeo(); renderNotice(); renderKpis(); renderMap(); renderExceptions(); renderBoard(); renderStream(); }); S.agent?.contextChanged(); syncTitle(); }
  function renderNotice() {
    const k = S.data.kpis.ok ? S.data.kpis.data : {}, el = $('#notice');
    const warning = [S.data.currencyMoney?.orders,S.data.currencyMoney?.returns].find((r)=>r?.status!=='complete'&&r?.error);
    if(warning){el.classList.remove('hide');el.textContent=warning.error;return;}
    if (k.orders !== 0 || !S.data.latestOrder) return el.classList.add('hide');
    const fit = [msg("map-view.today"), '7d', '30d', '90d', '6m', '1y'].find((r) => Date.now() - new Date(S.data.latestOrder) < { today: 0, '7d': 7, '30d': 30, '90d': 90, '6m': 182, '1y': 365 }[r] * 864e5);
    el.classList.remove('hide');
    el.innerHTML = `<b>${htmlMsg("map-view.no_orders", { v0: rangeText() })}</b>${richMsg("extra.latestOrder", { date: new Date(S.data.latestOrder).toLocaleDateString(locale()), ago: ago(S.data.latestOrder), button: trustedHtml(fit ? `<button data-v="${fit}">${htmlMsg("map-view.show", { v1: RANGE_LABEL[fit] })}</button>` : '') })}`;
    el.querySelector('button')?.addEventListener('click', (e) => $(`#range [data-v="${e.target.dataset.v}"]`).click());
  }
  // A panel's error, or a note when one of its queries hit Salesforce's 2,000-row cap (large orgs), so the numbers aren't read as complete.
  function perr(p) {
    if (p && !p.ok) return `<div class="perr">${esc(p.error)}</div>`;
    if (!p?.capped) return '';
    if (p === S.data?.demand || p === S.data?.customers) return `<div class="pcap">${htmlMsg("map-view.the_destination_query_limit_was_reached_so_these")}</div>`;
    return `<div class="pcap">${htmlMsg("map-view.based_on_the_first_2_000_rows_salesforce")}</div>`;
  }
  const rows = (p) => (p && p.ok ? p.data : []);

  function orderValueKpi(k) {
    const grouped = k.value && typeof k.value === 'object';
    const value = grouped ? k.value : money(k.value);
    let average = '';
    if (k.orders && !grouped) average = msg("extra.average", { amount: money(k.value / k.orders) });
    return [msg("map-view.order_value"), value, 'good', average];
  }
  function returnsKpi(k) {
    if (S.data.objects.ReturnOrder === false) return [msg("map-view.returns"), '—', '', msg("map-view.returnorder_not_in_this_org")];
    const subtitle = k.returns ? `${money(k.returnValue)} · ${rangeText()}` : msg("extra.noneRange", { range: rangeText() });
    return [msg("map-view.returns"), num(k.returns), '', subtitle, 'returns'];
  }
  function kpiCard([label, value, tone, subtitle, metric]) {
    const amount = value && typeof value === 'object' ? value : null;
    const returned = metric === 'returns' ? S.data.currencyMoney?.returns : null;
    let footer = esc(subtitle);
    if (amount) footer = richMsg("extra.average", { amount: trustedHtml(currencyValueHtml(amount, "averageOrderValue", S.currency, label)) });
    else if (returned) footer = currencyValueHtml(returned, 'value', S.currency, label);
    const currencyReport = amount || returned;
    footer += currencyBreakdown(currencyReport, 'value', S.currency);
    const display = amount ? currencyValueHtml(amount, 'value', S.currency, label) : value;
    const valueClass = amount ? ' currency-values' : '';
    const footerClass = amount || returned ? ' currency-values' : '';
    return `<div class="kpi ${tone}"><div class="l">${label}</div><div class="v${valueClass}">${display}</div><div class="s${footerClass}">${footer}</div></div>`;
  }
  function renderKpis() {
    bindCurrencyHints();
    const k = S.data.kpis.ok ? S.data.kpis.data : {};
    const cells = [
      [msg("map-view.orders"), num(k.orders), 'good', rangeText()],
      orderValueKpi(k),
      [msg("map-view.open_exceptions"), num(k.openExceptions), k.openExceptions > 0 ? 'warn' : '', k.openExceptions ? msg("extra.raised", { range: rangeText() }) : msg("map-view.none_raised", { v0: rangeText() })],
      [msg("map-view.waiting_on_you"), S.data.objects.Agent_Proposal__c ? num(k.waiting) : '—', 'agent', S.data.objects.Agent_Proposal__c ? msg("map-view.agent_proposals_to_decide") : msg("map-view.agent_proposal_c_not_deployed")],
      [msg("map-view.stuck_2h"), num(k.stuck), k.stuck > 0 ? 'bad' : '', msg("map-view.allocated_pickpack_right_now")],
      [msg("map-view.payment_holds"), num(k.paymentHolds), k.paymentHolds > 0 ? 'warn' : '', msg("extra.openRaised", { range: rangeText() })],
      returnsKpi(k),
    ];
    const error = S.data.kpis.ok ? '' : `<div class="kpi" style="grid-column:1/-1">${perr(S.data.kpis)}</div>`;
    $('#kpis').innerHTML = cells.map(kpiCard).join('') + error;
  }

  // City coordinates: public/cities.js, plus the org's own Location addresses. Keys are "ST|normalized name".
  const cityKey = (a, name) => a + '|' + String(name || '').toLowerCase().replace(/\./g, '').replace(/\bsaint\b/g, 'st').replace(/\s+/g, ' ').trim();
  const CITY = {};
  Object.entries(window.US_CITIES || {}).forEach(([a, list]) => list.split('|').forEach((e) => { const t = e.split(' '), lon = +t.pop(), lat = +t.pop(); CITY[cityKey('US-' + a, t.join(' '))] = [lat, lon, t.join(' ')]; }));
  // Customer cities → map points. Cities the table doesn't know are pooled at their state's center (drawn dashed); no state → `other`.
  function cityCoordinates(locs) {
    const known = { ...CITY };
    for (const l of locs) {
      const a = resolve(l.state, l.country);
      if (a && l.city && l.lat != null) known[cityKey(a, l.city)] ||= [l.lat, l.lon, l.city];
    }
    return known;
  }
  function addCity(c, pts, known) {
    const a = resolve(c.state, c.country);
    if (!a) return c.n;
    const ll = c.city && known[cityKey(a, c.city)];
    const id = ll ? `${ll[0]},${ll[1]}` : a + '|*';
    const p = pts[id] ||= { id, a, city: ll ? ll[2] : null, approx: !ll, ll: ll || [STATES[a][1], STATES[a][2]], n: 0, orders: 0, spend: 0, top: [], names: new Set() };
    p.n += c.n; p.orders += c.orders; p.spend = moneySum(p.spend, c.spend);
    if (!ll && c.city) p.names.add(c.city.trim());
    p.top = [...p.top, ...c.top].sort((x, y) => x.currency || y.currency ? String(x.currency).localeCompare(String(y.currency)) || compareMoney(y.spend?.groups?.[0]?.value, x.spend?.groups?.[0]?.value) : y.spend - x.spend).filter((row, i, all) => row.currency ? all.slice(0, i).filter((other) => other.currency === row.currency).length < 3 : i < 3);
    return 0;
  }
  function placeCities(locs) {
    const pts = {}, known = cityCoordinates(locs);
    const customers = S.data.customers?.ok ? S.data.customers.data?.cities || [] : [];
    const other = customers.reduce((n, c) => n + addCity(c, pts, known), 0);
    const list = Object.values(pts).sort((x, y) => y.n - x.n || (typeof x.spend === 'number' && typeof y.spend === 'number' ? y.spend - x.spend : x.id.localeCompare(y.id)));
    list.forEach((p, i) => { p.i = i; [p.x, p.y] = proj(p.ll[1], p.ll[0]); p.label = p.city ? `${p.city}, ${p.a}` : msg("map-view.other_cities", { v0: p.a }); });
    return { list, other, approx: list.filter((p) => p.approx).reduce((s, p) => s + p.n, 0) };
  }
  function sumPlaces(list) {
    const by = {}, otherBy = Object.create(null); let other = 0;
    for (const d of list) {
      const p = placeOf(d.key ?? d.state, d.country);
      if (p.key) by[p.key] = (by[p.key] || 0) + d.n;
      else { const key = p.unplaced === 'country' ? 'country:' + p.rawCountry : p.unplaced; other += d.n; otherBy[key] = (otherBy[key] || 0) + d.n; }
    }
    return { by, other, otherBy };
  }
  function describeCluster(c) {
    c.cap = c.items.reduce((s, l) => s + (l.cap || 0), 0); c.used = c.items.reduce((s, l) => s + (l.assigned ?? 0), 0);
    c.open = c.items.reduce((s, l) => s + l.openFOs, 0); c.load = c.cap ? c.used / c.cap : null;
    c.store = c.items.every((l) => /store|retail/i.test(l.type || ''));
    c.label = c.items.length === 1 ? c.items[0].name : msg("extra.cluster", { name: c.items[0].city || c.items[0].name, n: c.items.length });
    c.out = {}; c.shipped = 0;
  }
  function clusterLocations(locs) {
    const radius = 18 / Math.max(.001, $('#map').getScreenCTM()?.a || 1);
    const clusters = [], clusterOf = {};
    for (const l of locs) {
      const [x, y] = proj(l.lon, l.lat);
      let c = clusters.find((k) => Math.hypot(k.x - x, k.y - y) < radius);
      if (!c) { c = { key: 'c-' + l.id, x, y, items: [] }; clusters.push(c); }
      c.items.push(l); clusterOf[l.id] = c;
    }
    clusters.forEach(describeCluster);
    return { clusters, clusterOf };
  }
  function aggregateFlows(clusterOf) {
    const flows = {};
    for (const f of rows(S.data.flows)) {
      const c = clusterOf[f.loc], a = resolve(f.state, f.country);
      if (!c || !a) continue;
      const k = c.key + '>' + a;
      flows[k] ||= { c, a, n: 0 }; flows[k].n += f.n;
      c.out[a] = (c.out[a] || 0) + f.n; c.shipped += f.n;
    }
    return Object.values(flows);
  }
  function customerInfo(list) {
    const info = {};
    for (const d of list) {
      const a = resolve(d.key, d.country);
      if (!a) continue;
      const x = info[a] ||= { orders: 0, spend: 0 };
      x.orders += d.orders; x.spend = moneySum(x.spend, d.spend);
    }
    return info;
  }
  function caseInfo(list) {
    const info = {};
    for (const d of list) {
      const a = resolve(d.key, d.country);
      if (!a) continue;
      const x = info[a] ||= { open: 0, closed: 0, origin: {}, type: {} };
      x.open += d.open; x.closed += d.closed;
      for (const f of ['origin', 'type']) for (const [k, n] of Object.entries(d[f] || {})) x[f][k] = (x[f][k] || 0) + n;
    }
    return info;
  }
  function updateMapViewport(locs) {
    const initializing = preset === null;
    if (initializing) initializeMapViewport();
    if (initializing && preset !== 'fit') applyView();
    if (preset !== 'fit') return;
    const demand = rows(S.data.demand).map((d) => placeOf(d.key, d.country)).filter((p) => p.key).map((p) => proj(p.lon, p.lat));
    view = fitWorld([...locs.map((l) => proj(l.lon, l.lat)), ...demand]);
    applyView();
  }
  // Derive everything the map needs once per refresh; clustering only changes presentation.
  function buildGeo() {
    const locs = rows(S.data.network).filter((l) => proj(l.lon, l.lat).every(Number.isFinite));
    updateMapViewport(locs);
    const selected = S.geo?.clusters.find((c) => c.key === S.focusKey)?.items[0]?.id;
    const { clusters, clusterOf } = clusterLocations(locs);
    const flows = aggregateFlows(clusterOf);
    const cu = S.data.customers?.ok ? S.data.customers.data?.states || [] : [];
    const cl = S.data.cases?.ok ? S.data.cases.data?.list || [] : [];
    S.geo = { demand: sumPlaces(rows(S.data.demand)), fulfill: sumPlaces(rows(S.data.flows)), risk: sumPlaces(rows(S.data.exByState)), customers: sumPlaces(cu), custInfo: customerInfo(cu), cities: placeCities(locs), cases: sumPlaces(cl), caseInfo: caseInfo(cl), clusters, clusterOf, flows };
    if (selected) S.focusKey = clusterOf[selected]?.key || null;
    if (S.focusKey && !clusters.some((c) => c.key === S.focusKey)) S.focusKey = null;
    if (mapOnPage()) applyRequestedLocation();
  }

  let requestedLocation;
  function applyRequestedLocation() {
    if (!requestedLocation) return;
    const id = requestedLocation.slice(0, 15);
    requestedLocation = null;
    const cluster = S.geo.clusters.find((c) => c.items.some((l) => l.id.slice(0, 15) === id));
    if (cluster) S.focusKey = cluster.key;
  }
  function focusLocation(id) {
    requestedLocation = id;
    if (!S.geo) return;
    applyRequestedLocation();
    renderMap();
    $('#map [data-node][aria-pressed="true"]')?.focus();
    S.agent?.contextChanged();
  }

  // Product overlay: quantities per map cluster, per state (via the location's state, or the fallback's ship-to states), and what can't be drawn.
  function prodGeo() {
    const inv = S.prod?.inv; if (!inv) return null;
    const byId = Object.fromEntries(rows(S.data.network).map((l) => [l.id, l])), cq = {}, by = {}, unmapped = [];
    inv.locations.forEach((l) => {
      const c = l.id && S.geo.clusterOf[l.id];
      if (c) { const x = cq[c.key] ||= { c, qty: 0, items: [] }; x.qty += l.qty; x.items.push(l); } else unmapped.push(l);
      const a = !inv.states.length && resolve(byId[l.id]?.state, byId[l.id]?.country); if (a) by[a] = (by[a] || 0) + l.qty;
    });
    let other = 0; inv.states.forEach((d) => { const a = resolve(d.key, d.country); if (a) by[a] = (by[a] || 0) + d.n; else other += d.n; });
    return { by, other, cq, unmapped, qmx: Math.max(1, ...Object.values(cq).map((x) => x.qty)) };
  }

  function cityBubble(p, cmx, focus, L) {
    const r = 3 + 15 * Math.sqrt(p.n / cmx), t = p.n / cmx, dim = focus && !focus.out[p.a] ? 'dim' : '';
    const label = p.i < 8 ? `<text class="bl out" x="${p.x}" y="${p.y - r - 3}">${esc(p.city || p.a + ' · other')}</text>` : '';
    return `<g data-city="${p.i}" class="zs ${dim}" data-x="${p.x}" data-y="${p.y}"><circle class="bub${p.approx ? ' approx' : ''}" cx="${p.x}" cy="${p.y}" r="${r}" fill="${L.color}" fill-opacity="${p.approx ? .2 : .35 + .55 * t}"/>${label}</g>`;
  }

  function placeBubble([a, v], mx, focus, pg, L) {
    const [x, y] = proj(STATES[a][2], STATES[a][1]), r = 5 + 21 * Math.sqrt(v / mx), t = v / mx;
    const dim = focus && !pg && !focus.out[a] ? 'dim' : '', fill = pg ? rampAt(t) : L.color, ink = pg && t < .5 ? ' ink' : '';
    const label = r >= 11 ? `<text class="bl${ink}" x="${x}" y="${y + 3.5}">${esc(PLACES[a].short)}</text>` : `<text class="bl out" x="${x}" y="${y - r - 3}">${esc(PLACES[a].short)}</text>`;
    return `<g data-state="${a}" class="zs ${dim}" data-x="${x}" data-y="${y}"><circle class="bub" cx="${x}" cy="${y}" r="${r}" fill="${fill}" fill-opacity="${pg ? .85 : .35 + .55 * t}"/>${label}</g>`;
  }

  function flowMarkup(f, i, fmx, focus) {
    const [x2, y2] = proj(STATES[f.a][2], STATES[f.a][1]), { x: x1, y: y1 } = f.c, d = Math.hypot(x2 - x1, y2 - y1);
    if (d < 6 || Math.abs(PLACES[f.a].lon - f.c.items[0].lon) > 180) return '';
    const cx = (x1 + x2) / 2 - (y2 - y1) * .22, cy = (y1 + y2) / 2 - Math.abs(x2 - x1) * .12 - d * .08;
    const path = `M${x1},${y1}Q${cx},${cy} ${x2},${y2}`, w = 1 + 3 * Math.sqrt(f.n / fmx), dur = (1.6 + d / 180).toFixed(2);
    const dots = Math.min(4, 1 + Math.round(3 * f.n / fmx)), dim = focus && focus.key !== f.c.key ? 'dim' : '';
    const packets = Array.from({ length: dots }, (_, k) => `<circle class="pkt" r="${w > 2.5 ? 2.6 : 2}" data-r="${w > 2.5 ? 2.6 : 2}"><animateMotion dur="${dur}s" begin="${(-k * dur / dots).toFixed(2)}s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines=".4 0 .6 1"><mpath href="#fl${i}"/></animateMotion></circle>`).join('');
    return `<g class="${dim}"><path id="fl${i}" class="flow" d="${path}" stroke-width="${w}" stroke-opacity="${.18 + .35 * Math.sqrt(f.n / fmx)}"/>${packets}</g>`;
  }

  function nodeClass(c, focus, pg) {
    return `node ${c.store ? 'store' : 'dc'} ${c.load > .85 ? 'strain' : ''} ${c.key === S.focusKey ? 'sel' : ''} ${focus && focus.key !== c.key ? 'dim' : ''} ${pg && !pg.cq[c.key] ? 'faint' : ''}`;
  }
  function nodeSubtitle(c, pg) {
    if (pg) return `${num(pg.cq[c.key]?.qty ?? 0)} ${S.prod.inv.measure.toLowerCase()}`;
    if (c.load != null) return msg("map-view.of_capacity", { v0: pct(c.load) });
    return msg("map-view.open_fos", { v0: num(c.open) });
  }
  function mapValues(pg, inv) {
    if (pg) return pg.by;
    if (inv) return {};
    return S.geo[S.layer].by;
  }
  function networkSubtitle(pg) {
    const locN = rows(S.data.network).length;
    if (pg) return msg("extra.cluster", { name: S.prod.p.Name, n: S.prod.inv.locations.length }) + ' · ' + displayText(S.prod.inv.source);
    return msg("map-view.location_fos_routed", { n: locN, routed: num(S.geo.flows.reduce((s, f) => s + f.n, 0)), range: rangeText() });
  }

  function locationLabel(c, sub, labelled) {
    if (!labelled.has(c.key) && c.key !== S.focusKey) return '';
    const flip = c.x > view.x + view.w * .8, dx = flip ? -20 : 20, anchor = flip ? 'end' : 'start';
    return `<text x="${c.x}" y="${c.y}" dx="${dx}" dy="1" text-anchor="${anchor}">${esc(c.label)}</text><text x="${c.x}" y="${c.y}" dx="${dx}" dy="15" text-anchor="${anchor}" class="cap">${sub}</text>`;
  }

  function locationNode(c, focus, pg, labelled, hitR) {
    const cls = nodeClass(c, focus, pg);
    const r = 5 + Math.min(4, c.items.length - 1);
    const core = c.store ? `<rect class="core" x="${c.x - r}" y="${c.y - r}" width="${2 * r}" height="${2 * r}" rx="2.5"/>` : `<circle class="core" cx="${c.x}" cy="${c.y}" r="${r}"/>`;
    const sub = nodeSubtitle(c, pg);
    const say = `${c.label}, ${c.store ? 'store' : msg("map-view.distribution_center")}, ${sub}`;
    const ring = c.load != null ? `<path d="${ringArc(c.x, c.y, 14, c.load)}" class="ring"/>` : '';
    const label = locationLabel(c, sub, labelled);
    return `<g class="${cls} zs" data-x="${c.x}" data-y="${c.y}" data-node="${c.key}" tabindex="0" role="button" aria-pressed="${c.key === S.focusKey}" aria-label="${esc(say)}"><circle class="hitc" cx="${c.x}" cy="${c.y}" r="${hitR.toFixed(1)}"/><circle class="halo" cx="${c.x}" cy="${c.y}" r="20"/><circle class="ringbg" cx="${c.x}" cy="${c.y}" r="14"/>${ring}${core}
      ${label}</g>`;
  }

  function mapGeometry(pg, L, inv, m, mx, focus) {
    const land = window.WORLD_GEO ? `<path class="land" fill-rule="evenodd" d="${window.WORLD_GEO.land}"/>` : '';

    const cities = S.layer === 'customers' && !pg ? S.geo.cities.list : null, cmx = Math.max(1, ...(cities || []).map((p) => p.n));
    const cityBubbles = !cities ? '' : [...cities].sort((a, b) => b.n - a.n).map((p) => cityBubble(p, cmx, focus, L)).join('');
    const bubbles = cities ? cityBubbles : Object.entries(m).filter(([a]) => STATES[a]).sort((a, b) => b[1] - a[1]).map((entry) => placeBubble(entry, mx, focus, pg, L)).join('');

    const fmx = Math.max(1, ...S.geo.flows.map((f) => f.n));
    const flows = $('#flowsOn').checked && !inv ? S.geo.flows.map((f, i) => flowMarkup(f, i, fmx, focus)).join('') : '';

    // Label only the busiest clusters so the map stays readable; the rest are on hover.
    const labelled = new Set([...S.geo.clusters].sort((a, b) => pg ? (pg.cq[b.key]?.qty ?? -1) - (pg.cq[a.key]?.qty ?? -1) : (b.shipped + b.open) - (a.shipped + a.open)).slice(0, 6).filter((c) => !pg || pg.cq[c.key]).map((c) => c.key));
    // Stocking locations get a ring sized by quantity, drawn under the node so the node keeps its hover/click.
    const marks = pg ? Object.values(pg.cq).sort((a, b) => b.qty - a.qty).map((x) => `<circle class="pmark zs" data-x="${x.c.x}" data-y="${x.c.y}" data-pm="${x.c.key}" cx="${x.c.x}" cy="${x.c.y}" r="${16 + 16 * Math.sqrt(x.qty / pg.qmx)}" fill="${RAMP[3]}" fill-opacity=".16" stroke="${RAMP[3]}" stroke-width="1.5" stroke-opacity=".8"/>`).join('') : '';
    // Each location gets a hit circle at least 24 px across on screen (WCAG 2.5.8), however small the map is drawn.
    const ctm = $('#map').getScreenCTM(), hitR = ctm?.a > 0 ? Math.max(28, 16 / (ctm.a / zoomOf())) : 28;
    const nodes = S.geo.clusters.map((c) => locationNode(c, focus, pg, labelled, hitR)).join('');

    return land + bubbles + flows + marks + nodes;
  }
  function bindMap(svg) {
    // Only the locations are controls; the land, bubbles and flows are drawing, and the list beside the map says the same.
    for (const el of svg.children) if (!el.matches('[data-node]')) el.setAttribute('aria-hidden', 'true');
    if (!S.live || REDUCED.matches) svg.pauseAnimations();
    applyView();
    svg.querySelectorAll('[data-state]').forEach((g) => { g.onmousemove = (e) => showTip(e, stateTip(g.dataset.state)); g.onmouseleave = hideTip; });
    svg.querySelectorAll('[data-city]').forEach((g) => { g.onmousemove = (e) => showTip(e, cityTip(S.geo.cities.list[g.dataset.city])); g.onmouseleave = hideTip; });
    svg.querySelectorAll('[data-pm]').forEach((g) => { g.onmousemove = (e) => showTip(e, nodeTip(S.geo.clusters.find((c) => c.key === g.dataset.pm))); g.onmouseleave = hideTip; });
    svg.querySelectorAll('[data-node]').forEach((g) => {
      g.onmousemove = (e) => showTip(e, nodeTip(S.geo.clusters.find((c) => c.key === g.dataset.node)));
      g.onmouseleave = hideTip;
      g.onfocus = () => { if (g.dataset.node !== S.focusKey) showTip(tipAt(g), nodeTip(S.geo.clusters.find((c) => c.key === g.dataset.node))); }; // the focused one is in its panel
      g.onblur = hideTip;
      g.onclick = (e) => { e.stopPropagation(); S.focusKey = S.focusKey === g.dataset.node ? null : g.dataset.node; hideTip(); renderMap(); };
    });
    svg.onclick = () => { if (S.focusKey && !panned) { S.focusKey = null; renderMap(); } };

  }

  function selectMapLayer(event) {
    const to = event.currentTarget.dataset.l;
    if (to === S.layer) return;
    S.layer = to;
    if (S.prod) return clearProduct();
    renderMap();
    if (to === 'inventory') $('#pq').focus();
  }
  function paintMapLayers(inv) {
    $('#layers').innerHTML = Object.entries(LAYERS).map(([k, v]) => `<button class="chip ${k === S.layer ? 'on' : ''}" data-l="${k}" aria-pressed="${k === S.layer}">${v.label}</button>`).join('');
    $('#layers').querySelectorAll('button').forEach((b) => b.onclick = selectMapLayer);
    $('#psearch').classList.toggle('hide', !inv);
  }
  function renderMap() { keepFocus(paintMap); }
  function paintMap() {
    const expanded = new Set([...$('#legend').querySelectorAll('[data-map-currency][open]')].map((node) => node.dataset.mapCurrency));
    const pg = prodGeo(), L = pg ? { label: S.prod.p.Name, color: RAMP[2], what: msg("map-view.by_region", { v0: S.prod.inv.measure }) } : LAYERS[S.layer], inv = S.layer === 'inventory', m = mapValues(pg, inv), mx = Math.max(1, ...Object.values(m));
    paintMapLayers(inv);
    const focus = S.geo.clusters.find((c) => c.key === S.focusKey);

    const svg = $('#map');
    hideTip(); // the hovered element is about to be replaced
    svg.innerHTML = mapGeometry(pg, L, inv, m, mx, focus);
    bindMap(svg);
    $('#netSub').textContent = networkSubtitle(pg);
    renderFocus(focus);
    if (S.prod) renderProdLegend(pg, m, mx);
    else if (inv) $('#legend').innerHTML = `<div class="lt">${esc(L.what)}</div>` + (S.data.objects.Product2 === false ? `<div class="pnote">${na('Product2')}</div>` : `<div class="empty">${htmlMsg("map-view.search_a_product_top_right_of_the_map")}</div>`);
    else renderLegend(L, m, mx);
    renderLegendCurrency();
    $('#legend').querySelectorAll('[data-map-currency]').forEach((node) => { node.open = expanded.has(node.dataset.mapCurrency); });
  }

  function caseNotes(list) {
    if (S.layer !== 'cases') return '';
    const panel = S.data.cases, cd = panel?.ok ? panel.data : null;
    if (S.data.objects.Case === false || (panel?.ok && !cd)) return `<div class="pnote">${na('Case')}</div>`;
    if (!cd) return '';
    let note = '';
    if (cd.newest && !list.length) note += `<div class="pnote">${htmlMsg("map-view.no_cases_created_newest_case", { v0: rangeText() })} <b>${new Date(cd.newest).toLocaleDateString(locale())}</b> (${ago(cd.newest)}).</div>`;
    if (Object.keys(cd.via || {}).length) {
      const sources = Object.entries(cd.via).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<b>${esc(k)}</b> ${num(n)}`).join(' · ');
      note += `<div class="pnote">${htmlMsg("map-view.state_from", { v0: sources })}</div>`;
    }
    return note;
  }

  function placeLegendRow([a, v], L, mx) {
    const country = PLACES[a].key.length > 2 ? ' · ' + PLACES[a].cc : '';
    return `<div class="row" role="listitem" data-state="${a}"><b title="${esc(placeLabel(a))}">${esc(PLACES[a].short)}${country}</b><div class="bar"><i style="width:${Math.max(3, 100 * v / mx)}%;background:${L.color}"></i></div><span class="num">${num(v)}</span></div>`;
  }
  function placeLegendList(list, L, mx, other) {
    if (!list.length) {
      const empty = other ? msg("map-view.no_placed_destinations_in_range") : msg("map-view.nothing_in_range");
      return `<div class="empty">${empty}</div>`;
    }
    const rows = list.slice(0, 10).map((entry) => placeLegendRow(entry, L, mx)).join('');
    let html = `<div role="list" aria-label="${esc(L.what)}">${rows}</div>`;
    if (list.length > 10) html += `<div class="row muted"><span></span><span>${htmlMsg("map-view.more_places", { v0: list.length - 10 })}</span><span></span></div>`;
    return html;
  }
  function renderLegend(L, m, mx) {
    if (S.layer === 'customers') return renderCityLegend(L);
    const list = Object.entries(m).sort((a, b) => b[1] - a[1]), geo = S.geo[S.layer];
    $('#legend').innerHTML = perr(S.data.network) + perr(S.data[{ demand: 'demand', fulfill: 'flows', risk: "exByState", cases: 'cases' }[S.layer]]) +
      `<div class="lt">${esc(L.what)}</div>` + caseNotes(list) + placeLegendList(list, L, mx, geo.other) +
      (geo.other ? unplacedLegend(geo) : '') +
      `<div class="keyset">
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="9" cy="9" r="5" fill="${L.color}" fill-opacity=".45"/><circle cx="19" cy="9" r="8" fill="${L.color}" fill-opacity=".85"/></svg>${htmlMsg("map-view.size_count")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="9" cy="9" r="5" fill="var(--green-fill)"/><rect x="16" y="4" width="10" height="10" rx="2" fill="var(--signal-fill)"/></svg>${htmlMsg("map-view.dc_store_hub")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="13" cy="9" r="7" fill="none" stroke="var(--chip2)" stroke-width="3"/><path d="${ringArc(13, 9, 7, .7)}" fill="none" stroke="var(--green-fill)" stroke-width="3"/></svg>${htmlMsg("map-view.capacity_used")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><path d="M2,14Q13,0 24,12" fill="none" stroke="var(--signal)" stroke-width="2" stroke-opacity=".6"/></svg>${htmlMsg("map-view.fulfillment_flow")}</div>
    </div>`;
    $('#legend').querySelectorAll('[data-outside]').forEach((b) => b.onclick = () => openOutside(b.dataset.outside));
    $('#legend').querySelectorAll('.row[data-state]').forEach((r) => legendRow(r, `[data-state="${r.dataset.state}"]`, (on) => highlightState(r.dataset.state, on), () => stateTip(r.dataset.state)));
  }
  function mapCurrencyDisclosure(html, key) {
    const value = esc(key);
    return html.replace('<details ', `<details data-map-currency="${value}" `)
      .replace('<summary>', `<summary data-map-currency-focus="${value}">`);
  }
  function renderLegendCurrency() {
    const reports = [
      ...Object.entries(S.geo.custInfo).map(([place, info]) => ['state:' + place, placeLabel(place), info.spend]),
      ...S.geo.cities.list.flatMap((city) => [
        ['city:' + city.id, city.label, city.spend],
        ...city.top.map((customer) => ['customer:' + city.id + ':' + customer.id, city.label + ' · ' + (customer.name || 'Account'), customer.spend]),
      ]),
    ];
    const items = reports.filter(([, , report]) => report?.original).map(([key, label, report]) => {
      const amount = currencyValueHtml(report, 'value', S.currency, 'map:' + key);
      const original = mapCurrencyDisclosure(currencyBreakdown(report, 'value', S.currency), key + ':original');
      return `<section class="pnote"><h3>${htmlMsg("map-view.spend", { v0: label })}</h3>${amount}${original}</section>`;
    }).join('');
    if (items) $('#legend').insertAdjacentHTML('beforeend', `<details class="note map-currency" data-map-currency="root"><summary data-map-currency-focus="root">${htmlMsg("map-view.map_currency_details")}</summary>${items}</details>`);
  }
  function unplacedLabel(bucket) {
    if (bucket === 'unknown') return msg("map-view.us_state_not_recognized");
    if (bucket === 'blank') return msg("map-view.blank_address");
    return bucket.slice(8);
  }
  function unplacedLegend(geo) {
    return `<div class="pnote">${htmlMsg("extra.unplaced", { n: num(geo.other) })}${Object.entries(geo.otherBy || {}).map(([bucket, n]) => {
      const label = unplacedLabel(bucket);
      return S.layer === 'demand' && ['unknown', 'blank'].includes(bucket)
        ? `<button class="chip" data-outside="${bucket}" aria-label="${htmlMsg("map-view.delivery_groups", { v1: label, v2: num(n) })}">${esc(label)} · ${num(n)}</button>`
        : `<span title="${esc(label)}"> · ${esc(label)} ${num(n)}</span>`;
    }).join('')}</div>`;
  }
  // A row in the list beside the map lights its bubble on hover; it takes focus too, and then shows that bubble's tooltip.
  function legendRow(r, mark, light, tip) {
    r.tabIndex = 0;
    r.onmouseenter = () => light(true); r.onmouseleave = () => light(false);
    r.onfocus = () => { light(true); const b = $(`#map ${mark}`); if (b) showTip(tipAt(b), tip()); };
    r.onblur = () => { light(false); hideTip(); };
  }
  function cityLegendRow(p, L, mx) {
    return `<div class="row crow" role="listitem" data-city="${p.i}"><div><b>${esc(p.city || msg("map-view.other"))}</b>, ${p.a}<div class="bar"><i style="width:${Math.max(3, 100 * p.n / mx)}%;background:${L.color}"></i></div></div><span class="num">${num(p.n)}</span></div>`;
  }
  function cityLegendList(list, L, mx, other, approx) {
    if (!list.length) return `<div class="empty">${htmlMsg("map-view.no_customers_ordered", { v0: rangeText() })}</div>`;
    const rows = list.slice(0, 10).map((p) => cityLegendRow(p, L, mx)).join('');
    let html = `<div role="list" aria-label="${esc(L.what)}">${rows}</div>`;
    if (list.length > 10) html += `<div class="row muted"><span></span><span>${htmlMsg("map-view.more_cities", { v0: list.length - 10 })}</span><span></span></div>`;
    if (other) html += `<div class="row muted"><span>—</span><span>${htmlMsg("map-view.unplaced")}</span><span class="num">${num(other)}</span></div>`;
    if (approx) {
      const verb = approx === 1 ? ' is' : 's are';
      html += `<div class="pnote">${htmlMsg("map-view.customer_in_cities_the_map_doesn_t_know", { v0: num(approx), v1: verb })}</div>`;
    }
    return html;
  }
  function renderCityLegend(L) {
    const { list, other, approx } = S.geo.cities, mx = Math.max(1, ...list.map((p) => p.n));
    const unavailable = S.data.customers?.ok && !S.data.customers.data ? `<div class="pnote">${na("OrderSummary.BillingCity")}</div>` : '';
    $('#legend').innerHTML = perr(S.data.network) + perr(S.data.customers) + `<div class="lt">${esc(L.what)}</div>` +
      unavailable + cityLegendList(list, L, mx, other, approx) +
      `<div class="pnote">${htmlMsg("map-view.customers_are_counted_per_billing_destination_a_customer")}</div><div class="keyset">
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="9" cy="9" r="4" fill="${L.color}" fill-opacity=".45"/><circle cx="19" cy="9" r="7" fill="${L.color}" fill-opacity=".85"/></svg>${htmlMsg("map-view.size_customers")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="13" cy="9" r="7" fill="${L.color}" fill-opacity=".2" stroke="var(--ink2)" stroke-dasharray="3 2"/></svg>${htmlMsg("map-view.other_cities_in_region")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="9" cy="9" r="5" fill="var(--green-fill)"/><rect x="16" y="4" width="10" height="10" rx="2" fill="var(--signal-fill)"/></svg>${htmlMsg("map-view.dc_store_hub")}</div>
    </div>`;
    const hl = (i, on) => { const c = $(`#map [data-city="${i}"] circle`); if (c) c.style.stroke = on ? 'var(--ink)' : ''; };
    $('#legend').querySelectorAll('.row[data-city]').forEach((r) => legendRow(r, `[data-city="${r.dataset.city}"]`, (on) => hl(r.dataset.city, on), () => cityTip(S.geo.cities.list[r.dataset.city])));
  }
  function cityTip(p) {
    const title = p.city ? `${p.city}, ${STATES[p.a][0]}` : msg("map-view.other_cities_in", { v0: STATES[p.a][0] });
    const topRows = p.top.map((t) => `<div class="r"><span>${esc(t.name || 'Account')}</span><span>${spendHtml(t.spend)} · ${num(t.orders)}</span></div>`).join('');
    const top = p.top.length ? `<h3>${htmlMsg("map-view.top_customers")}</h3>` + topRows : '';
    return `<b>${esc(title)}</b>
    ${p.approx && p.names.size ? `<div class="muted" style="font-size:var(--fs-sm)">${htmlMsg("map-view.placed_at_region_or_country_center", { v0: [...p.names].slice(0, 5).map(esc).join(' · '), v1: p.names.size > 5 ? ' …' : '' })}</div>` : ''}
    <div class="r"><span>${htmlMsg("map-view.customers")}</span><span>${num(p.n)}</span></div>
    <div class="r"><span>${htmlMsg("map-view.orders")}</span><span>${num(p.orders)}</span></div>
    <div class="r"><span>${htmlMsg("map-view.spend_2")}</span><span>${spendHtml(p.spend)}</span></div>
    ${top}`;
  }
  function productLegendHead(p) {
    const codes = [p.StockKeepingUnit && 'SKU ' + p.StockKeepingUnit, p.ProductCode && p.ProductCode !== p.StockKeepingUnit && p.ProductCode].filter(Boolean).join(' · ');
    const detail = p.StockKeepingUnit || p.ProductCode ? `<br>${esc(codes)}` : '';
    return `<div class="lt">${htmlMsg("map-view.product")}</div><div class="pnote"><b>${esc(p.Name)}</b>${detail}</div>`;
  }
  function productLegendRow([name, quantity, place], mx) {
    const attr = place ? ` data-state="${place}"` : '';
    return `<div class="lrow" role="listitem"${attr}><span>${esc(name)}</span><span class="num">${num(quantity)}</span><div class="bar"><i style="width:${Math.max(3, 100 * quantity / mx)}%;background:${RAMP[2]}"></i></div></div>`;
  }
  function productLegendBars(list, mx, what) {
    const rows = list.map((entry) => productLegendRow(entry, mx)).join('');
    return `<div role="list" aria-label="${esc(what)}">${rows}</div>`;
  }
  function productLocations(inv) {
    const locs = inv.locations, mx = Math.max(1, ...locs.map((l) => l.qty));
    const checked = inv.checked ? msg("extra.checked", { n: inv.checked }) : '';
    let html = `<div class="lt">${htmlMsg("map-view.locations", { v0: checked })}</div>`;
    if (!locs.length) return html + `<div class="empty">${htmlMsg("map-view.no_location_quantities")}</div>`;
    html += productLegendBars(locs.slice(0, 8).map((l) => [l.name, l.qty]), mx, msg("map-view.locations_2"));
    if (locs.length > 8) html += `<div class="pnote">${htmlMsg("map-view.more_locations", { v0: locs.length - 8 })}</div>`;
    return html;
  }
  function productUnmapped(pg) {
    if (!pg.unmapped.length) return '';
    const rows = pg.unmapped.slice(0, 5).map((l) => `<b>${esc(l.name)}</b> ${num(l.qty)}`).join(' · ');
    const more = pg.unmapped.length > 5 ? ' …' : '';
    return `<div class="pnote">${htmlMsg("map-view.not_on_the_map_no_coordinates_or_virtual", { v0: rows, v1: more })}</div>`;
  }
  function productGroups(inv) {
    if (!inv.groups?.length) return '';
    const list = [...inv.groups].sort((a, b) => b.qty - a.qty).map((g) => [g.name, g.qty]);
    return `<div class="lt">${htmlMsg("map-view.location_groups")}</div>` + productLegendBars(list, Math.max(1, ...inv.groups.map((g) => g.qty)), msg("map-view.location_groups"));
  }
  function productRegions(inv, m, mx) {
    let basis = inv.states.length ? '' : msg("map-view.by_location_region");
    if (inv.stateBasis) basis = ' · ' + esc(inv.stateBasis);
    const states = Object.entries(m).sort((a, b) => b[1] - a[1]);
    const quantities = states.length ? productLegendBars(states.slice(0, 8).map(([a, v]) => [STATES[a][0], v, a]), mx, msg("map-view.places")) : `<div class="empty">${htmlMsg("map-view.no_region_data")}</div>`;
    return `<div class="lt">${htmlMsg("map-view.regions", { v0: basis })}</div>` + quantities;
  }
  function productSource(inv) {
    const period = inv.source === 'Orders' ? ' · ' + (RANGE_LABEL[inv.range] || rangeText()) : msg("map-view.right_now");
    let html = `<div class="pnote">${htmlMsg("map-view.source")} <span class="pill">${esc(inv.source)}</span> · ${esc(inv.measure)}${period}</div>`;
    if (inv.tried.length) {
      const tried = inv.tried.map((t) => `${esc(t.source)}: ${esc(t.note)}`).join('<br>');
      html += `<div class="pnote">${tried}</div>`;
    }
    if (inv.source === 'Orders' && inv.available === false) html += `<div class="pnote">${na(msg("map-view.fulfillmentorderlineitem_orderitemsummary"))}</div>`;
    return html;
  }
  function renderProdLegend(pg, m, mx) {
    const el = $('#legend'), inv = S.prod.inv, head = productLegendHead(S.prod.p);
    const clear = `<button class="pclear" id="pclear">${htmlMsg("map-view.clear_product")}</button>`;
    if (!inv) {
      const status = S.prod.err ? `<div class="perr">${esc(S.prod.err)}</div>` : `<div class="empty">${htmlMsg("map-view.loading_inventory")}</div>`;
      el.innerHTML = head + status + clear;
      $('#pclear').onclick = clearProduct;
      return clearProduct;
    }
    const unplaced = pg.other ? `<div class="pnote">${htmlMsg("map-view.unplaced_2", { v0: num(pg.other) })}</div>` : '';
    const ramp = RAMP.map((c, i) => `<rect x="${i * 6.5}" y="5" width="6" height="8" fill="${c}"/>`).join('');
    el.innerHTML = head + productSource(inv) + productLocations(inv) + productUnmapped(pg) + productGroups(inv) + productRegions(inv, m, mx) + unplaced +
      `<div class="keyset"><div><svg width="26" height="18" aria-hidden="true">${ramp}</svg>${htmlMsg("map-view.region_quantity")}</div>
      <div><svg width="26" height="18" aria-hidden="true"><circle cx="13" cy="9" r="7" fill="${RAMP[3]}" fill-opacity=".16" stroke="${RAMP[3]}" stroke-width="1.5"/></svg>${htmlMsg("map-view.ring_location_qty")}</div></div>` + clear;
    $('#pclear').onclick = clearProduct;
    el.querySelectorAll('[data-state]').forEach((r) => legendRow(r, `[data-state="${r.dataset.state}"]`, (on) => highlightState(r.dataset.state, on), () => stateTip(r.dataset.state)));
  }

  // ---------- product search ----------
  let pqTimer = null, pqSeq = 0, pqList = [], pqAt = -1;
  function hideResults({ clear = false } = {}) {
    $('#pres').classList.add('hide');
    if (clear) { pqAt = -1; pqList = []; $('#pres').innerHTML = ''; }
  }
  function dismissSearch({ clear = false } = {}) {
    clearTimeout(pqTimer); pqTimer = null; pqSeq++;
    hideResults({ clear });
  }
  function renderResults(r) {
    const el = $('#pres'); pqList = r.list || []; pqAt = -1; el.classList.remove('hide');
    el.innerHTML = r.available === false ? `<div class="empty">${na('Product2')}</div>` : r.error ? `<div class="perr">${esc(r.error)}</div>`
      : pqList.length ? pqList.map((p, i) => `<button role="option" data-i="${i}"><b>${esc(p.Name)}</b><small>${esc([p.StockKeepingUnit && 'SKU ' + p.StockKeepingUnit, p.ProductCode !== p.StockKeepingUnit && p.ProductCode, p.Family].filter(Boolean).join(' · '))}</small></button>`).join('') : `<div class="empty">${htmlMsg("map-view.no_matching_products")}</div>`;
    el.querySelectorAll('button').forEach((b) => b.onmousedown = (e) => { e.preventDefault(); pickProduct(pqList[+b.dataset.i]); });
  }
  $('#pq').oninput = () => {
    dismissSearch({ clear: true });
    const q = $('#pq').value.trim();
    if (q.length < 2) return;
    const seq = pqSeq;
    pqTimer = setTimeout(async () => {
      try {
        const r = DEMO ? { available: true, list: DEMO_PRODUCTS.filter((p) => [p.Name, p.ProductCode, p.StockKeepingUnit].some((v) => v.toLowerCase().includes(q.toLowerCase()))) } : await j(`/api/products?q=${encodeURIComponent(q)}`);
        if (seq === pqSeq && q === $('#pq').value.trim() && document.activeElement === $('#pq')) renderResults(r);
      } catch (e) { if (seq === pqSeq && q === $('#pq').value.trim() && document.activeElement === $('#pq')) renderResults({ error: e.message }); }
    }, 220);
  };
  $('#pq').onkeydown = (e) => {
    const open = !$('#pres').classList.contains('hide'), btns = [...$('#pres').querySelectorAll('button')];
    if (e.key === 'Escape') { e.stopPropagation(); if (open) dismissSearch({ clear: true }); else if (S.prod) clearProduct(); else { dismissSearch({ clear: true }); $('#pq').blur(); } }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && open && btns.length) { e.preventDefault(); pqAt = (pqAt + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length; btns.forEach((b, i) => b.classList.toggle('on', i === pqAt)); btns[pqAt].scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && open && pqList.length) { e.preventDefault(); pickProduct(pqList[Math.max(0, pqAt)]); }
  };
  $('#pq').onfocus = () => { if ($('#pq').value.trim().length >= 2 && pqList.length) $('#pres').classList.remove('hide'); };
  $('#pq').onblur = () => dismissSearch();
  function pickProduct(p) {
    if (!p) return;
    dismissSearch({ clear: true }); $('#pq').value = p.Name; $('#pq').blur();
    S.focusKey = null; S.layer = 'inventory'; S.prod = { p, inv: null }; renderMap(); refreshInventory();
  }
  let inventoryRequest;
  function refreshInventory() {
    const selection = S.prod;
    if (!selection) return;
    const { p } = selection;
    const url = `/api/inventory?id=${encodeURIComponent(p.Id)}&range=${S.range}${scopeQuery({ store: S.store, channel: S.channel })}`;
    if (inventoryRequest?.selection === selection && inventoryRequest.url === url) return;
    const seq = ++S.invSeq;
    selection.inv = null;
    selection.err = null;
    if (!mapOnPage()) { inventoryRequest = null; return; }
    inventoryRequest = { selection, url };
    return loadInventory(selection, url, seq);
  }
  async function loadInventory(selection, url, seq) {
    const { p } = selection;
    if (S.geo) renderMap();
    try {
      const inv = DEMO ? demoInventory(p, S.range) : await j(url);
      if (seq !== S.invSeq || S.prod !== selection) return;
      selection.inv = inv;
    } catch (e) {
      if (seq !== S.invSeq || S.prod !== selection) return;
      inventoryRequest = null;
      selection.err = e.message;
    }
    if (S.geo) renderMap();
    S.agent?.contextChanged(); // the product's stock goes to Agentforce (index.html productFacts())
  }
  function clearProduct() { inventoryRequest = null; S.prod = null; S.invSeq++; dismissSearch({ clear: true }); $('#pq').value = ''; renderMap(); S.agent?.contextChanged(); }

  // ---------- map zoom & pan ----------
  // Zoom moves the viewBox, so it survives renderMap() re-renders. Markers and labels are scaled back by 1/zoom
  // so they keep their on-screen size and zooming in spreads crowded locations apart instead of just enlarging them.
  const MAP_W = WORLD_W, MAP_H = WORLD_H, MAX_ZOOM = 32;
  const world = { x: 0, y: 0, w: MAP_W };
  const regionBounds = { americas: [[-165, 65], [-35, -55]], europe: [[-15, 65], [40, 33]], apac: [[65, 55], [175, -45]] };
  const presetViews = new Map([['world', world], ...Object.entries(regionBounds).map(([key, points]) =>
    [key, fitWorld(points.map(([lon, lat]) => proj(lon, lat)), .02)])]);
  // A null preset awaits the first map payload. An empty preset is a manually positioned view.
  let view = { ...world }, panned = false, preset = null, viewportKey = null;
  let zoomTimer;
  const recluster = () => { clearTimeout(zoomTimer); zoomTimer = setTimeout(() => { if (S.data) { buildGeo(); renderMap(); } }, 100); };
  const zoomOf = () => MAP_W / view.w;

  function startMapSession(org) {
    requestedLocation = null;
    inventoryRequest = null;
    S.prod = null;
    S.invSeq++;
    S.focusKey = null;
    dismissSearch({ clear: true });
    $('#pq').value = '';
    viewportKey = org ? `omc.map-view.${org}` : null;
    preset = null;
    view = { ...world };
    panned = false;
    presetViews.delete('org');
    $('#mapPresets [data-region="org"]').classList.add('hide');
  }

  function initializeMapViewport() {
    const country = countryMapPreset(S.data.orgCountry), button = $('#mapPresets [data-region="org"]');
    if (country) presetViews.set('org', country.view);
    button.textContent = country?.label ?? '';
    button.classList.toggle('hide', !country);
    let saved;
    try { if (viewportKey) saved = JSON.parse(sessionStorage.getItem(viewportKey)); } catch { /* storage is optional */ }
    const choice = saved?.preset, manual = saved?.view;
    if (choice === '' && manual && [manual.x, manual.y, manual.w].every(Number.isFinite) && manual.w >= MAP_W / MAX_ZOOM && manual.w <= MAP_W) {
      preset = '';
      view = manual;
      return;
    }
    const initialPreset = country ? 'org' : 'fit';
    preset = choice === 'fit' || presetViews.has(choice) ? choice : initialPreset;
    if (presetViews.has(preset)) view = { ...presetViews.get(preset) };
  }

  function saveMapViewport() {
    if (!viewportKey) return;
    try { sessionStorage.setItem(viewportKey, JSON.stringify(preset === '' ? { preset, view } : { preset })); } catch { /* storage is optional */ }
  }

  function applyView() {
    const svg = $('#map'), z = zoomOf(), h = view.w * MAP_H / MAP_W;
    view.x = Math.max(0, Math.min(MAP_W - view.w, view.x)); view.y = Math.max(0, Math.min(MAP_H - h, view.y));
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${h}`);
    svg.querySelectorAll('.zs').forEach((g) => { const { x, y } = g.dataset; g.setAttribute('transform', z === 1 ? '' : `translate(${x},${y}) scale(${1 / z}) translate(${-x},${-y})`); });
    svg.querySelectorAll('.pkt').forEach((c) => c.setAttribute('r', c.dataset.r / z));
    $('#mapPresets').querySelectorAll('button').forEach((b) => pressed(b, b.dataset.region === preset));
    $('#zoom [data-z="in"]').disabled = z >= MAX_ZOOM; $('#zoom [data-z="out"]').disabled = z <= 1;
    $('#zoom [data-z="reset"]').disabled = preset === null || preset === 'fit';
  }
  // Map a screen point to map units (the SVG letterboxes, so use its CTM rather than the element rect).
  function mapPoint(cx, cy) { const m = $('#map').getScreenCTM().inverse(); return { x: m.a * cx + m.c * cy + m.e, y: m.b * cx + m.d * cy + m.f }; }
  function zoomBy(f, at) {
    if (preset === null) return;
    const nw = Math.max(MAP_W / MAX_ZOOM, Math.min(MAP_W, view.w / f));
    if (nw === view.w) return;
    const h = view.w * MAP_H / MAP_W, p = at || { x: view.x + view.w / 2, y: view.y + h / 2 }, k = nw / view.w;
    view = { x: p.x - (p.x - view.x) * k, y: p.y - (p.y - view.y) * k, w: nw };
    preset = ''; hideTip(); applyView(); saveMapViewport(); recluster();
  }
  // Full screen: the map panel (with its legend) via the Fullscreen API; browsers without it get a fixed overlay (.maxi).
  const mapZone = () => $('#mapwrap').closest('.zone');
  const isFull = () => document.fullscreenElement === mapZone() || mapZone().classList.contains('maxi');
  let fullscreenRequest = null, fullscreenScroll = null;
  function restoreFullscreenScroll() {
    const saved = fullscreenScroll; fullscreenScroll = null;
    if (saved && mapOnPage()) requestAnimationFrame(() => window.scrollTo(saved.x, saved.y));
  }
  function exitMapFullscreen() {
    fullscreenRequest = null;
    const zone = mapZone();
    if (document.fullscreenElement === zone) document.exitFullscreen().catch(() => {});
    if (zone.classList.contains('maxi')) { zone.classList.remove('maxi'); syncFull(); restoreFullscreenScroll(); }
  }
  function toggleFull() {
    if (fullscreenRequest || isFull()) { exitMapFullscreen(); return; }
    const zone = mapZone();
    fullscreenScroll = { x: window.scrollX, y: window.scrollY };
    const fallback = () => {
      if (fullscreenRequest !== fallback || document.fullscreenElement) return;
      zone.classList.add('maxi');
      syncFull();
    };
    fullscreenRequest = fallback;
    if (zone.requestFullscreen) {
      // Some embeds never settle the promise, so fall back to filling the window if nothing happens.
      zone.requestFullscreen().catch(fallback);
      setTimeout(fallback, 400);
    } else fallback();
  }
  function syncFull() {
    if (document.fullscreenElement) mapZone().classList.remove('maxi');
    const b = $('#zoom [data-z="full"]'), on = isFull();
    b.setAttribute('aria-pressed', on); b.title = on ? msg("map-view.exit_full_screen_f_esc") : msg("map-view.full_screen_f"); hideTip(); recluster();
  }
  document.addEventListener('fullscreenchange', () => {
    const active = document.fullscreenElement;
    if (active === mapZone() && !fullscreenRequest) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (!active) { fullscreenRequest = null; restoreFullscreenScroll(); }
    syncFull();
  });
  function resetZoom() {
    if (preset === null) return;
    preset = 'fit'; buildGeo(); hideTip(); saveMapViewport(); renderMap();
  }
  let mapDrag = null;
  function startMapDrag(e) {
    if (e.button !== 0 || preset === null) return;
    const svg = $('#map');
    mapDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, s: svg.getScreenCTM().a };
    panned = false;
  }
  function moveMapDrag(e) {
    if (!mapDrag || e.pointerId !== mapDrag.id) return;
    const dx = e.clientX - mapDrag.sx, dy = e.clientY - mapDrag.sy;
    if (!panned && Math.hypot(dx, dy) < 4) return;
    if (!panned) { panned = true; $('#map').setPointerCapture(e.pointerId); $('#map').classList.add('panning'); hideTip(); }
    preset = ''; view.x = mapDrag.vx - dx / mapDrag.s; view.y = mapDrag.vy - dy / mapDrag.s; applyView();
  }
  function endMapDrag() {
    if (mapDrag && panned) saveMapViewport();
    mapDrag = null; $('#map').classList.remove('panning'); recluster();
  }
  function selectMapPreset(e) {
    const key = e.target.closest('[data-region]')?.dataset.region;
    if (preset === null) return;
    if (key === 'fit') return resetZoom();
    const next = presetViews.get(key);
    if (!next) return;
    view = { ...next }; preset = key; hideTip(); applyView(); saveMapViewport(); recluster();
  }
  function mapZoomAction(e) {
    const z = e.target.closest('button')?.dataset.z;
    if (z === 'full') toggleFull();
    else if (z === 'reset') resetZoom();
    else if (z) zoomBy(z === 'in' ? 2 : 0.5);
  }
  function initMapInteractions() {
    const svg = $('#map');
    svg.addEventListener('wheel', (e) => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025)), mapPoint(e.clientX, e.clientY)); }, { passive: false });
    svg.addEventListener('dblclick', (e) => { if (!e.target.closest('[data-node]')) zoomBy(e.shiftKey ? 0.5 : 2, mapPoint(e.clientX, e.clientY)); });
    svg.addEventListener('pointerdown', startMapDrag);
    svg.addEventListener('pointermove', moveMapDrag);
    svg.addEventListener('pointerup', endMapDrag); svg.addEventListener('pointercancel', endMapDrag);
    // A drag that ends on a location must not also focus it.
    svg.addEventListener('click', (e) => { if (panned) { e.stopPropagation(); panned = false; } }, true);
    $('#mapPresets').onclick = selectMapPreset;
    new ResizeObserver(recluster).observe($('#mapwrap'));
    $('#zoom').onclick = mapZoomAction;
  }
  initMapInteractions();

  function highlightState(a, on) { const c = $(`#map [data-state="${a}"] circle`); if (c) c.style.stroke = on ? 'var(--ink)' : ''; }

  function stateProductTip(a) {
    if (!S.prod?.inv) return '';
    const quantity = prodGeo().by[a] || 0;
    return `<div class="r"><span>${esc(S.prod.inv.measure)}</span><span>${num(quantity)}</span></div><div class="muted" style="font-size:var(--fs-sm)">${esc(S.prod.p.Name)} · ${esc(S.prod.inv.source)}</div><h3>${htmlMsg("map-view.operations")}</h3>`;
  }
  function stateCustomerTip(a) {
    if (!S.data.customers?.data) return '';
    const count = S.geo.customers.by[a] || 0, info = S.geo.custInfo[a];
    const spend = info ? ' · ' + spendHtml(info.spend) : '';
    return `<div class="r"><span>${htmlMsg("map-view.customers")}</span><span>${num(count)}${spend}</span></div>`;
  }
  function topCaseValue(values) {
    return Object.entries(values || {}).sort((x, y) => y[1] - x[1])[0]?.[0];
  }
  function stateCaseTip(a) {
    if (S.data.objects.Case === false) return '';
    const count = S.geo.cases.by[a] || 0, info = S.geo.caseInfo[a];
    const detail = info ? msg("extra.openClosed", { open: num(info.open), closed: num(info.closed) }) : '';
    let html = `<div class="r"><span>Cases</span><span>${num(count)}${detail}</span></div>`;
    const origin = topCaseValue(info?.origin), type = topCaseValue(info?.type);
    if (origin || type) html += `<div class="r"><span>${htmlMsg("map-view.top_origin_type")}</span><span>${esc(origin || '—')} · ${esc(type || '—')}</span></div>`;
    return html;
  }
  function stateServersTip(a) {
    const servers = S.geo.flows.filter((x) => x.a === a).sort((x, y) => y.n - x.n).slice(0, 4);
    if (!servers.length) return '';
    const rows = servers.map((s) => `<div class="r"><span>${esc(s.c.label)}</span><span>${num(s.n)}</span></div>`).join('');
    return `<h3>${htmlMsg("map-view.served_by")}</h3>` + rows;
  }
  function stateTip(a) {
    const demand = S.geo.demand.by[a] || 0, total = Object.values(S.geo.demand.by).reduce((s, value) => s + value, 0);
    const share = total ? ' · ' + pct(demand / total) : '';
    const fulfillment = S.geo.fulfill.by[a] || 0, risk = S.geo.risk.by[a] || 0;
    const color = risk ? 'color:var(--amber-ink)' : '';
    return `<b>${esc(STATES[a][0])}</b>
    ${stateProductTip(a)}
    <div class="r"><span>${htmlMsg("map-view.delivery_groups_2")}</span><span>${num(demand)}${share}</span></div>
    <div class="r"><span>${htmlMsg("map-view.fulfillment_orders")}</span><span>${num(fulfillment)}</span></div>
    ${stateCustomerTip(a)}
    <div class="r"><span>${htmlMsg("map-view.open_exceptions")}</span><span style="${color}">${num(risk)}</span></div>
    ${stateCaseTip(a)}${stateServersTip(a)}`;
  }
  function nodeInventoryDetails(item) {
    const fields = [
      ['onHand', msg("map-view.on_hand")],
      ['reserved', msg("map-view.reserved")],
      ['ato', msg("map-view.available_to_order")],
      ['inTransit', msg("map-view.in_transit")],
    ];
    return fields.map(([key, label]) => `<div class="r"><span>${label}</span><span>${num(item[key])}</span></div>`).join('');
  }
  function nodeProductTip(c) {
    const product = S.prod;
    if (!product?.inv) return '';
    const { measure, source } = product.inv;
    const heading = `<h3>${esc(product.p.Name)}</h3>`;
    const stock = prodGeo().cq[c.key];
    if (!stock) return heading + `<div class="r"><span>${esc(measure)}</span><span>0</span></div>`;
    const items = stock.items;
    const rows = items.map((item) => {
      const label = items.length > 1 ? item.name : measure;
      return `<div class="r"><span>${esc(label)}</span><span>${num(item.qty)}</span></div>`;
    }).join('');
    const details = source === 'Omnichannel Inventory' && items.length === 1 ? nodeInventoryDetails(items[0]) : '';
    return heading + rows + details;
  }
  function nodeLocationTip(items) {
    if (items.length > 1) {
      const names = items.slice(0, 5).map((item) => esc(item.name)).join(' · ');
      return names + (items.length > 5 ? ' …' : '');
    }
    const { type, city, state } = items[0];
    const place = city ? ` · ${esc(city)}, ${esc(state || '')}` : '';
    return esc(type || msg("map-view.location")) + place;
  }
  function nodeCapacityTip(c) {
    if (c.load == null) return '';
    const color = c.load > .85 ? 'color:var(--amber-ink)' : '';
    return `<div class="r"><span>${htmlMsg("map-view.capacity_used_2")}</span><span style="${color}">${pct(c.load)} (${num(c.used)}/${num(c.cap)})</span></div>`;
  }
  function nodeRoutesTip(out) {
    const top = Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, 4);
    if (!top.length) return '';
    const rows = top.map(([a, n]) => `<div class="r"><span>${esc(STATES[a][0])}</span><span>${num(n)}</span></div>`).join('');
    return `<h3>${htmlMsg("map-view.ships_to")}</h3>` + rows;
  }
  function nodeTip(c) {
    const product = nodeProductTip(c);
    const operations = product ? `<h3>${htmlMsg("map-view.operations")}</h3>` : '';
    return `<b>${esc(c.label)}</b>
    <div class="muted" style="font-size:var(--fs-sm)">${nodeLocationTip(c.items)}</div>
    ${product}${operations}<div class="r"><span>${htmlMsg("map-view.open_fos_2")}</span><span>${num(c.open)}</span></div>
    <div class="r"><span>${htmlMsg("map-view.routed", { v5: rangeText() })}</span><span>${num(c.shipped)}</span></div>
    ${nodeCapacityTip(c)}
    ${nodeRoutesTip(c.out)}`;
  }
  function renderFocus(c) {
    const el = $('#focus');
    if (!c) return el.classList.add('hide');
    el.classList.remove('hide');
    el.innerHTML = `<button class="x" aria-label="${htmlMsg("map-view.clear_focus")}">✕</button>${nodeTip(c)}${c.items.length > 1 ? `<h3>${htmlMsg("map-view.locations_2")}</h3>${c.items.slice(0, 8).map((l) => `<div class="r"><span>${esc(l.name)}</span><span>${htmlMsg("map-view.open", { v1: num(l.openFOs) })}</span></div>`).join('')}` : ''}`;
    el.querySelector('.x').onclick = () => { S.focusKey = null; renderMap(); };
  }
  function showTip(e, html) {
    const t = $('#tip'), w = $('#mapwrap').getBoundingClientRect();
    t.innerHTML = html; t.classList.remove('hide');
    const x = e.clientX - w.left, y = e.clientY - w.top, tw = t.offsetWidth, th = t.offsetHeight;
    t.style.left = `${x + 16 + tw > w.width ? x - tw - 12 : x + 16}px`;
    t.style.top = `${Math.max(6, Math.min(y - 10, w.height - th - 6))}px`;
  }
  function hideTip() { $('#tip').classList.add('hide'); }

  function renderExceptions() { keepFocus(paintExceptions); }
  function paintExceptions() {
    const list = rows(S.data.exceptions);
    const cats = ['All', ...new Set(list.map((e) => e.Category || msg("map-view.uncategorized")))];
    if (!cats.includes(S.exFilter)) S.exFilter = 'All';
    $('#exTabs').innerHTML = cats.map((c) => `<button class="chip ${c === S.exFilter ? 'on' : ''}" data-c="${esc(c)}" aria-pressed="${c === S.exFilter}">${esc(c)} ${c === 'All' ? list.length : list.filter((e) => (e.Category || msg("map-view.uncategorized")) === c).length}</button>`).join('');
    $('#exTabs').querySelectorAll('button').forEach((b) => b.onclick = () => { S.exFilter = b.dataset.c; renderExceptions(); S.agent?.contextChanged(); });
    const shown = list.filter((e) => S.exFilter === 'All' || (e.Category || msg("map-view.uncategorized")) === S.exFilter);
    $('#exSub').textContent = S.data.objects.ProcessException ? msg("extra.exSummary", { n: list.length, plus: list.length === 100 ? "+" : "", range: rangeText() }) : msg("map-view.processexception_not_in_this_org");
    $('#exList').innerHTML = perr(S.data.exceptions) + (shown.length ? shown.map((e) => `
    <div class="item" data-id="${esc(e.Id || '')}"${e.Id ? ' role="button" tabindex="0"' : ''}>
      <i class="edge ${esc(e.Severity)}"></i>
      <span class="sev ${esc(e.Severity)}">${esc(e.Severity || e.Priority || '—')}</span>
      <div style="min-width:0"><div class="t">${esc(e.Category || msg("map-view.exception"))} · <span class="record-link">${esc(e.OrderSummary?.OrderNumber || e.AttachedTo?.Name || e.ProcessExceptionNumber || '')}</span></div><div class="s">${esc(e.Message || e.Description || '')}</div></div>
      <div style="text-align:right"><span class="pill">${esc(e.Status)}</span><div class="muted" style="font-size:var(--fs-sm);margin-top:var(--sp-2)">${ago(e.CreatedDate)}</div></div>
    </div>`).join('') : `<div class="empty">${htmlMsg("map-view.no_open_exceptions")}</div>`);
    $('#exList').querySelectorAll('.item').forEach((el) => el.onclick = () => el.dataset.id && openRecord('ProcessException', el.dataset.id));
  }

  // Lifecycle is ordinal: in-flight stages step one blue ramp (validated --ordinal on the panel surface); done/cancelled keep the reserved status hues and are always text-labelled.
  const COLORS = { Draft:'var(--st1)', Created:'var(--st1)', Approved:'var(--st2)', 'Waiting to Fulfill':'var(--st2)', Allocated:'var(--st2)', Assigned:'var(--st2)', Pickpack:'var(--st3)', Fulfilling:'var(--st3)', 'Partially Fulfilled':'var(--st3)', Shipped:'var(--st4)', Fulfilled:'var(--st-done)', Delivered:'var(--st-done)', Closed:'var(--st-done)', Cancelled:'var(--st-fail)', Canceled:'var(--st-fail)', Rejected:'var(--st-fail)',
    Submitted:'var(--st2)', 'Pending Exchange':'var(--st3)', Received:'var(--st4)', Exception:'var(--st-warn)', New:'var(--st1)', Triaged:'var(--st2)', Paused:'var(--st3)', Resolved:'var(--st-done)', 'In Transit':'var(--st3)', 'Out for Delivery':'var(--st4)' };
  const FALLBACK = ['var(--st-o1)','var(--st-o2)','var(--st-o3)'];
  const statusColor = (k, i = 0) => COLORS[k] || FALLBACK[i % FALLBACK.length];
  function stackBar(id, title, list) {
    const sorted = (Array.isArray(list) ? list : []).map((r) => ({ ...r, n: Math.max(0, Number(r.n) || 0) })).sort((a, b) => b.n - a.n), total = sorted.reduce((s, r) => s + r.n, 0);
    return `<div><h3><span>${title}</span><b>${num(total)}</b></h3>
    <div class="stack">${sorted.length ? sorted.map((r, i) => `<i class="${r.n ? '' : 'zero'}" role="img" data-status-index="${i}" style="flex:${r.n} 1 0;background:${statusColor(r.key, i)}" title="${esc(r.key)}: ${num(r.n)} (${pct(total ? r.n / total : 0)})" aria-label="${esc(r.key)}: ${num(r.n)} (${pct(total ? r.n / total : 0)})"></i>`).join('') : '<i style="flex:1;background:var(--raise)"></i>'}</div>
    <div class="keys">${sorted.length ? sorted.map((r, i) => `<span id="sb-${esc(encodeURIComponent(id))}-key-${esc(encodeURIComponent(r.key))}" tabindex="0" role="img" data-status-index="${i}" aria-label="${esc(r.key)}: ${num(r.n)} (${pct(total ? r.n / total : 0)})"><s style="background:${statusColor(r.key, i)}"></s>${esc(r.key)}<b>${num(r.n)}</b> <span class="muted">${pct(total ? r.n / total : 0)}</span></span>`).join('') : `<span class="muted">${htmlMsg("map-view.no_records_in_range")}</span>`}</div></div>`;
  }
  function renderBoard() {
    const b = S.data.statusBoard.ok ? S.data.statusBoard.data : { orders: [], fulfillment: [] };
    $('#sbSub').textContent = rangeText();
    $('#board').innerHTML = perr(S.data.statusBoard) + `<div class="sb">${stackBar('orders', msg("map-view.order_summaries_by_status"), b.orders)}${stackBar('fulfillment', msg("map-view.fulfillment_orders_by_status"), b.fulfillment)}</div>`;
    wireStackLegends($('#board'));
  }

  // One panel, four streams: each tab is its own object, same range, newest activity first. Rows open the parent order.
  const place = (name, city, st) => esc([name, [city, st].filter(Boolean).join(', ')].filter(Boolean).join(' · '));
  const pill = (st, i) => `<span class="pill"><s style="background:${statusColor(st, i)}"></s>${esc(st || '')}</span>`;
  const shortDate = (d) => d ? new Date(d).toLocaleDateString(locale(), { month: 'short', day: 'numeric' }) : '';
  const STREAMS = localized({
    orders: { label: "@i18n:page.orders_2", key: 'stream', obj: 'OrderSummary', noun: "@i18n:display.order_summaries", num: 4,
      head: ["@i18n:drawers.order", "@i18n:drawers.status", "@i18n:map-view.customer", "@i18n:drawers.channel", "@i18n:drawers.total"],
      cells: (o, i) => [`<b class="record-link">${esc(o.OrderNumber)}</b>`, pill(o.Status, i), esc(o.Account?.Name || ''), `<span class="muted">${esc(o.SalesChannel?.SalesChannelName || '')}</span>`, money(o.GrandTotalAmount, o.CurrencyIsoCode)] },
    fo: { label: "@i18n:page.fulfillment_2", key: 'foStream', obj: 'FulfillmentOrder', noun: "@i18n:display.fulfillment_orders",
      head: ["@i18n:display.fulfillment_order", "@i18n:drawers.status", "@i18n:drawers.from", "@i18n:drawers.ship_to", "@i18n:drawers.order"],
      cells: (r, i) => [`<b class="record-link">${esc(r.FulfillmentOrderNumber)}</b>`, pill(r.Status, i), esc(r.FulfilledFromLocation?.Name || ''), `<span class="muted">${place(r.FulfilledToName, r.FulfilledToCity, r.FulfilledToState)}</span>`, esc(r.OrderSummary?.OrderNumber || '')] },
    sh: { label: "@i18n:drawers.shipments", key: 'shStream', obj: 'Shipment', noun: "@i18n:drawers.shipments",
      head: ["@i18n:display.shipment", "@i18n:drawers.status", "@i18n:display.carrier_tracking", "@i18n:drawers.ship_to", "@i18n:drawers.delivery"],
      cells: (r, i) => {
        const tracking = r.TrackingNumber ? ` <span class="muted mono">${esc(r.TrackingNumber)}</span>` : '';
        let delivery = '';
        if (r.ActualDeliveryDate) delivery = msg("extra.delivered", { date: shortDate(r.ActualDeliveryDate) });
        else if (r.ExpectedDeliveryDate) delivery = `<span class="muted">${htmlMsg("extra.eta", { date: shortDate(r.ExpectedDeliveryDate) })}</span>`;
        return [`<b class="record-link">${esc(r.ShipmentNumber)}</b>`, pill(r.Status, i), esc(r.Provider || '') + tracking, `<span class="muted">${place(r.ShipToName, r.ShipToCity, r.ShipToState)}</span>`, delivery];
      } },
    ro: { label: "@i18n:page.returns", key: 'roStream', obj: 'ReturnOrder', noun: "@i18n:display.return_orders", num: 4,
      head: ["@i18n:map-view.return", "@i18n:drawers.status", "@i18n:map-view.customer", "@i18n:drawers.order", "@i18n:drawers.value"],
      cells: (r, i) => [`<b class="record-link">${esc(r.ReturnOrderNumber)}</b>`, pill(r.Status, i), esc(r.Account?.Name || ''), esc(r.OrderSummary?.OrderNumber || ''), money(r.GrandTotalAmount, r.CurrencyIsoCode)] },
    cs: { label: "@i18n:common.cases", key: 'caseStream', obj: 'Case', noun: "@i18n:common.cases",
      head: ["@i18n:common.case", "@i18n:drawers.status", "@i18n:drawers.subject", "@i18n:display.type_origin", "@i18n:drawers.order"],
      cells: (r, i) => [`<b class="record-link">${esc(r.CaseNumber)}</b>${r.Priority === 'High' ? ' <span class="muted">· High</span>' : ''}`, pill(r.Status, i), esc(r.Subject || ''), `<span class="muted">${esc([r.Type, r.Origin].filter(Boolean).join(' · '))}</span>`, esc(r.OrderSummary?.OrderNumber || '')] },
  });
  const pageStream = { orders: 'orders', 'fulfillment-orders': 'fo' };
  function renderStream() { keepFocus(paintStream); }
  function paintStream() {
    const tab = pageStream[S.page] ?? S.streamTab;
    const first = S.seen.size === 0, cfg = STREAMS[tab], p = S.data[cfg.key], list = rows(p);
    $('#stSub').textContent = msg("map-view.updated_newest_first", { v0: rangeText() });
    $('#stTabs').innerHTML = Object.entries(STREAMS).map(([k, c]) => `<button class="chip ${k === S.streamTab ? 'on' : ''}" data-t="${k}" aria-pressed="${k === S.streamTab}">${c.label} ${rows(S.data[c.key]).length}${rows(S.data[c.key]).length === 50 ? '+' : ''}</button>`).join('');
    $('#stTabs').querySelectorAll('button').forEach((b) => b.onclick = () => { S.streamTab = b.dataset.t; renderStream(); });
    const fresh = new Set();
    for (const c of Object.values(STREAMS)) for (const r of rows(S.data[c.key])) { const key = r.Id + r.LastModifiedDate; if (!first && !S.seen.has(key)) fresh.add(key); S.seen.add(key); }
    $('#stream').innerHTML = perr(p) + (list.length ? `<table><thead><tr>${cfg.head.map((h, i) => `<th class="${i === cfg.num ? 'num' : ''}">${h}</th>`).join('')}<th>${htmlMsg("map-view.updated")}</th></tr></thead><tbody>${list.map((r, i) => {
    const cells = cfg.cells(r, i);
    return `<tr class="${fresh.has(r.Id + r.LastModifiedDate) ? 'fresh' : ''}" ${r.Id ? `data-id="${esc(r.Id)}" tabindex="0"` : ''}>${cells.map((c, j) => `<td class="${j === cfg.num ? 'num' : ''}">${c}</td>`).join('')}<td class="muted">${ago(r.LastModifiedDate)}</td></tr>`;
  }).join('')}</tbody></table>` : `<div class="empty">${S.data.objects[cfg.obj] === false ? msg("map-view.is_not_available_in_this_org", { v0: cfg.obj }) : msg("map-view.no_updated", { v0: cfg.noun, v1: rangeText(), v2: S.data.streamNewest?.[cfg.obj] ? msg("map-view.the_newest_is_from", { v0: new Date(S.data.streamNewest[cfg.obj]).toLocaleDateString(locale()), v1: ago(S.data.streamNewest[cfg.obj]) }) : S.data.streamNewest && cfg.obj in S.data.streamNewest ? msg("map-view.this_org_has_none_yet") : '' })}</div>`);
    $('#stream').querySelectorAll('tbody tr[data-id]').forEach((tr) => tr.onclick = () => openAny(cfg.obj, tr.dataset.id));
  }

  return { render, perr, rows, renderMap, focusLocation, refreshInventory, clearProduct, startMapSession, zoomBy, mapZone, toggleFull, exitMapFullscreen, resetZoom, statusColor, stackBar, place, pill, shortDate };
}
