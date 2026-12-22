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
// Salesforce Order Management Operations Console — request meter (pure; no I/O except an optional BroadcastChannel and localStorage, both injected).
// Every HTTP call the console makes is recorded here: om-platform.js (inside Salesforce), om-browser.js (hosted) and server.mjs
// (local) call record(); the Limits view subscribes. The console's tabs are separate pages on one origin, so each call is also
// broadcast on a BroadcastChannel and kept in localStorage: the Limits tab then sees the Dashboard's calls the moment they happen.
// Nothing here reads or stores query text, record names or other row data: a path is cut at '?' and only the object name of a
// SOQL query is kept.

const WINDOW_MS = 60 * 60 * 1000, CAP = 2000, STORED = 600, SECONDS = 900, MINUTES = 60, RECENT = 50;
export const KINDS = ['apex', 'batch', 'graphql', 'ui-api', 'connect', 'action'];

// Which kind of call a path is. Paths are as the platform and hosted transports see them (relative to /services/data/vXX.X, or
// the full /services/... path inside Salesforce).
export function kindOf(path) {
  const p = String(path || '');
  if (/\/apexrest\/somservice\b/.test(p)) return 'action';
  if (/\/apexrest\/somconsole\/batch\b/.test(p)) return 'batch';
  if (/\/apexrest\/somconsole\b/.test(p)) return 'apex';
  if (/\/graphql\b/.test(p)) return 'graphql';
  if (/\/commerce\//.test(p)) return 'connect';
  return 'ui-api';
}

// 'rows=120/50000;queries=4/100;cpu=35;heap=2048/6000000;api=124/100000' → { rows: 120, rowsMax: 50000, queries: 4, ... }
export function parseLimitsHeader(value) {
  if (value && typeof value === 'object') return value;
  const out = {};
  for (const part of String(value || '').split(';')) {
    const m = part.trim().match(/^([A-Za-z]\w*)=(-?\d+(?:\.\d+)?)(?:\/(-?\d+(?:\.\d+)?))?$/);
    if (!m) continue;
    out[m[1]] = Number(m[2]);
    if (m[3] !== undefined) out[`${m[1]}Max`] = Number(m[3]);
  }
  return Object.keys(out).length ? out : null;
}

// Path without its query string; a SOQL query keeps only the object after FROM.
function cleanPath(raw) {
  const s = String(raw || ''), i = s.indexOf('?');
  const path = (i < 0 ? s : s.slice(0, i)).slice(0, 160);
  let object = null;
  if (i >= 0) {
    try { const q = new URLSearchParams(s.slice(i + 1)).get('q'); object = q && q.match(/\bFROM\s+(\w+)/i)?.[1] || null; } catch { /* odd query string: no object */ }
  }
  return { path, object };
}

const failed = (e) => e.status >= 400 || e.status === 0;

export function normalize(e, now = Date.now) {
  const { path, object } = cleanPath(e?.path);
  const n = {
    t: Number.isFinite(e?.t) ? e.t : now(),
    kind: KINDS.includes(e?.kind) ? e.kind : kindOf(e?.path),
    path, method: String(e?.method || 'GET').toUpperCase().slice(0, 8),
    ms: Math.max(0, Math.round(Number(e?.ms) || 0)),
    status: Number.isFinite(Number(e?.status)) ? Number(e.status) : 0,
    rows: Number.isFinite(e?.rows) ? e.rows : null,
    apex: parseLimitsHeader(e?.apex),
  };
  if (object || e?.object) n.object = object || String(e.object).slice(0, 80);
  if (e?.source) n.source = String(e.source).slice(0, 20);
  return n;
}

const UNATTRIBUTED = 'unattributed';
const isDiagnostic = (e) => e.source === 'service' || e.source === UNATTRIBUTED;
const keyOf = (e) => `${e.t}|${e.path}|${e.ms}|${e.source || ''}|${e.status}`;
// The time origin makes the high-resolution clock comparable across tabs.
const epochMicros = () => Math.floor((performance.timeOrigin + performance.now()) * 1000);
function compareKeys(a, b) {
  const first = keyOf(a), second = keyOf(b);
  return first < second ? -1 : Number(first > second);
}
const apexRows = (e) => e.apex?.rows ?? 0;
// Nearest-rank percentile of a sorted array.
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] : 0);

function ledgerExtremes(entries) {
  let heaviest = null, slowest = null;
  for (const entry of entries) {
    if (!slowest || entry.ms > slowest.ms) slowest = entry;
    if (apexRows(entry) > (heaviest ? apexRows(heaviest) : 0)) heaviest = entry;
  }
  return { heaviest, slowest };
}

function summarizeEntries(all, t0, excludeSource) {
  const counted = all.filter((e) => e.source !== UNATTRIBUTED && (!excludeSource || e.source !== excludeSource));
  const perSecond = Array.from({ length: SECONDS }, (_, i) => ({ t: Math.floor(t0 / 1000) * 1000 - (SECONDS - 1 - i) * 1000, n: 0, errors: 0, ms: 0, apexRows: 0 }));
  const perMinute = Array.from({ length: MINUTES }, (_, i) => ({ t: Math.floor(t0 / 60000) * 60000 - (MINUTES - 1 - i) * 60000, n: 0, errors: 0, ms: 0, apexRows: 0 }));
  const bump = (b, e) => { b.n++; b.ms += e.ms; b.apexRows += apexRows(e); if (failed(e)) b.errors++; };
  const byKind = {}, bySource = {};
  for (const e of counted) {
    const s = perSecond[Math.floor((e.t - perSecond[0].t) / 1000)], m = perMinute[Math.floor((e.t - perMinute[0].t) / 60000)];
    if (s) bump(s, e);
    if (m) bump(m, e);
    const k = (byKind[e.kind] ||= { n: 0, errors: 0, ms: 0 });
    k.n++; k.ms += e.ms; if (failed(e)) k.errors++;
    if (e.source) bySource[e.source] = (bySource[e.source] || 0) + 1;
  }
  const ms = counted.map((e) => e.ms).sort((a, b) => a - b);
  return {
    at: t0, entries: all.slice(-RECENT).reverse(), perSecond, perMinute, byKind, bySource,
    totals: { n: counted.length, errors: counted.filter(failed).length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), peakRows: Math.max(0, ...counted.map(apexRows)) },
    ...ledgerExtremes(all),
  };
}

function createMeterLog(now, compare) {
  let list = [];
  const seen = new Set();

  function replace(entries) {
    list = entries;
    seen.clear();
    for (const e of list) seen.add(keyOf(e));
  }

  function prune() {
    const from = now() - WINDOW_MS;
    if (list.length > CAP || list.some((entry) => entry.t < from)) {
      replace(list.filter((entry) => entry.t >= from).sort(compare).slice(-CAP));
    }
    return list;
  }

  return {
    add(entry) {
      const key = keyOf(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      list.push(entry);
      prune();
      return true;
    },
    prune,
    values: () => list,
    retainStored() {
      if (list.length > STORED) replace(list.sort(compare).slice(-STORED));
    },
    reset() { list = []; seen.clear(); },
  };
}

function meterStorage(storage, key, arrival, compare) {
  return {
    restore() {
      try {
        const entries = JSON.parse(storage?.getItem(key) ?? 'null');
        return Array.isArray(entries) ? entries : null;
      } catch { return null; }
    },
    save(entries) {
      try {
        if (!storage) return;
        const latest = entries.length > STORED ? entries.slice().sort(compare).slice(-STORED) : entries;
        storage.setItem(key, JSON.stringify(latest.map((entry) => ({ ...entry, arrival: arrival.get(entry) }))));
      } catch { /* storage full or blocked */ }
    },
    clear() {
      try { storage?.removeItem(key); } catch { /* nothing to clear */ }
    },
  };
}

function openMeterChannel(Channel, name, receive) {
  let channel = null;
  try {
    if (Channel) {
      channel = new Channel(name);
      channel.unref?.(); // An idle channel must not keep Node running.
      channel.onmessage = (message) => {
        const data = message?.data;
        if (data && typeof data === 'object') receive(data);
      };
    }
  } catch { channel = null; }
  return {
    send(entry) {
      try { channel?.postMessage(entry); } catch { /* channel closed */ }
    },
    close() {
      try { channel?.close(); } catch { /* already closed */ }
    },
  };
}

function notifySubscribers(subscribers, entry) {
  for (const subscriber of subscribers) {
    try { subscriber(entry); } catch { /* one bad subscriber must not stop the others */ }
  }
}

function createMeterHistory(now, compare, persistence, legacyEntries, restore) {
  const log = createMeterLog(now, compare);
  // Older tabs can continue writing to the shared key after the split.
  // Import both histories, keeping the split version of overlapping entries.
  const saved = persistence.restore() ?? [];
  for (const entry of [...saved, ...legacyEntries]) log.add(restore(entry));
  log.retainStored();
  return {
    add(entry) {
      if (!log.add(entry)) return false;
      persistence.save(log.values());
      return true;
    },
    entries: log.prune,
    reset() {
      log.reset();
      persistence.clear();
    },
  };
}

export function createMeter({ channel = 'som-meter', storageKey = 'som-meter', now = Date.now, arrivalNow = epochMicros, storage = globalThis.localStorage, bc = globalThis.BroadcastChannel } = {}) {
  // Keep arrival order across both histories when requests share a timestamp.
  const arrival = new WeakMap();
  const compare = (a, b) => a.t - b.t || arrival.get(a) - arrival.get(b) || compareKeys(a, b);
  const legacy = meterStorage(storage, storageKey, arrival, compare);
  const saved = (legacy.restore() ?? []).map((entry, index) => ({
    ...entry, source: entry?.source || UNATTRIBUTED, arrival: index,
  }));
  let nextArrival = saved.length;
  function remember(entry, receivedOrder) {
    const order = Number.isSafeInteger(receivedOrder) && receivedOrder >= 0 && receivedOrder < Number.MAX_SAFE_INTEGER ? receivedOrder : 0;
    arrival.set(entry, order);
    nextArrival = Math.max(nextArrival, order + 1);
    return entry;
  }

  const restore = (entry) => remember(normalize(entry, now), entry?.arrival);
  const consoleHistory = createMeterHistory(now, compare, meterStorage(storage, `${storageKey}:console`, arrival, compare), saved.filter((entry) => !isDiagnostic(entry)), restore);
  const diagnosticHistory = createMeterHistory(now, compare, meterStorage(storage, `${storageKey}:service`, arrival, compare), saved.filter(isDiagnostic), restore);
  const add = (entry, order) => (isDiagnostic(entry) ? diagnosticHistory : consoleHistory).add(remember(entry, order));
  const entries = () => [...consoleHistory.entries(), ...diagnosticHistory.entries()].sort(compare);
  const subscribers = new Set();

  const peer = openMeterChannel(bc, channel, (data) => {
    const entry = { ...normalize({ ...data, source: data.source || UNATTRIBUTED }, now), remote: true };
    if (add(entry, data.arrival)) notifySubscribers(subscribers, entry);
  });

  return {
    record(input) {
      const entry = normalize(input, now);
      const order = Math.max(nextArrival, arrivalNow());
      if (add(entry, order)) {
        peer.send({ ...entry, arrival: order });
        notifySubscribers(subscribers, entry);
      }
      return entry;
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    // Entries newer than `since` (ms), oldest first. server.mjs serves these at /api/meter.
    entries(since = 0) {
      return entries().filter((e) => e.t > since);
    },
    // Filtering the aggregates leaves the request ledger intact.
    snapshot({ excludeSource } = {}) {
      return summarizeEntries(entries(), now(), excludeSource);
    },
    reset() {
      consoleHistory.reset();
      diagnosticHistory.reset();
      legacy.clear();
    },
    close: peer.close,
  };
}
