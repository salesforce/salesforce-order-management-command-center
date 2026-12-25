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
// The record pages' actions: what an agent can do from a process exception, a fulfillment order, a return order, an invoice
// or a credit memo once they've drilled into it from the order. Each follows the order page's steps: fill it in, Preview
// (what would change, from and to, as Order Management has no preview for these), confirm, Submit, and Submit stays off until
// the latest preview matches the inputs. The calls are om-actions-records.js. What the order page already does (cancel, move
// or reship a fulfillment order's items, receive a return) opens there, on this record, rather than being built twice.
import { cleanAgentText } from '../shared/agent/agent-text.js';
import { S, hooks, h, j, money, num, pill, problem, rowsTable, toast, shell, step, review, reviewPart, agreeBar, dropRelated, rerender } from './ui.js';
import { select, textField, field, itemCell, unconfirm, runPreview, runSubmit } from './panel-kit.js';
import { isFresh, canSubmit } from './submit-rule.js';
import { refreshCustomer } from './customer.js';
import { findIn, findLine, nextPress } from './agent-fill.js';
import { recUnits, bundleTag, bundleNote } from './bundle-kit.js';
import { hashOf } from './routes.js';
import { RETURN_NOT_SET, fulfillmentStatusAllowed } from '../shared/data/om-rules.js';
import { t } from './i18n.js';

// Status options use the same rules as the gate.
const FO_DONE = /^(CLOSED|CANCELLED|REJECTED)$/, RO_DONE = /^(closed|canceled|cancelled)$/i;
// A return order's lines as units: a bundle is one row, lowered in whole bundles (what's still to come back of it), each of
// its lines by its share; a Constant part stays as it is. Lowered only while nothing of the unit is received.
const leftOf = (l) => l.expected - (l.received || 0);
const roUnits = (d) => recUnits(d.edit?.lines || [], d.edit?.bundles || [], leftOf);
const lowerable = (u) => (u.kind === 'bundle' ? !u.unit.split && u.lines.every((l) => !l.received) && u.unit.units > 1 : !u.line.received && u.line.expected > 1);
function lowered(u, k) {
  if (u.kind === 'line') return [{ line: u.line, quantity: k }];
  const down = u.unit.units - k;
  return u.lines.map((l) => { const p = u.bundle.parts.find((x) => x.id === l.orderItemSummaryId), per = l.orderItemSummaryId === u.bundle.id ? 1 : p?.per;
    return { line: l, quantity: per == null ? l.expected : l.expected - down * per }; }).filter((x) => x.quantity !== x.line.expected);
}
// A return goes forward too, and Received is what receiving it sets (Receive items), not a status to pick.
const roNext = (s) => !RETURN_NOT_SET.test(s) && !/^draft$|receiv/i.test(s);

const v = (d, k) => d.edit?.values?.[k] ?? null;
const cancelStatus = (d) => (d.edit?.statuses || []).find((s) => /^cancel?led$/i.test(s)) || null;
const others = (d, keep) => (d.edit?.statuses || []).filter((s) => s !== d.status && keep(s));
const foNext = (d) => others(d, (s) => fulfillmentStatusAllowed(v(d, 'StatusCategory'), d.status, s));
const textArea = (key, value, label, set, { placeholder = '', max = 2000 } = {}) => h('label', { class: 'fld grow full' }, h('span', label),
  h('textarea', { rows: '3', maxlength: String(max), placeholder, data: { key }, oninput: (e) => { set(e.target.value); unconfirm(); rerender(); } }, value || ''));
const statusPick = (f, list, label = t('recordActions.newStatus')) => h('label', { class: 'fld' }, h('span', label), select('status', f.status, [['', t('common.choose')], ...list.map((s) => [s, s])], label, (x) => { f.status = x; }));
const fromOf = (d) => ({ status: d.status, description: v(d, 'Description') || '', caseId: v(d, 'CaseId') });
const receivedAny = (d) => (d.edit?.lines || []).some((l) => l.received > 0);

// Opens the order page with one of its panels on this record (cancel here, move, reship, receive).
const onOrder = (kind, label, what, can, why) => ({ kind, get label() { return t(label); }, get what() { return t(what); }, can, get why() { return t(why); }, away: (c, d) => hashOf.action(c.id, d.order.id, kind, d.id) });

// ---------- the actions, per object ----------
// Each: label, what (the panel's line), can(d) and why (when it can't), init(d), request(f, d), missing(f, d, b), controls(f, d, x),
// changes(r, x) for the preview box, and confirm (what the agent ticks).
const exception = (label, what, extra) => ({ get label() { return t(label); }, get what() { return t(what); }, can: () => true, get confirm() { return t('recordActions.checked'); }, init: () => ({ status: '', note: '', caseMode: 'pick', caseId: '', subject: '', priority: '', description: '' }), ...extra });
export const RECORD_ACTIONS = {
  ProcessException: {
    exstatus: exception('recordActions.changeStatus', 'recordActions.exstatus.what', {
      request: (f, d) => ({ op: 'exception.preview', exceptionId: d.id, from: fromOf(d), status: f.status, note: f.note }),
      missing: (f) => (!f.status ? t('recordActions.chooseStatus') : null), summary: (f, d) => f.status && t(f.note.trim() ? 'recordActions.statusMoveNote' : 'recordActions.statusMove', { from: d.status, to: f.status }),
      controls: (f, d) => [statusPick(f, others(d, () => true)), textArea('note', f.note, t('recordActions.noteOptional'), (x) => { f.note = x; }, { placeholder: t('recordActions.whyMoves') })] }),
    exnote: exception('recordActions.addNote', 'recordActions.exnote.what', {
      request: (f, d) => ({ op: 'exception.preview', exceptionId: d.id, from: fromOf(d), note: f.note }),
      missing: (f) => (!f.note.trim() ? t('recordActions.writeNote') : null), summary: (f) => f.note.trim() && t('recordActions.noteAtEnd'),
      controls: (f) => [textArea('note', f.note, t('recordActions.note'), (x) => { f.note = x; })] }),
    excase: exception('recordActions.excase.label', 'recordActions.excase.what', {
      request: (f, d) => ({ op: 'exception.preview', exceptionId: d.id, from: fromOf(d), note: f.note,
        ...(f.caseMode === 'new' ? { newCase: { subject: f.subject, priority: f.priority, description: f.description, accountId: d.accountId } } : { caseId: f.caseId }) }),
      missing: (f, d) => (f.caseMode === 'new' ? (!f.subject.trim() ? t('recordActions.caseSubjectNeeded') : !d.accountId ? t('recordActions.noCustomerForCase') : null)
        : !f.caseId ? t('recordActions.chooseCase') : f.caseId === v(d, 'CaseId') ? t('recordActions.alreadyTied') : null),
      steps: (f, d, x) => [[t('recordActions.whichCase'), [h('div', { class: 'seg full', role: 'group', 'aria-label': t('recordActions.whichCase') }, [['pick', t('recordActions.openCase')], ['new', t('recordActions.newCase')]].map(([k, tx]) =>
        h('button', { class: f.caseMode === k ? 'on' : null, 'aria-pressed': String(f.caseMode === k), onclick: () => { f.caseMode = k; unconfirm(); rerender(); } }, tx))),
        ...(f.caseMode === 'new' ? [textField('subject', f.subject, t('recordActions.subject'), (y) => { f.subject = y; }, { grow: true }),
          (d.edit?.priorities || []).length ? h('label', { class: 'fld' }, h('span', t('recordActions.priority')), select('priority', f.priority, [['', t('recordActions.orgDefault')], ...d.edit.priorities.map((p) => [p, p])], t('recordActions.priority'), (y) => { f.priority = y; })) : null,
          textArea('description', f.description, t('recordActions.descriptionOptional'), (y) => { f.description = y; }, { max: 32000 })]
          : [casePicker(f, d, x)])]],
        [t('recordActions.note'), [textArea('note', f.note, t('recordActions.noteOnException'), (y) => { f.note = y; })]]],
      summary: (f, d, x) => (f.caseMode === 'new' ? (f.subject.trim() ? t(f.priority ? 'recordActions.newCaseSummaryPriority' : 'recordActions.newCaseSummary', { subject: f.subject.trim(), priority: f.priority }) : null) : f.caseId ? t('recordActions.caseSummary', { number: x.cases?.list?.find((k) => k.Id === f.caseId)?.CaseNumber || '' }).trim() : null) }),
  },
  FulfillmentOrder: {
    fostatus: { get label() { return t('recordActions.changeStatus'); }, get what() { return t('recordActions.fostatus.what'); },
      can: (d) => foNext(d).length > 0,
      get why() { return t('recordActions.fostatus.why'); }, get confirm() { return t('recordActions.checked'); },
      init: () => ({ status: '' }), request: (f, d) => ({ op: 'fostatus.preview', fulfillmentOrderId: d.id, from: fromOf(d), status: f.status }),
      missing: (f) => (!f.status ? t('recordActions.chooseStatus') : null), summary: (f, d) => f.status && t('recordActions.statusMove', { from: d.status, to: f.status }), controls: (f, d) => [statusPick(f, foNext(d))] },
    focancel: onOrder('focancel', 'recordActions.focancel.label', 'recordActions.focancel.what', (d) => !FO_DONE.test(v(d, 'StatusCategory') || '') && !/fulfil/i.test(d.status || ''), 'recordActions.foDoneWhy'),
    fovoid: onOrder('fovoid', 'recordActions.fovoid.label', 'recordActions.fovoid.what', (d) => !FO_DONE.test(v(d, 'StatusCategory') || '') && !/fulfil/i.test(d.status || ''), 'recordActions.foDoneWhy'),
    fomove: onOrder('fomove', 'recordActions.fomove.label', 'recordActions.fomove.what', (d) => !FO_DONE.test(v(d, 'StatusCategory') || '') && !/fulfil/i.test(d.status || ''), 'recordActions.foDoneWhy'),
    // Fulfilled with its shipment: only once a warehouse has it (not Draft), and not a store pickup, which closes at the store.
    fofulfil: onOrder('fofulfil', 'recordActions.fofulfil.label', 'recordActions.fofulfil.what', (d) => /^(ACTIVATED|FULFILLING)$/.test(v(d, 'StatusCategory') || '') && !/pickup/i.test(v(d, 'Type') || ''),
      'recordActions.fofulfil.why'),
    reship: onOrder('reship', 'recordActions.reship.label', 'recordActions.reship.what', (d) => /^CLOSED$/.test(v(d, 'StatusCategory') || '') || /fulfil/i.test(d.status || ''), 'recordActions.reship.why'),
  },
  ReturnOrder: {
    rostatus: { get label() { return t('recordActions.changeStatus'); }, get what() { return t('recordActions.rostatus.what'); }, get confirm() { return t('recordActions.checked'); },
      can: (d) => !RO_DONE.test(d.status || '') && others(d, roNext).length > 0, get why() { return t('recordActions.roClosedWhy'); },
      init: () => ({ status: '', note: '' }), request: (f, d) => ({ op: 'rostatus.preview', returnOrderId: d.id, from: fromOf(d), status: f.status, note: f.note }),
      summary: (f, d) => f.status && t(f.note.trim() ? 'recordActions.statusMoveNote' : 'recordActions.statusMove', { from: d.status, to: f.status }),
      missing: (f, d) => (!f.status ? t('recordActions.chooseStatus') : f.status === cancelStatus(d) && receivedAny(d) ? t('recordActions.rostatus.received') : null),
      controls: (f, d) => [statusPick(f, others(d, roNext)), textArea('note', f.note, t('recordActions.noteOptional'), (x) => { f.note = x; })] },
    rocancel: { get label() { return t('recordActions.rocancel.label'); }, get what() { return t('recordActions.rocancel.what'); }, get confirm() { return t('recordActions.agreed'); },
      can: (d) => !RO_DONE.test(d.status || '') && !!cancelStatus(d) && !receivedAny(d), get why() { return t('recordActions.rocancel.why'); },
      init: () => ({ note: '' }), request: (f, d) => ({ op: 'rostatus.preview', returnOrderId: d.id, from: fromOf(d), status: cancelStatus(d), note: f.note }),
      missing: (f) => (!f.note.trim() ? t('recordActions.rocancel.sayWhy') : null), summary: (f, d) => t('recordActions.rocancel.summary', { from: d.status, to: cancelStatus(d) }), controls: (f) => [textArea('note', f.note, t('recordActions.why'), (x) => { f.note = x; })] },
    roexpected: { get label() { return t('recordActions.roexpected.label'); }, get chooseLabel() { return t('recordActions.roexpected.chooseLabel'); }, get what() { return t('recordActions.roexpected.what'); }, get confirm() { return t('recordActions.agreed'); },
      can: (d) => !RO_DONE.test(d.status || '') && roUnits(d).some(lowerable), get why() { return t('recordActions.roexpected.why'); },
      init: () => ({ qty: {} }),
      // The order is named so the write gate can hold its bundles together.
      request: (f, d) => ({ op: 'roexpected.preview', returnOrderId: d.id, orderSummaryId: d.order?.id || '', lines: roUnits(d).flatMap((u) => {
        const x = u.kind === 'bundle' ? u.main : u.line, have = u.kind === 'bundle' ? u.unit.units : x.expected, v = f.qty[x.id];
        return v === undefined || v === '' || Number(v) === have ? [] : lowered(u, Number(v)); })
        .map(({ line: l, quantity }) => ({ id: l.id, orderItemSummaryId: l.orderItemSummaryId, name: l.name || t('common.item'), from: l.expected, quantity })) }),
      summary: (f, d, x, b) => { const n = b.lines.reduce((s, l) => s + (l.from - l.quantity), 0); return n > 0 && t('recordActions.roexpected.fewer', { n }); },
      missing: (f, d, b) => { if (!b.lines.length) return t('recordActions.roexpected.lowerOne'); const x = b.lines.find((l) => !(l.quantity >= 1 && l.quantity < l.from)); return x ? t('recordActions.between', { name: x.name, max: num(x.from - 1) }) : null; },
      controls: () => [],
      table: (f, d) => h('div', { class: 'card tablecard' }, h('table', { class: 'lines' }, h('thead', h('tr', [t('common.product'), t('recordActions.roexpected.colExpected'), t('recordActions.roexpected.colReceived'), t('recordActions.roexpected.colNow')].map((tx) => h('th', tx)))),
        h('tbody', roUnits(d).map((u) => { const l = u.kind === 'bundle' ? u.main : u.line, have = u.kind === 'bundle' ? u.unit.units : l.expected, name = u.kind === 'bundle' ? u.bundle.name : l.name || t('common.items');
          const row = h('tr', itemCell(l, null, u.kind === 'bundle' ? [h('b', name), ' ', bundleTag(u.bundle)] : null), h('td', num(have)), h('td', num(l.received)),
            h('td', lowerable(u) ? field({ key: `rq:${l.id}`, value: f.qty[l.id] ?? String(have), label: t('recordActions.roexpected.howMany', { name }), min: 1, max: have - 1,
              set: (v) => { f.qty[l.id] = v; unconfirm(); } }) : h('span', { class: 'muted' }, '—')));
          return u.kind === 'bundle' ? [row, bundleNote(t('recordActions.roexpected.wholeBundle', { name: u.bundle.name }), 4)] : row; })))) },
    ronote: { get label() { return t('recordActions.addNote'); }, get what() { return t('recordActions.ronote.what'); }, can: () => true, get confirm() { return t('recordActions.checked'); }, summary: (f) => f.note.trim() && t('recordActions.noteAtEnd'),
      init: () => ({ note: '' }), request: (f, d) => ({ op: 'rostatus.preview', returnOrderId: d.id, from: fromOf(d), note: f.note }),
      missing: (f) => (!f.note.trim() ? t('recordActions.writeNote') : null), controls: (f) => [textArea('note', f.note, t('recordActions.note'), (x) => { f.note = x; })] },
    receive: onOrder('receive', 'recordActions.receive.label', 'recordActions.receive.what', (d) => !RO_DONE.test(d.status || ''), 'recordActions.roClosedWhy'),
  },
  Invoice: {
    collect: { get label() { return t('recordActions.collect.label'); }, get what() { return t('recordActions.collect.what'); }, get confirm() { return t('recordActions.agreed'); },
      can: (d) => Number(v(d, 'Balance')) > 0 && !!d.order, get why() { return t('recordActions.collect.why'); }, init: () => ({}),
      summary: (f, d) => t('recordActions.collect.summary', { amount: money(v(d, 'Balance'), d.currency || undefined) }),
      request: (f, d) => ({ op: 'collect.preview', orderSummaryId: d.order?.id, invoiceId: d.id, balance: Number(v(d, 'Balance')) }), missing: () => null, controls: () => [],
      money: (r, d) => [[t('recordActions.collect.collects'), h('b', money(r.amount, d.currency || undefined))]] },
  },
  CreditMemo: {
    memorefund: { get label() { return t('recordActions.memorefund.label'); }, get what() { return t('recordActions.memorefund.what'); }, get confirm() { return t('recordActions.agreed'); },
      can: (d) => Number(v(d, 'Balance')) > 0 && !!d.order, get why() { return t('recordActions.memorefund.why'); }, init: () => ({}),
      summary: (f, d) => t('recordActions.memorefund.summary', { amount: money(v(d, 'Balance'), d.currency || undefined) }),
      request: (f, d) => ({ op: 'memorefund.preview', orderSummaryId: d.order?.id, creditMemoId: d.id, balance: Number(v(d, 'Balance')) }), missing: () => null, controls: () => [],
      money: (r, d) => [[t('recordActions.memorefund.refunds'), h('b', { class: 'good' }, money(r.amount, d.currency || undefined))]] },
  },
};
export const RECORD_ACTION_KEYS = new Set(Object.values(RECORD_ACTIONS).flatMap((x) => Object.keys(x)));
const actionOf = (obj, kind) => (Object.hasOwn(RECORD_ACTIONS, obj) && Object.hasOwn(RECORD_ACTIONS[obj], kind) ? RECORD_ACTIONS[obj][kind] : null);

// The customer's open cases, read when Tie to a case opens (the Cases tab's read).
function casePicker(f, d, x) {
  if (!x.cases) {
    x.cases = { busy: true, list: [] };
    j(`/api/cs/cases/${d.accountId}`).then((r) => { x.cases = { list: (r.cases || []).filter((k) => !k.IsClosed) }; }).catch((e) => { x.cases = { list: [], error: problem(e) }; }).finally(rerender);
  }
  if (x.cases.busy) return h('span', { class: 'muted' }, t('recordActions.readingCases'));
  if (x.cases.error) return h('span', { class: 'err-inline' }, t('recordActions.casesError', { error: x.cases.error }));
  if (!x.cases.list.length) return h('span', { class: 'muted' }, t('recordActions.noOpenCase'));
  return h('label', { class: 'fld grow' }, h('span', t('recordActions.case')), select('case', f.caseId, [['', t('common.choose')], ...x.cases.list.map((k) => [k.Id, t(k.Id === v(d, 'CaseId') ? 'recordActions.caseOptionTied' : 'recordActions.caseOption', { number: k.CaseNumber, subject: k.Subject || t('recordActions.noSubject') })])], t('recordActions.case'), (y) => { f.caseId = y; }));
}

// ---------- a change Agentforce filled in (agent.js) ----------
// The statuses an action can move the record to, as its picker offers them.
export function recordStatuses(kind, d) {
  if (kind === 'exstatus') return others(d, () => true);
  if (kind === 'fostatus') return foNext(d);
  if (kind === 'rostatus') return others(d, roNext);
  return [];
}
// What can be done to the record now, for Agentforce's context: each action here with the statuses it offers.
export function recordOpen(d) {
  return Object.entries(RECORD_ACTIONS[d?.obj] || {}).filter(([, a]) => !a.away && d.edit && a.can(d)).map(([k, a]) => ({ kind: k, label: a.label, statuses: recordStatuses(k, d) }));
}
const clip = (v, n) => String(v ?? '').replace(/\r/g, '').trim().slice(0, n);
function fillRecordDetails(kind, form, spec, record, notes) {
  if (['exstatus', 'fostatus', 'rostatus'].includes(kind) && spec.status != null) {
    const { value, error } = findIn(recordStatuses(kind, record), spec.status, 'status');
    form.status = value;
    if (error) notes.push(error);
  }
  if ('note' in form && spec.note) form.note = cleanAgentText(spec.note, 2000);
}

function fillNewCase(form, spec, record, notes) {
  form.caseMode = 'new';
  form.subject = cleanAgentText(spec.subject, 255);
  form.description = cleanAgentText(spec.description, 32000);
  if (spec.priority) {
    const { value, error } = findIn(record.edit?.priorities || [], spec.priority, 'priority');
    form.priority = value;
    if (error) notes.push(error);
  }
  if (!form.subject) notes.push(t('recordActions.caseSubjectNeeded'));
}

async function fillExistingCase(form, caseRef, record, action, notes) {
  if (!action.cases) {
    action.cases = await j(`/api/cs/cases/${record.accountId}`)
      .then((r) => ({ list: (r.cases || []).filter((entry) => !entry.IsClosed) }))
      .catch((error) => ({ list: [], error: problem(error) }));
  }
  const ref = String(caseRef).replace(/^0+/, '');
  const hit = action.cases.list.find((entry) => entry.Id === caseRef || String(entry.CaseNumber).replace(/^0+/, '') === ref);
  if (hit) form.caseId = hit.Id;
  else notes.push(t('recordActions.fillNoCase', { case: clip(caseRef, 20) }));
}

function fillExpectedReturn(form, proposals, record, notes) {
  if (!Array.isArray(proposals)) return;
  const lines = (record.edit?.lines || []).map((line) => ({ ...line, name: line.name || t('common.item') }));
  for (const proposal of proposals) {
    const { line, error } = findLine(lines, proposal?.item);
    if (error) {
      notes.push(error);
      continue;
    }
    const quantity = Math.trunc(Number(proposal.quantity));
    if (quantity >= 1 && quantity < line.expected) form.qty[line.id] = String(quantity);
    else notes.push(t('recordActions.between', { name: line.name, max: num(line.expected - 1) }));
  }
}

// Fills the open action from the record's own choices. Preview, confirmation and Submit stay with the person.
export async function fillRecordAction(kind, spec, fillId, current = () => true) {
  const x = S.rec?.act, d = S.rec?.data, a = d && actionOf(d.obj, kind), s = spec || {};
  if (!x || x.kind !== kind || !a || a.away) return { error: t('recordActions.fillNoAction') };
  if (!a.can(d)) return { error: a.why };
  const f = a.init(d), notes = [];
  fillRecordDetails(kind, f, s, d, notes);
  if (kind === 'excase') {
    if (s.case === 'new' || s.subject) fillNewCase(f, s, d, notes);
    else if (s.case) await fillExistingCase(f, s.case, d, x, notes);
  }
  if (kind === 'roexpected') fillExpectedReturn(f, s.lines, d, notes);
  if (S.rec?.act !== x || !current()) return { error: t('agent.scopeChanged') };
  Object.assign(x, { f, preview: null, confirm: false, error: null, result: null, fillId, notes: notes.length ? notes : null });
  rerender();
  return { notes };
}
// The approval card under Agentforce's step: the record action it filled in, with the panel's own preview, tick and Submit.
export function recordApproval(fillId) {
  const x = S.rec?.act, d = S.rec?.data, a = x && d && actionOf(d.obj, x.kind);
  if (!fillId || !a || x.fillId !== fillId) return null;
  const base = { record: true, label: a.label, verb: a.label, of: `${d.label} ${d.title || ''}`.trim(), confirmLabel: a.confirm, error: x.error, busy: x.busy };
  if (x.result) return { ...base, done: true };
  const b = a.request(x.f, d), need = a.missing(x.f, d, b), fresh = !need && isFresh(x, b);
  return { ...base, need, fresh, changed: !fresh && !!x.preview, confirm: x.confirm, title: fresh ? t('recordActions.whatChanges') : null, box: fresh ? () => changesTable(x.preview.raw, d, x, a) : null, // built when the card is drawn
    setConfirm: (on) => { if (S.rec?.act === x && fresh) { x.confirm = !!on; rerender(); } },
    preview: () => { if (S.rec?.act === x) preview(null, d); }, submit: () => { if (S.rec?.act === x) submit(null, d); } };
}

// ---------- state ----------
export function openRecordAction(kind) {
  const r = S.rec;
  if (!r) return;
  if (!kind) { r.act = null; return; }
  if (r.act?.kind === kind) return;
  r.act = { kind, f: null, preview: null, busy: false, error: null, result: null, confirm: false, cases: null };
}
const formOf = (x, d) => { if (!x.f) x.f = actionOf(d.obj, x.kind).init(d); return x.f; };

async function preview(c, d) {
  const x = S.rec.act, a = actionOf(d.obj, x.kind), b = a.request(x.f, d);
  if (a.missing(x.f, d, b)) return;
  await runPreview(x, b, { current: () => S.rec?.act === x });
}
async function submit(c, d) {
  const x = S.rec.act, a = actionOf(d.obj, x.kind), b = a.request(x.f, d);
  if (!canSubmit(x, b) || a.missing(x.f, d, b)) return;
  await runSubmit(x, b, {
    done: async (r) => {
      x.result = r;
      x.preview = null; x.confirm = false;
      toast(t('recordActions.doneFor', { label: a.label, record: d.label.toLowerCase(), title: d.title || '' }).trim());
      dropRelated(); // the order page reads its records again
      refreshCustomer();
      await reload(d);
    },
    // With no answer the change may still have gone through: the record is read again before anything else is tried.
    reload: () => reload(d),
    unsureText: t('recordActions.unsure'),
  });
}
// The record again, in place, so its fields and status show the change under the result.
async function reload(d) {
  try { const n = await j(`/api/cs/record/${d.obj}/${d.id}`); if (S.rec?.id === d.id) S.rec.data = n; } catch { /* the page keeps what it had */ }
}

// ---------- rendering ----------
// The record's action bar, as the order page's: what can be done now, and the rest folded into "Not available", which says
// why. Then the open action, in the same card as the order page's actions (shell() and step() in ui.js).
export function recordActions(c, d) {
  const acts = RECORD_ACTIONS[d.obj];
  if (!acts || !d.edit) return null;
  const base = hashOf.record(c.id, d.obj, d.id), x = S.rec.act, all = Object.entries(acts);
  const on = ([, a]) => !!a.can(d) && (!a.away || !!d.order), off = all.filter((e) => !on(e));
  const button = ([k, a]) => h('button', { class: ['act', x?.kind === k && 'on'], title: a.what, 'aria-pressed': String(x?.kind === k),
    onclick: () => hooks.go(a.away ? a.away(c, d) : x?.kind === k ? base : hashOf.record(c.id, d.obj, d.id, k)) }, a.label);
  const here = all.filter(on).filter(([, a]) => !a.away), there = all.filter(on).filter(([, a]) => a.away);
  const group = (name, list) => (list.length ? h('div', { class: 'ab-group', role: 'group', 'aria-label': name }, h('span', { class: 'ab-label' }, name), list.map(button)) : null);
  return [h('div', { class: 'actionbar', role: 'toolbar', 'aria-label': t('recordActions.actionsOf', { label: d.label }) },
    group(t('recordActions.thisRecord', { label: d.label.toLowerCase() }), here), group(t('recordActions.onOrder'), there),
    !here.length && !there.length ? h('span', { class: 'muted small' }, t('recordActions.nothingNow', { label: d.label.toLowerCase() })) : null,
    off.length ? h('details', { class: 'ab-off' }, h('summary', t('recordActions.notAvailable', { list: off.map(([, a]) => a.label).join(', ') })),
      h('ul', off.map(([, a]) => h('li', h('b', a.label), ' ', !d.order && a.away ? t('recordActions.noOrder') : a.why)))) : null),
    x ? panel(c, d, x, base) : null];
}

function panel(c, d, x, base) {
  const a = actionOf(d.obj, x.kind);
  if (!a || a.away) return null;
  const sub = [d.title, d.status].filter(Boolean).join(' · '), back = () => hooks.go(base);
  const close = h('button', { class: 'ghost', 'aria-label': t('common.close'), onclick: back }, '✕');
  if (x.result) return shell({ label: t('recordActions.done', { label: a.label }), title: t('recordActions.done', { label: a.label }), sub, close, tone: 'done', body: h('div', { role: 'status' }, changesTable(x.result, d, x, a)),
    foot: [h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: back }, t('recordActions.doneButton'))] });
  if (!a.can(d)) return shell({ label: a.label, title: a.label, sub, close, tone: 'stop', body: h('p', { class: 'pn-banner warn' }, a.why),
    foot: [h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: back }, t('common.close'))] });
  const f = formOf(x, d), b = a.request(f, d), need = a.missing(f, d, b), fresh = !need && isFresh(x, b);
  // Filled in by Agentforce: what to press next is ringed, as on the chat's approval card.
  const nx = x.fillId ? nextPress({ need, fresh, confirm: x.confirm, busy: x.busy }) : null, next = (k) => nx === k && 'agent-next';
  // An action names its steps, or has a table (what it works on) and controls (its details), as the order page's do.
  const controls = (a.controls?.(f, d, x) || []).filter(Boolean), sum = a.summary?.(f, d, x, b) || null;
  const steps = (a.steps ? a.steps(f, d, x).map(([label, body]) => [label, h('div', { class: 'controls' }, body.filter(Boolean))])
    : [a.table && [a.chooseLabel || t('recordActions.chooseItems'), a.table(f, d)], controls.length && [a.detailsLabel || t('common.details'), h('div', { class: 'controls' }, controls)]]).filter(Boolean);
  // Once a preview matches the inputs, it's the last step, and the footer asks for the agreement and Submit.
  if (fresh) steps.push([t('recordActions.whatChanges'), review([reviewPart(null, changesTable(x.preview.raw, d, x, a))])]);
  return h('section', { class: 'card panel', 'aria-label': a.label },
    h('div', { class: 'panel-head' }, h('div', h('h3', a.label, h('span', { class: 'muted' }, t('recordActions.subSep', { sub }))), h('p', { class: 'muted small' }, a.what)), close),
    x.notes?.length ? h('div', { class: 'note agent-filled', role: 'status' }, h('b', t('recordActions.agentFilledLead')), x.notes.join(' ')) : null,
    steps.map(([label, body], i) => step(i + 1, label, body)),
    h('div', { class: 'pv' },
      h('div', { class: 'pv-foot' }, fresh ? agreeBar({ text: a.confirm, agreed: x.confirm, busy: x.busy, setAgreed: (on) => { x.confirm = on; rerender(); }, close: back, preview: () => preview(c, d), submit: () => submit(c, d), verb: a.label, next }) : [
        h('div', { class: 'pv-est' }, sum ? h('b', sum) : null,
          need ? h('span', { class: ['muted small', next('need')] }, need) : x.preview ? h('span', { class: 'warn small' }, t('recordActions.changedSincePreview')) : null),
        h('button', { class: 'ghost', onclick: back }, t('common.close')),
        h('button', { class: ['primary', next('preview')], disabled: !!need || !!x.busy, onclick: () => preview(c, d) }, x.busy === 'preview' ? t('common.previewing') : t('common.preview'))]),
      x.error ? h('div', { class: 'err', role: 'alert' }, x.error) : null));
}

// From and to, for each change; a case by its number where the page knows it.
function changesTable(r, d, x, a) {
  if (a.money) return rowsTable(a.money(r, d));
  const caseName = (id) => (id && x.cases?.list?.find((k) => k.Id === id)?.CaseNumber) || (id && id === v(d, 'CaseId') ? d.fields.find((fl) => fl.label === 'Case')?.value : null) || id;
  const shown = (ch, val) => (ch.label === 'Case' ? caseName(val) : val);
  return rowsTable((r.changes || []).map((ch) => [ch.label, ch.label === 'Note' ? h('span', { class: 'note-text' }, ch.to)
    : [ch.from != null && ch.from !== '' ? [ch.label === 'Status' ? pill(ch.from) : h('span', { class: 'muted' }, String(shown(ch, ch.from))), ' → '] : null,
      ch.label === 'Status' ? pill(ch.to) : h('b', String(shown(ch, ch.to)))]]));
}
