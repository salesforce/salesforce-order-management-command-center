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
// OM Service Console's agent: what the page takes out of a reply, and how a proposed change fills in an action's panel.
// The agent changes nothing itself: its actions are reads. It answers with [[som:go {…}]] (take the person to a screen) or
// [[som:fill {…}]] (open an action with its inputs filled in), or [[som:look {…}]] (a lookup the page runs: agent-look.js). The page checks each against its own screens and the order's
// own lines; then the panel's usual steps apply: Preview through om-actions.js, the customer's agreement, and Submit, which
// only the person clicks. Pure: no DOM and no network, so the tests run it in Node.

import { cleanAgentText } from '../shared/agent/agent-text.js';
import { isTrackingLink } from './data/tracking-link.js';
import { ID, hashOf, sameId } from './routes.js';
import { dueLines } from '../shared/data/om-rules.js';
import { ORDER_ACTIONS, RECORD_ACTIONS_NAMED } from './action-catalog.js';
import { t } from './i18n.js';
import { rowTaxLines } from './edit-tax.js';
import { addShip, SHIP_MAX, shipTitle, addressByRef, isAddressRef, useSaved } from './ship-tos.js';

// An address only by reference: one of the customer's, by the ref that names it, or null (ship-tos.js, where Edit's new
// ship-tos and their saved addresses are; it's there so the two modules don't import each other).
export { addressByRef };

const words = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const clip = (v, n = 80) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// i18n:agent-english begin (what the agent reads stays English; test/i18n-packs.test.mjs skips it)
// What each action is called on its button, and what it works on: the order, one of its fulfillment orders ('fo') or one
// of its return orders ('ro'). Finish a refund (settle) is only pointed to, never filled. Both lists come from
// action-catalog.js, in English: they go to the agent and the demo (fillLabel() below is the screen's word).
export const FILLS = Object.fromEntries(Object.entries(ORDER_ACTIONS).map(([k, x]) => [k, { label: x.label, scope: x.scope }]));
// The record pages' own actions (record-actions.js), filled in on the record's page: an exception's status, note or case, a
// fulfillment order's or return order's status, what a return still expects back, and an invoice's or credit memo's balance.
export const RECORD_FILLS = Object.fromEntries(Object.entries(RECORD_ACTIONS_NAMED).map(([k, x]) => [k, { ...x }]));
const NOUN = { ProcessException: 'exception', FulfillmentOrder: 'fulfillment order', ReturnOrder: 'return order', Invoice: 'invoice', CreditMemo: 'credit memo' };
// i18n:agent-english end
export const recordNoun = (obj) => NOUN[obj] || 'record';
// The same names for the screen, in the person's language (FILLS and NOUN stay English: they go to the agent and the demo).
const FILL_KEY = { edit: 'agentFill.label.edit', cancel: 'agentFill.label.cancel', adjust: 'agentFill.label.adjust', swap: 'agentFill.label.swap', return: 'agentFill.label.return', rma: 'agentFill.label.rma',
  exchange: 'agentFill.label.exchange', focreate: 'agentFill.label.focreate', receive: 'agentFill.label.receive', focancel: 'agentFill.label.focancel', fovoid: 'agentFill.label.fovoid',
  fomove: 'agentFill.label.fomove', fofulfil: 'agentFill.label.fofulfil', reship: 'agentFill.label.reship', credit: 'agentFill.label.credit', settle: 'agentFill.label.settle', pay: 'agentFill.label.pay' };
const RECORD_KEY = { exstatus: 'agentFill.recordLabel.exstatus', exnote: 'agentFill.recordLabel.exnote', excase: 'agentFill.recordLabel.excase', fostatus: 'agentFill.recordLabel.fostatus',
  rostatus: 'agentFill.recordLabel.rostatus', rocancel: 'agentFill.recordLabel.rocancel', roexpected: 'agentFill.recordLabel.roexpected', ronote: 'agentFill.recordLabel.ronote',
  collect: 'agentFill.recordLabel.collect', memorefund: 'agentFill.recordLabel.memorefund' };
const NOUN_KEY = { ProcessException: 'agentFill.noun.exception', FulfillmentOrder: 'agentFill.noun.fulfillmentOrder', ReturnOrder: 'agentFill.noun.returnOrder', Invoice: 'agentFill.noun.invoice', CreditMemo: 'agentFill.noun.creditMemo' };
export const fillLabel = (kind) => (Object.hasOwn(FILL_KEY, kind) ? t(FILL_KEY[kind]) : String(kind));
export const recordFillLabel = (kind) => (Object.hasOwn(RECORD_KEY, kind) ? t(RECORD_KEY[kind]) : String(kind));
export const recordNounText = (obj) => (Object.hasOwn(NOUN_KEY, obj) ? t(NOUN_KEY[obj]) : t('agentFill.noun.record'));
export const SCREENS = ['find', 'customer', 'orders', 'cases', 'exceptions', 'conversations', 'new', 'order', 'activity', 'timeline', 'record'];

// ---------- reading a reply ----------
// Each [[som:<kind> {json}]] comes out of the text and becomes an item. The JSON's end is found by counting braces outside
// strings, so a line list's own braces don't end it early. A malformed one is dropped and said so, never guessed at.
function cleanReplyLines(text) {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length - 1; index++) {
    let end = lines[index].length;
    while (end > 0 && (lines[index][end - 1] === ' ' || lines[index][end - 1] === '\t')) end--;
    lines[index] = lines[index].slice(0, end);
  }
  return lines.join('\n');
}

export function parseDirectives(text) {
  const src = String(text ?? ''), items = [];
  let out = '', at = 0, pos = 0;
  for (let start; (start = src.indexOf('[[som:', pos)) >= 0;) {
    pos = start + 6;
    const kind = src.slice(pos).match(/^(go|fill|look)\b/)?.[1];
    if (!kind) continue;
    let from = pos + kind.length;
    while (/\s/.test(src[from] || '')) from++;
    if (src[from] !== '{') continue;
    let depth = 0, str = false, esc = false, end = -1;
    for (let i = from; i < src.length; i++) {
      const ch = src[i];
      if (str) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') str = false; continue; }
      if (ch === '"') str = true; else if (ch === '{') depth++; else if (ch === '}' && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) continue;
    let close = end;
    while (/\s/.test(src[close] || '')) close++;
    if (src.slice(close, close + 2) !== ']]') continue;
    out += src.slice(at, start); at = pos = close + 2;
    let spec = null; try { spec = JSON.parse(src.slice(from, end)); } catch {}
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { items.push({ kind: 'bad', label: t('agentFill.badStep') }); continue; }
    items.push({ kind, spec, label: labelOf(kind, spec) });
  }
  out += src.slice(at);
  return { text: cleanReplyLines(out).replace(/\n{3,}/g, '\n\n').trim(), items };
}
function labelOf(kind, spec) {
  if (kind === 'fill') return FILLS[spec.action] ? t('agentFill.fillIn', { action: fillLabel(spec.action) }) : RECORD_FILLS[spec.action] ? t('agentFill.fillInOn', { action: recordFillLabel(spec.action), noun: recordNounText(RECORD_FILLS[spec.action].obj) }) : t('agentFill.fillInChange');
  if (kind === 'look') return spec.what === 'products' ? t('agentFill.lookUp', { q: clip(spec.q, 40) }) : spec.what === 'stock' ? t('agentFill.checkStock') : spec.what === 'delivery' ? t('agentFill.checkArrival')
    : spec.what === 'pickup' ? t('agentFill.findPickup') : spec.what === 'suggest' ? t('agentFill.suggest') : spec.what === 'routing' ? t('agentFill.whyRouted') : t('agentFill.lookItUp');
  const go = { find: 'agentFill.go.find', customer: 'agentFill.go.customer', orders: 'agentFill.go.orders', cases: 'agentFill.go.cases', exceptions: 'agentFill.go.exceptions',
    conversations: 'agentFill.go.conversations', new: 'agentFill.go.new', order: 'agentFill.go.order', activity: 'agentFill.go.activity', timeline: 'agentFill.go.timeline', record: 'agentFill.go.record' };
  return Object.hasOwn(go, spec.to) ? t(go[spec.to]) : t('agentFill.go.there');
}

// ---------- navigation ----------
// The screen a go names, as the page's own route (app.js). acc: the customer the page has open; the agent can name another
// with `customer`. An order whose customer isn't known comes back as { order, view } for the page to look up.
export function goHash(spec, acc, records = new Set()) {
  const to = spec?.to, cust = ID.test(spec?.customer || '') ? spec.customer : acc;
  if (!SCREENS.includes(to)) return { error: t('agentFill.notScreen', { to: clip(to, 30) }) };
  if (to === 'find') return { hash: '#/' };
  if (to === 'customer') { const id = ID.test(spec.id || '') ? spec.id : cust; return id ? { hash: hashOf.customer(id) } : { error: t('agentFill.whichCustomer') }; }
  if (['order', 'activity', 'timeline'].includes(to) || (to === 'record' && spec.object === 'OrderSummary')) {
    if (!ID.test(spec.id || '')) return { error: t('agentFill.noOrder') };
    const view = to === 'activity' || to === 'timeline' ? to : 'details';
    return cust ? { hash: hashOf.order(cust, spec.id, view) } : { order: spec.id, view };
  }
  if (!cust) return { error: t('agentFill.findFirst') };
  if (to === 'record') {
    if (!records.has(spec.object)) return { error: t('agentFill.noRecords', { object: clip(spec.object, 40) || t('agentFill.those') }) };
    if (!ID.test(spec.id || '')) return { error: t('agentFill.noRecord') };
    return { hash: hashOf.record(cust, spec.object, spec.id) };
  }
  return { hash: hashOf.tab(cust, to) };
}

// ---------- finding what the agent named ----------
// By Id, then SKU or product code, then the whole name, then a name the words point to. Two equally good matches are an
// error: the page never picks for the person.
const FILLER = new Set(['the', 'a', 'an', 'my', 'their', 'his', 'her', 'its', 'of', 'one', 'item', 'items', 'it', 'them', 'on', 'order', 'from']);
export function findLine(lines, ref) {
  const r = String(ref ?? '').trim(), w = words(r);
  if (!r) return { error: t('agentFill.noItem') };
  const byId = lines.filter((l) => sameId(l.id, r) || sameId(l.orderItemSummaryId, r));
  if (byId.length) return { line: byId[0] };
  const code = lines.filter((l) => [l.sku, l.code].some((c) => c && words(c) === w));
  if (code.length === 1) return { line: code[0] };
  const exact = lines.filter((l) => words(l.name) === w);
  if (exact.length === 1) return { line: exact[0] };
  if (exact.length > 1) return { error: t('agentFill.matches', { ref: clip(r, 40), n: exact.length }) };
  // "the headlamp", "their blue jacket": the words that say which, all in the item's name.
  const key = w.split(' ').filter((x) => x.length > 1 && !FILLER.has(x));
  const near = lines.filter((l) => { const n = words(l.name), ns = n.split(' '); return n && w && (n.includes(w) || w.includes(n) || (key.length && key.every((x) => ns.includes(x)))); });
  if (near.length === 1) return { line: near[0] };
  if (near.length > 1) return { error: t('agentFill.matches', { ref: clip(r, 40), n: near.length }) };
  return { error: t('agentFill.noMatch', { ref: clip(r, 40) }) };
}
// One of a list of names (a picklist's values): the same words, else the only one the words point to.
export function findIn(list, ref, what) {
  const r = words(ref);
  if (!r) return { value: '' };
  const near = list.filter((x) => words(x).includes(r) || r.includes(words(x)));
  const hit = list.find((x) => words(x) === r) || (near.length === 1 ? near[0] : null);
  return hit ? { value: hit } : { value: '', error: t('agentFill.notInOrg', { what, ref: clip(ref, 40) }) };
}
const findById = (list, ref, what) => {
  if (!ref) return { value: '' };
  const byId = list.find((x) => sameId(x.id, ref));
  if (byId) return { value: byId.id };
  const got = findIn(list.map((x) => x.name).filter(Boolean), ref, what);
  return got.value ? { value: list.find((x) => x.name === got.value).id } : got;
};
// The fulfillment order or return order an action works on, by Id or number; with neither, the only one it can work on.
export function findTarget(list, ref, can = () => true) {
  const ok = (list || []).filter((x) => can(x)), r = String(ref ?? '').trim();
  if (!r) return ok.length === 1 ? { target: ok[0] } : { error: ok.length ? t('agentFill.whichOne', { list: ok.map((x) => x.number || x.id).join(', ') }) : t('agentFill.nothingCanTake') };
  const digits = r.replace(/\D/g, '').replace(/^0+/, '');
  const hit = (list || []).find((x) => sameId(x.id, r)) || (list || []).find((x) => x.number && (words(x.number) === words(r) || (digits && String(x.number).replace(/\D/g, '').replace(/^0+/, '') === digits)));
  if (!hit) return { error: t('agentFill.orderHasNo', { ref: clip(r, 30) }) };
  return can(hit) ? { target: hit } : { error: t('agentFill.cantTake', { which: hit.number || t('agentFill.thatOne') }) };
}

// ---------- filling a panel ----------
const amountOf = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const all = (q) => q === 'all' || q === 'everything';
const flag = (v) => v === true || v === 'true' || v === 'yes';
// The items a step can name: each line, and a bundle (or a set, or an add-on) once, by its main line, taking what the whole
// bundle can. A step that names one of its parts gets the whole bundle, and the person a note saying so.
export function fillLines(d) {
  const bs = new Map((d.bundles || []).map((b) => [b.id, b]));
  return (d.lines || []).filter((l) => !l.bundleId || l.bundleId === l.id).map((l) => { const b = bs.get(l.id);
    return b ? { ...l, cancelable: b.cancelable, returnable: b.returnable, toFulfill: b.toFulfill, toReship: b.toReship, editable: b.editable } : l; });
}
// Items as { pool, parts }: what a step can name, and the parts inside them, each with the item it's in (`main`).
const orderItems = (d) => { const pool = fillLines(d);
  return { pool, parts: (d.lines || []).filter((l) => l.bundleId && l.bundleId !== l.id).map((l) => ({ ...l, main: pool.find((m) => m.id === l.bundleId) })) }; };
// A fulfillment order's lines the same way: a bundle's lines on it (its `bundles`) are one item, by the line of its main.
function foItems(tg, fl) {
  const unitOf = new Map((tg?.bundles || []).flatMap((u) => u.lines.map((id) => [id, u]))), isMain = (x) => x.orderItemSummaryId === unitOf.get(x.id).bundleId;
  const pool = fl.filter((x) => !unitOf.has(x.id) || isMain(x)).map((x) => (unitOf.has(x.id) ? { ...x, unit: unitOf.get(x.id) } : x));
  return { pool, parts: fl.filter((x) => unitOf.has(x.id) && !isMain(x)).map((x) => ({ ...x, main: pool.find((m) => m.unit === unitOf.get(x.id)) })) };
}
function findItem({ pool, parts }, ref, notes) {
  const got = findLine(pool, ref);
  if (!got.error) return got;
  const part = findLine(parts, ref), main = part.line?.main && pool.includes(part.line.main) ? part.line.main : null;
  if (!main) return got;
  notes.push(t('agentFill.partOf', { part: part.line.name, main: main.name }));
  return { line: main };
}
// The items the agent listed (orderItems, foItems), as { line, quantity } with the quantity as a string, the way the panels
// keep their inputs. max(l) is what the item allows; 'all' takes that. An item that allows nothing is a note, not a 0.
function picks(items, spec, max, notes) {
  const out = [];
  const list = spec.all ? items.pool.filter((l) => max(l) > 0).map((l) => ({ item: l.id, quantity: 'all' })) : Array.isArray(spec.lines) ? spec.lines : [];
  for (const x of list) {
    const got = findItem(items, x?.item ?? x?.id ?? x?.name ?? x?.sku, notes);
    if (got.error) { notes.push(got.error); continue; }
    const l = got.line, q = all(x.quantity) ? max(l) : amountOf(x.quantity);
    if (!(max(l) > 0)) { notes.push(t('agentFill.noneLeft', { name: l.name })); continue; }
    if (q == null || q <= 0) { notes.push(t('agentFill.howManyOf', { name: l.name })); continue; }
    out.push({ line: l, quantity: String(Math.trunc(q)) });
  }
  return out;
}
// The reasons an action offers (cancel, edit, adjust or return); the panel's picker has the same.
// The change reasons an action offers: swap is an edit, a credit a discount, a fulfillment order's cancel a cancel.
const REASON_OF = { swap: 'edit', credit: 'adjust', focancel: 'cancel', fovoid: 'cancel' };
export const reasonsOf = (d, kind) => d.reasonsFor?.[REASON_OF[kind] || kind] || d.reasons;
const reasonInto = (f, list, ref, notes) => { if (ref == null) return; const r = findIn(list || [], ref, t('agentFill.what.reason')); f.reason = r.value; if (r.error) notes.push(r.error); };

// Edit's new ship-tos (ship-tos.js addShip), at most SHIP_MAX. Each takes, and only takes: its address by reference, filled in
// from that record (a reference that names none of the customer's, or anything written out, is a note, and the person types
// the address; before the addresses are read, a reference waits in `from`); the items that move there, among the lines that
// can (a bundle stays whole on its ship-to, and a line a warehouse has can't change: each a note); the delivery method to ask
// the store for, named as the org names it and asked for by its Id, then that name (ship-checkout.js keptMethod: a store's
// checkout can name it otherwise); and one product search, the first asked for (the others are notes). Never a
// name, a typed address, the customer's agreement or Submit.
function shipTos(f, list, d, addresses, notes) {
  const tos = (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && !Array.isArray(x)), p = { f };
  if (tos.length > SHIP_MAX) notes.push(t('agentFill.shipMax', { max: SHIP_MAX }));
  for (const x of tos.slice(0, SHIP_MAX)) {
    const s = addShip(p, d);
    if (!s) break;
    const name = shipTitle(p, s.ref);
    if (x.address != null && x.address !== '') {
      const a = addresses ? addressByRef(addresses, x.address) : null;
      if (a) useSaved(s, a);
      else if (!addresses && isAddressRef(x.address)) s.from = x.address;
      else notes.push(t('agentFill.addressByRef', { name }));
    }
    for (const y of Array.isArray(x.lines) ? x.lines : []) {
      // A part named is found as its bundle (findItem's note says the whole bundle goes); a bundle stays, so that one note says so.
      const said = [], got = findItem(orderItems(d), y?.item ?? y?.id ?? y?.name ?? y?.sku, said);
      if (got.error) { notes.push(...said, got.error); continue; }
      const l = got.line, q = all(y.quantity) ? amountOf(f.qty?.[l.id]) ?? l.qty : amountOf(y.quantity);
      if (l.bundleId) { notes.push(t('agentFill.bundleStays', { name: l.name })); continue; }
      notes.push(...said);
      if (!l.editable) { notes.push(t('agentFill.withWarehouse', { name: l.name })); continue; }
      if (q == null || q <= 0) { notes.push(t('agentFill.howManyOf', { name: l.name })); continue; }
      s.move[l.id] = String(Math.trunc(q));
    }
    if (x.method) {
      const m = findById(d.deliveryMethods || [], x.method, t('agentFill.what.deliveryMethod'));
      if (m.value) s.want = { id: m.value, name: d.deliveryMethods.find((y) => y.id === m.value).name };
      if (m.error) notes.push(m.error);
    }
    if (x.add) {
      if (f.pq) notes.push(t('agentFill.oneSearch', { q: clip(x.add, 40), name }));
      else { f.pq = clip(x.add, 80); f.searchIn = s.ref; }
    }
  }
}

const requestedLines = (spec) => Array.isArray(spec.lines) ? spec.lines : [];
const lineReference = (proposal) => proposal?.item ?? proposal?.id ?? proposal?.name;

function fillCancelOrReturn(context) {
  const { kind, form, spec, order, notes } = context;
  const limit = kind === 'cancel' ? 'cancelable' : 'returnable';
  for (const { line, quantity } of picks(orderItems(order), spec, (item) => item[limit], notes)) form.qty[line.id] = quantity;
  fillCancelOrReturnDetails(context);
}

function fillCancelOrReturnDetails({ kind, form, spec, order, notes }) {
  const useReturnReasons = kind === 'rma' || kind === 'exchange';
  reasonInto(form, useReturnReasons ? order.returnReasons : reasonsOf(order, kind), spec.reason, notes);
  if (spec.refundShipping != null) form.shipping = flag(spec.refundShipping);
  if (useReturnReasons && spec.note) form.note = cleanAgentText(spec.note, 255);
  if (kind === 'exchange' && spec.replacement) form.pq = clip(spec.replacement, 80);
}

function adjustmentLines(spec, order) {
  if (!spec.all) return requestedLines(spec);
  const value = spec.percent ?? spec.amount ?? spec.value;
  return fillLines(order)
    .filter((line) => (line.adjusted ?? line.lineAmount ?? 0) > 0)
    .map((line) => ({ item: line.id, value }));
}

function fillAdjustment({ form, spec, order, notes }) {
  const percentage = spec.kind === 'percent' || spec.percent != null || requestedLines(spec).some((line) => line?.percent != null);
  if (percentage) form.kind = 'percent';
  if (spec.withTax != null) form.withTax = form.kind === 'amount' && flag(spec.withTax);

  const key = form.kind === 'percent' ? 'percent' : 'amount';
  const items = orderItems(order);
  for (const proposal of adjustmentLines(spec, order)) {
    const { line, error } = findItem(items, lineReference(proposal), notes);
    if (error) {
      notes.push(error);
      continue;
    }
    const value = amountOf(proposal[key] ?? proposal.value);
    if (value == null || value <= 0) {
      notes.push(t('agentFill.howMuchOff', { name: line.name }));
      continue;
    }
    form.value[line.id] = String(value);
  }

  reasonInto(form, reasonsOf(order, 'adjust'), spec.reason, notes);
  if (spec.note) form.note = cleanAgentText(spec.note, 255);
}

function fillLineTax(form, order, line, tax, notes) {
  const amount = amountOf(tax);
  if (amount == null || amount < 0) {
    notes.push(t('agentFill.howMuchTax', { name: line.name }));
    return;
  }
  const taxes = rowTaxLines(order, line);
  if (!taxes.length) {
    notes.push(t('agentFill.noTaxLine', { name: line.name }));
    return;
  }
  if (taxes.length === 1) form.x.tax[taxes[0].tl.id] = String(amount);
  else form.x.taxSum[line.id] = String(amount);
}

function fillEditableLine(form, order, line, proposal, notes) {
  if (!line.editable) {
    notes.push(t('agentFill.withWarehouse', { name: line.name }));
    return;
  }
  const quantity = amountOf(proposal.quantity), price = amountOf(proposal.unitPrice);
  if (quantity != null) form.qty[line.id] = String(Math.max(0, Math.trunc(quantity)));
  if (price != null) form.price[line.id] = String(price);
  if (proposal.tax != null && proposal.tax !== '') fillLineTax(form, order, line, proposal.tax, notes);
}

// The first matched line determines which ship-to card receives the delivery method and product search.
function fillEditLines(form, spec, order, notes) {
  const firstGroup = order.groups?.[0]?.id || null, items = orderItems(order);
  let groupId = null;
  for (const proposal of requestedLines(spec)) {
    const { line, error } = findItem(items, lineReference(proposal), notes);
    if (error) {
      notes.push(error);
      continue;
    }
    groupId ??= line.groupId || firstGroup;
    fillEditableLine(form, order, line, proposal, notes);
  }
  return groupId ?? firstGroup;
}

function fillDeliveryCharge(form, order, input, notes) {
  const amount = amountOf(input);
  if (amount == null) return;
  const charge = (order.charges || []).find((item) => item.editable);
  if (charge) form.price[charge.id] = String(amount);
  else notes.push(t('agentFill.chargeLocked'));
}

function fillEditMethod(form, order, groupId, method, notes) {
  if (!method) return;
  const what = t('agentFill.what.deliveryMethod');
  if (!groupId) {
    notes.push(t('agentFill.notInOrg', { what, ref: clip(method, 40) }));
    return;
  }
  const { value, error } = findById(order.deliveryMethods || [], method, what);
  (form.methods ||= {})[groupId] = value || null;
  if (error) notes.push(error);
}

// A product named on both the order and a new ship-to is searched for only in its ship-to card.
function fillEditProductSearch(form, spec, groupId) {
  if (!spec.add) return;
  const normalized = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const search = normalized(spec.add);
  const assigned = Array.isArray(spec.shipTos) && spec.shipTos.slice(0, SHIP_MAX)
    .some((shipTo) => shipTo && typeof shipTo === 'object' && normalized(shipTo.add) === search);
  if (assigned) return;
  form.pq = clip(spec.add, 80);
  if (groupId) form.searchIn = groupId;
}

function fillEdit({ form, spec, order, notes, addresses }) {
  const groupId = fillEditLines(form, spec, order, notes);
  if (spec.address != null || spec.ship != null || spec.shipTo != null) notes.push(t('agentFill.noAddress'));
  fillDeliveryCharge(form, order, spec.deliveryCharge, notes);
  fillEditMethod(form, order, groupId, spec.method, notes);
  fillEditProductSearch(form, spec, groupId);
  shipTos(form, spec.shipTos, order, addresses, notes);
  reasonInto(form, reasonsOf(order, 'edit'), spec.reason, notes);
}

function fillSwapLine(form, spec, order, notes) {
  if (spec.item == null) return;
  const items = orderItems(order);
  const pool = items.pool.filter((line) => line.editable && line.cancelable > 0);
  const { line, error } = findItem({ ...items, pool }, spec.item, notes);
  if (error) {
    notes.push(error);
    return;
  }
  const quantity = amountOf(spec.quantity);
  form.lineId = line.id;
  form.qty = String(all(spec.quantity) || quantity == null ? line.cancelable : Math.trunc(quantity));
  form.price = String(line.unitPrice ?? '');
}

function fillSwap({ form, spec, order, notes }) {
  fillSwapLine(form, spec, order, notes);
  if (spec.replacement) form.pq = clip(spec.replacement, 80);
  if (spec.pricing === 'store') form.pricing = 'cart';
  reasonInto(form, reasonsOf(order, 'edit'), spec.reason, notes);
}

function fillRejection(form, order, line, proposal, notes) {
  const rejected = amountOf(proposal.rejected);
  if (rejected <= 0) return;
  form.rej[line.id] = String(Math.trunc(rejected));
  const { value, error } = findIn(order.rejectReasons || [], proposal.rejectReason, t('agentFill.rejectedReasonWhat'));
  form.why[line.id] = value;
  if (error || !proposal.rejectReason) notes.push(error || t('agentFill.chooseWhyRejected', { name: line.name }));
}

function fillReceive({ form, spec, order, target, notes }) {
  const due = dueLines(target);
  const proposals = spec.all ? due.map((line) => ({ item: line.id, received: 'all' })) : requestedLines(spec);
  for (const proposal of proposals) {
    const { line, error } = findLine(due, lineReference(proposal));
    if (error) {
      notes.push(error);
      continue;
    }
    const received = all(proposal.received) ? line.expected : amountOf(proposal.received ?? proposal.quantity);
    if (received == null) {
      notes.push(t('agentFill.howManyBack', { name: line.name }));
      continue;
    }
    form.qty[line.id] = String(Math.trunc(received));
    fillRejection(form, order, line, proposal, notes);
  }
}

function fillFulfillmentCancellation({ form, spec, order, notes }) {
  reasonInto(form, reasonsOf(order, 'cancel'), spec.reason, notes);
  if (spec.refundShipping != null) form.shipping = flag(spec.refundShipping);
}

// Fulfillment lines use their whole bundle units, with a reship limited to the remaining quantity.
function fulfillmentLineLimit(line, order, orderLineOf, reship) {
  if (!line.unit) {
    if (!reship) return line.qty;
    return Math.min(line.qty, orderLineOf(line.orderItemSummaryId)?.toReship || 0);
  }
  const whole = line.unit.split ? 0 : line.unit.units;
  if (!reship) return whole;
  const bundle = (order.bundles || []).find((item) => item.id === line.unit.bundleId);
  return Math.min(whole, bundle?.toReship || 0);
}

function fillFulfillmentLines({ kind, form, spec, order, target, notes }) {
  if (!(spec.lines || spec.all)) return;
  const orderLineOf = (id) => order.lines.find((line) => line.id === id) || null;
  const lines = (target?.lines || []).map((line) => {
    const summary = orderLineOf(line.orderItemSummaryId);
    return { ...line, sku: summary?.sku, code: summary?.code };
  });
  const max = (line) => fulfillmentLineLimit(line, order, orderLineOf, kind === 'reship');
  const picked = picks(foItems(target, lines), spec, max, notes);
  form.qty = {};
  for (const { line, quantity } of picked) form.qty[line.id] = quantity;
}

function fillLocation(form, locations, location, notes) {
  const { value, error } = findById(locations, location, t('agentFill.what.location'));
  form.locationId = value;
  if (error) notes.push(error);
}

function fillFulfillment(context) {
  const { kind, form, spec, order, target, notes } = context;
  fillFulfillmentLines(context);
  if (kind === 'focancel') {
    fillFulfillmentCancellation(context);
    return;
  }
  if (spec.location) {
    const locations = (order.locations || []).filter((location) => kind === 'reship' || location.id !== target?.locationId);
    fillLocation(form, locations, spec.location, notes);
  }
  if (kind === 'reship' && spec.method) {
    const { value, error } = findById(order.deliveryMethods || [], spec.method, t('agentFill.what.deliveryMethod'));
    form.methodId = value;
    if (error) notes.push(error);
  }
}

function fillCredit({ form, spec, order, notes }) {
  // The payment destination, customer agreement, and submission all require the person.
  if (spec.amount != null && spec.amount !== '') {
    const amount = amountOf(spec.amount);
    if (amount == null || amount <= 0) notes.push(t('agentFill.howMuchCredit'));
    else form.amount = String(amount);
  }
  reasonInto(form, reasonsOf(order, 'adjust'), spec.reason, notes);
  if (spec.note) form.note = cleanAgentText(spec.note, 255);
}

function fillShipment({ form, spec, order, notes }) {
  if (spec.shipment != null && order.carriers != null) form.ship = flag(spec.shipment);
  if (!form.ship) return;

  if (spec.tracking) form.tracking = clip(spec.tracking, 255);
  if (spec.carrier) {
    const { value, error } = findIn(order.carriers || [], spec.carrier, t('agentFill.what.carrier'));
    form.carrier = value;
    if (error) notes.push(error);
  }
  if (spec.trackingUrl) {
    if (isTrackingLink(spec.trackingUrl)) form.link = spec.trackingUrl;
    else notes.push(t('agentFill.badLink'));
  }
  if (spec.expected) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(spec.expected))) form.day = String(spec.expected);
    else notes.push(t('agentFill.badDay'));
  }
}

function fillCreateFulfillment({ form, spec, order, notes }) {
  if (spec.lines || spec.all) {
    const picked = picks(orderItems(order), spec, (line) => line.toFulfill || 0, notes);
    form.qty = {};
    for (const { line, quantity } of picked) form.qty[line.id] = quantity;
  }
  if (spec.location) fillLocation(form, order.locations || [], spec.location, notes);
}

const fillAction = new Map([
  ['cancel', fillCancelOrReturn], ['return', fillCancelOrReturn], ['rma', fillCancelOrReturn], ['exchange', fillCancelOrReturn],
  ['adjust', fillAdjustment], ['edit', fillEdit], ['swap', fillSwap], ['receive', fillReceive],
  ['focancel', fillFulfillment], ['fomove', fillFulfillment], ['reship', fillFulfillment], ['fovoid', fillFulfillmentCancellation],
  ['credit', fillCredit], ['fofulfil', fillShipment], ['focreate', fillCreateFulfillment],
]);

// Fills fields the action panel already has and returns notes for inputs that cannot be matched. The panel validates its own
// request. Edit accepts ship-to addresses by customer reference only, and resolves the reference once addresses are loaded.
export function applyFill(kind, form, spec, order, target = null, { addresses = null } = {}) {
  const notes = [];
  fillAction.get(kind)?.({ kind, form, spec: spec || {}, order, target, addresses, notes });
  return notes;
}

// What to press next in a change Agentforce filled in, so the panel and the chat's approval card can ring it: what's still missing,
// then Preview (again, after a change), the customer's agreement, then Submit. Nothing while a call is out, or once a policy
// blocks the preview. Only a hint: the person still presses each one.
export function nextPress({ need = null, fresh = false, confirm = false, busy = false, blocked = null } = {}) {
  if (busy) return null;
  if (need) return 'need';
  if (!fresh) return 'preview';
  if (blocked) return null;
  return confirm ? 'submit' : 'confirm';
}
