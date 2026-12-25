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
// Where a customer's orders are, from their packages rather than the order's status (which many orgs leave at Approved).
// A package is a shipment, a fulfillment order with nothing shipped yet, or the lines no warehouse has been sent yet.
// Pure functions of the customer read (/api/service/customer/:id), so the Tracker page and the summary agree, and tests
// can run them without a page. `now` is a Date (tests pass one).
import { money0, asDate } from './ui.js';
import { t } from './i18n.js';
import { isTrackingLink } from './data/tracking-link.js';

const DAY = 864e5;
// The stages' keys; stageName() says one in the user's language.
export const STAGES = ['track.stage.placed', 'track.stage.allocated', 'track.stage.shipped', 'track.stage.inTransit', 'track.stage.delivered'];
export const stageName = (i) => t(STAGES[i]);
export const DELIVERED = 4;

// An order the org says is done, for orders with no fulfillment data to go by.
const FINISHED = /^(fulfilled|cancell?ed|closed|delivered|completed?|returned)$/i;
const gone = (f) => /^(CANCELLED|REJECTED)$/i.test(f.StatusCategory || '') || (!f.StatusCategory && /cancel|reject/i.test(f.Status || ''));
// Fulfilled with no shipment rows: the warehouse sent it, the org just has no tracking.
const sentNoTracking = (f) => /^CLOSED$/i.test(f.StatusCategory || '') || /fulfilled|shipped/i.test(f.Status || '');
const startOfDay = (d) => { const x = asDate(d); x.setHours(0, 0, 0, 0); return x; };

function shipStage(s, now) {
  if (s.ActualDeliveryDate || /deliver/i.test(s.Status || '')) return DELIVERED;
  if (/transit|out for/i.test(s.Status || '')) return 3;
  return s.CreatedDate && now - new Date(s.CreatedDate) < DAY ? 2 : 3;
}

// Days late, or 0: no delivery yet, and the date it was due (the shipment's, else the delivery group's latest estimate)
// was before today.
export function daysLate(p, o, now = new Date()) {
  if (p.done) return 0;
  const due = p.due || o.shipTo?.latest;
  if (!due) return 0;
  const d = Math.floor((startOfDay(now) - startOfDay(due)) / DAY);
  return d > 0 ? d : 0;
}

// Every package on an order, oldest first, each with a stage, whether it's done, and what's in it.
export function packagesOf(o, now = new Date()) {
  const fos = (o.fulfillmentOrders || []).filter((f) => !gone(f)), out = [];
  for (const f of fos) {
    const from = f.FulfilledFromLocation?.Name || null, ships = f.shipments || [];
    if (ships.length) for (const s of ships) {
      const stage = shipStage(s, now);
      out.push({ kind: 'shipment', id: s.Id, number: s.ShipmentNumber || null, fo: f, stage, done: stage === DELIVERED, from,
        carrier: s.Provider || null, tracking: s.TrackingNumber || null, url: s.TrackingUrl || null, status: s.Status || null,
        due: s.ExpectedDeliveryDate || null, delivered: s.ActualDeliveryDate || null, at: s.CreatedDate || null,
        items: s.items?.length ? s.items : ships.length === 1 ? f.items : s.items });
    } else {
      const sent = sentNoTracking(f);
      out.push({ kind: 'fo', id: f.Id, number: f.FulfillmentOrderNumber || null, fo: f, stage: sent ? 2 : 1, done: sent, noTracking: sent, from,
        status: f.Status || null, at: f.LastModifiedDate || f.CreatedDate || null, items: f.items });
    }
  }
  // Lines no fulfillment order has: what's ordered, less what's cancelled and what's routed.
  if (!FINISHED.test(o.Status || '') || fos.length) {
    const routed = new Map();
    for (const f of fos) for (const l of f.items || []) routed.set(l.id, (routed.get(l.id) || 0) + (Number(l.quantity) || 0));
    if (o.items) {
      const left = o.items.map((i) => ({ id: i.id, name: i.name, quantity: (Number(i.ordered) || 0) - (Number(i.canceled) || 0) - (routed.get(i.id) || 0) })).filter((i) => i.quantity > 0);
      if (left.length && fos.every((f) => f.items)) out.push({ kind: 'unrouted', id: `${o.Id}:unrouted`, stage: 0, done: false, items: left });
    } else if (!fos.length) out.push({ kind: 'unrouted', id: `${o.Id}:unrouted`, stage: 0, done: false, items: null });
  }
  return out;
}

// One order as the tracker sees it: its packages, the stage to draw, whether it's in flight, and its pill.
export function orderState(o, cases = [], now = new Date()) {
  const packages = packagesOf(o, now).map((p) => ({ ...p, late: daysLate(p, o, now) }));
  const open = packages.filter((p) => !p.done), exceptions = o.exceptions || [];
  const kases = cases.filter((c) => !c.IsClosed && c.order?.id === o.Id);
  const late = packages.filter((p) => p.late > 0);
  const stage = open.length ? Math.min(...open.map((p) => p.stage)) : packages.length ? Math.max(...packages.map((p) => p.stage)) : FINISHED.test(o.Status || '') ? DELIVERED : 0;
  const inFlight = open.length > 0 || exceptions.length > 0 || kases.length > 0;
  const pill = exceptions.length ? ['bad', t('track.pill.needsAction')] : late.length ? ['warn', t('track.pill.late')] : kases.length ? ['run', t('track.pill.caseOpen')]
    : !open.length ? ['ok', packages.some((p) => p.stage === DELIVERED) ? t('track.pill.delivered') : t('track.pill.sent')] : open.some((p) => p.stage >= 2) ? ['run', t('track.pill.onItsWay')] : ['', t('track.pill.beingPrepared')];
  // A split order in words. A box sent without tracking is done but not known to be delivered, so it counts as sent.
  const delivered = packages.filter((p) => p.stage === DELIVERED).length, done = packages.length - open.length;
  return { order: o, packages, stage, inFlight, pill, late, cases: kases, exceptions, delivered, done,
    split: packages.length > 1 ? (done === delivered ? t('track.splitDelivered', { done: String(done), total: String(packages.length) }) : t('track.splitSent', { done: String(done), total: String(packages.length) })) : null };
}

const when = (o) => o.OrderedDate || o.CreatedDate || '';
const newest = (a, b) => String(when(b.order)).localeCompare(String(when(a.order)));
// Which order fills the tracker: the one the agent picked, else a problem, a late one, a case, the newest in flight, the newest.
export function pickOrder(states, chosen = null) {
  if (!states.length) return null;
  const by = [...states].sort(newest);
  return by.find((s) => s.order.Id === chosen) || by.find((s) => s.exceptions.length) || by.find((s) => s.late.length)
    || by.find((s) => s.cases.length) || by.find((s) => s.inFlight) || by[0];
}

// An exception's reason in words. Some orgs' Message is a template ("[SKU:  - ]") or points at Description; then Description.
const empty = (m) => !String(m || '').replace(/\b[A-Za-z ]+:/g, '').replace(/[[\]\s\-–.,;:]/g, '');
const pointer = (m) => /description field contains/i.test(m || '');
export function reasonOf(g) {
  const m = g.message, d = g.description;
  if (!empty(m) && !pointer(m)) return m;
  return empty(d) ? null : d;
}
const SAY = { 'release reservation': 'track.failed.releaseReservation', payment: 'track.failed.payment', invoicing: 'track.failed.invoicing', fulfillment: 'track.failed.fulfillment' };
export const failed = (category) => {
  const k = String(category || '').trim().toLowerCase();
  return Object.hasOwn(SAY, k) ? t(SAY[k]) : category ? t('track.failed.category', { category }) : t('track.failed.something');
};

// Open cases with the same subject from the same owner, three or more, are one row ({ fold: true, cases }).
export function foldCases(cases) {
  const key = (c) => `${String(c.Subject || '').trim().toLowerCase()}|${c.Owner?.Name || ''}`, groups = new Map();
  for (const c of cases) groups.set(key(c), [...(groups.get(key(c)) || []), c]);
  const out = [], seen = new Set();
  for (const c of cases) {
    const k = key(c), g = groups.get(k);
    if (seen.has(k)) continue;
    if (g.length >= 3 && String(c.Subject || '').trim()) { seen.add(k); out.push({ fold: true, subject: c.Subject, owner: c.Owner?.Name || null, cases: g, oldest: g.map((x) => x.CreatedDate).filter(Boolean).sort()[0] || null }); }
    else out.push(c);
  }
  return out;
}

// A shipment's tracking page: the org's own link, else the carrier's public page for UPS, FedEx and USPS.
const CARRIERS = [[/\bups\b/i, 'https://www.ups.com/track?tracknum='], [/fedex/i, 'https://www.fedex.com/fedextrack/?trknbr='], [/usps|postal/i, 'https://tools.usps.com/go/TrackConfirmAction?tLabels=']];
export function trackingUrl(p) {
  if (isTrackingLink(p.url)) return p.url;
  const c = p.tracking && CARRIERS.find(([re]) => re.test(p.carrier || ''));
  return c ? c[1] + encodeURIComponent(p.tracking) : null;
}

// ---------- who they are: the customer page's About ----------
// How their spending has gone, under the spend-by-year bars: a peak and a fall since, or a steady figure. `marks` are the
// years whose bars carry their amount (the peak, the low, this year), so the words need no figures.
export function trend(ys) {
  if (ys.length < 2) return null;
  const now = ys[ys.length - 1], done = ys.slice(0, -1), peak = done.reduce((m, y) => (y.amount > m.amount ? y : m), done[0]);
  const after = done.filter((y) => y.year > peak.year), low = after.reduce((m, y) => (!m || y.amount < m.amount ? y : m), null);
  if (low && low.amount < peak.amount * 0.5) {
    const up = low !== done.at(-1) || now.amount > low.amount;
    return { say: (up ? t('track.trend.peakedUp', { peak: String(peak.year), low: String(low.year) }) : t('track.trend.peaked', { peak: String(peak.year), low: String(low.year) })), marks: [peak.year, low.year, now.year] };
  }
  const avg = done.reduce((n, y) => n + y.amount, 0) / done.length;
  return { say: t('track.trend.steady', { amount: money0(avg), year: String(done[0].year) }), marks: [peak.year, now.year] };
}
// Where they order, from the newest orders' sales channels: a badge, and how many of them for its tooltip.
export function usual(orders) {
  const n = new Map();
  for (const o of orders) { const k = o.SalesChannel?.SalesChannelName; if (k) n.set(k, (n.get(k) || 0) + 1); }
  const [name, k] = [...n].sort((a, b) => b[1] - a[1])[0] || [];
  if (!name) return null;
  if (k === orders.length) return [t('track.usual.through', { name }), orders.length === 1 ? t('track.usual.lastOrder') : t('track.usual.allLast', { n: orders.length })];
  return [t('track.usual.mostly', { name }), t('track.usual.someOfLast', { k, n: orders.length })];
}
// How they get in touch, from their conversations (cases aside: a case is opened by anyone).
const BY = { chat: 'track.by.chat', messaging: 'track.by.messaging', email: 'track.by.email', call: 'track.by.phone' };
export function contact(items) {
  const n = new Map();
  for (const x of items) if (BY[x.kind]) n.set(x.kind, (n.get(x.kind) || 0) + 1);
  const total = [...n.values()].reduce((a, b) => a + b, 0), ranked = [...n].sort((a, b) => b[1] - a[1]), [kind, k] = ranked[0] || [];
  if (!kind) return null;
  // No one channel leads: say them all.
  const convs = t('track.conversations', { n: total });
  if (ranked[1] && ranked[1][1] === k) { const all = ranked.map(([x]) => t(BY[x])); return t('track.contact.all', { channels: t('track.listAnd', { rest: all.slice(0, -1).join(', '), last: all.at(-1) }), conversations: convs }); }
  return k === total ? t('track.contact.always', { channel: t(BY[kind]), conversations: convs }) : t('track.contact.mostly', { channel: t(BY[kind]), k, conversations: convs });
}
