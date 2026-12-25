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
// Agentforce and the record pages' own actions (record-actions.js): an exception's status, note or case, a return's status and what
// it expects back, an invoice's or credit memo's balance. A fill sets the panel's inputs from the record's own lists.
// Preview, confirmation and Submit stay with the person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { RECORD_FILLS, parseDirectives } from "../../../public/service-center/agent-fill.js";
import { RECORD_ACTIONS, fillRecordAction, recordApproval, recordOpen } from "../../../public/service-center/record-actions.js";
import { S, hooks } from "../../../public/service-center/ui.js";
import { createDemo } from "../../../public/service-center/demo.js";

globalThis.document ??= { activeElement: null, querySelector: () => null }; // the panels re-render through keepFocus()

test('every record action Agentforce can fill is one the record page has, under the same name and object', () => {
  const own = Object.entries(RECORD_ACTIONS).flatMap(([obj, acts]) => Object.entries(acts).filter(([, a]) => !a.away).map(([k, a]) => [k, { label: a.label, obj }]));
  assert.deepEqual(Object.fromEntries(own), RECORD_FILLS);
  assert.equal(parseDirectives('[[som:fill {"action":"exstatus","status":"Resolved"}]]').items[0].label, 'Fill in Change status on the exception');
});

async function openRecord(obj, id, kind) {
  const demo = createDemo({ latency: false }), sent = [];
  hooks.j = (url, opts) => { if (/\/api\/cs\/action/.test(url)) sent.push(JSON.parse(opts.body)); return demo.route(url, opts); };
  hooks.render = () => {};
  const data = await demo.route(`/api/cs/record/${obj}/${id}`);
  S.cust = { id: data.accountId || 'DACC00000000001', err: {} };
  S.rec = { obj, id, data, error: null, act: { kind, f: null, preview: null, busy: false, error: null, result: null, confirm: false, cases: null } };
  return { demo, data, sent };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('an exception: an Agentforce fill waits for the person to preview, confirm and submit', async () => {
  const { data, sent } = await openRecord('ProcessException', 'DPE000000009101', 'exstatus');
  assert.deepEqual(recordOpen(data).map((x) => x.kind), ['exstatus', 'exnote', 'excase']);
  const r = await fillRecordAction('exstatus', { status: 'resolved', note: 'Moved to Dallas DC, which had stock.' }, 'step1');
  assert.deepEqual(r.notes, []);
  assert.deepEqual([S.rec.act.f.status, S.rec.act.f.note], ['Resolved', 'Moved to Dallas DC, which had stock.']);
  assert.deepEqual(sent, [], 'filling does not preview');
  recordApproval('step1').preview();
  await settle();
  assert.deepEqual(sent.map((b) => b.op), ['exception.preview']);
  const a = recordApproval('step1');
  assert.deepEqual([a.fresh, a.confirm, a.confirmLabel], [true, false, 'I’ve checked this change']);
  assert.equal(recordApproval('step2'), null);
  assert.match((await fillRecordAction('exstatus', { status: 'Done' }, 'step3')).notes[0], /Choose the status/);
});

test('an exception: a new case, or an open one by number; one that isn’t theirs is a note', async () => {
  const { sent } = await openRecord('ProcessException', 'DPE000000009101', 'excase');
  await fillRecordAction('excase', { case: 'new', subject: 'Stock exception on 00035793', priority: 'high' }, 's1');
  assert.deepEqual([S.rec.act.f.caseMode, S.rec.act.f.subject, S.rec.act.f.priority], ['new', 'Stock exception on 00035793', 'High']);
  const open = S.rec.act.cases ? S.rec.act.cases.list : (await hooks.j(`/api/cs/cases/${S.cust.id}`)).cases.filter((k) => !k.IsClosed);
  await fillRecordAction('excase', { case: String(Number(open[0].CaseNumber)) }, 's2');
  assert.equal(S.rec.act.f.caseId, open[0].Id, 'by its number, leading zeros or not');
  assert.match((await fillRecordAction('excase', { case: '99999999' }, 's3')).notes[0], /no open case/);
  await settle();
  assert.deepEqual(sent, [], 'filling a case does not preview');
});

test('a case lookup cannot fill the record form after its scope changes', async () => {
  const { sent } = await openRecord('ProcessException', 'DPE000000009101', 'excase');
  const request = hooks.j;
  let releaseCases;
  const cases = new Promise((resolve) => { releaseCases = resolve; });
  hooks.j = () => cases;
  try {
    const action = S.rec.act;
    let current = true;
    const fill = fillRecordAction('excase', { case: '37' }, 'case-step', () => current);
    current = false;
    releaseCases({ cases: [{ Id: 'case-37', CaseNumber: '00000037', IsClosed: false }] });
    assert.match((await fill).error, /Return to the customer or record/);
    assert.equal(action.f, null);
    assert.equal(recordApproval('case-step'), null);
    assert.deepEqual(sent, []);
  } finally {
    hooks.j = request;
  }
});

test('a return: approved, a note, or cancelled with a reason; an action it can’t take says why', async () => {
  const { data } = await openRecord('ReturnOrder', 'DRO000000000030', 'rostatus');
  await fillRecordAction('rostatus', { status: 'Approved' }, 's1');
  assert.equal(S.rec.act.f.status, 'Approved');
  assert.match((await fillRecordAction('rostatus', { status: 'Received' }, 's2')).notes[0], /Choose the status/, 'Received is what receiving sets, not a status to pick');
  S.rec.act = { kind: 'roexpected', f: null };
  assert.match((await fillRecordAction('roexpected', { lines: [{ item: 'bottle', quantity: 1 }] }, 's3')).error, /down to one/);
  assert.ok(data.edit.lines.every((l) => l.expected === 1));
});

test('the instructions name every record action, and the exception loop ends on the record', () => {
  const bundle = readFileSync(new URL("../../../../org/agent/force-app/main/default/genAiPlannerBundles/OM_Console_Assistant_Classic/OM_Console_Assistant_Classic.genAiPlannerBundle", import.meta.url), 'utf8');
  for (const k of Object.keys(RECORD_FILLS)) assert.ok(new RegExp(`\\b${k}\\b`).test(bundle), `the instructions name ${k}`);
  assert.match(bundle, /exstatus to Resolved with a note/);
  assert.ok(!/Never resolve, close or change the exception itself/.test(bundle));
});

test('Agentforce opens with suggestions for the screen it’s on, from what can be done there now', async () => {
  const { suggestions } = await import("../../../public/service-center/agent.js");
  const demo = createDemo({ latency: false }), rec = (o, id) => demo.route(`/api/cs/record/${o}/${id}`), c = { id: 'DACC00000000001', err: {} };
  assert.deepEqual(suggestions(c, null, await rec('ProcessException', 'DPE000000009101')), ['Diagnose this exception', 'Resolve it with a note', 'Open a case for it', 'Add a note to it']);
  assert.deepEqual(suggestions(c, null, await rec('ReturnOrder', 'DRO000000000030')), ['Approve this return', 'Receive what came back', 'Cancel the return', 'Add a note to it']);
  const fo = suggestions(c, null, await rec('FulfillmentOrder', 'DFO000000000002'));
  assert.ok(fo.includes('Move it to another location') && fo.some((x) => /^Set it to /.test(x)));
  const waiting = await demo.route('/api/cs/order/DOS000000000007'), shipped = await demo.route('/api/cs/order/DOS000000000012');
  assert.ok(suggestions(c, waiting, null, waiting.exceptions.groups).includes('Diagnose the open exceptions'));
  assert.ok(suggestions(c, waiting, null).includes('Cancel an item'));
  assert.ok(!suggestions(c, shipped, null).includes('Cancel an item') && suggestions(c, shipped, null).includes('Return an item'), 'only what the order allows');
  assert.ok([waiting, shipped].every((d) => suggestions(c, d, null).length <= 4));
});

test('Agentforce suggests Take the payment on a short order, and Finish the refund where one is owed', async () => {
  const { suggestions } = await import("../../../public/service-center/agent.js");
  const demo = createDemo({ latency: false }), acc = 'DACC00000000001', c = { id: acc, err: {} }, svc = await demo.route(`/api/service/customer/${acc}`);
  const of = (k) => demo.route(`/api/cs/order/${svc.orders.find((o) => o.money?.flags.some((x) => x.kind === k)).Id}`);
  const short = await of('missing'), over = await of('excess'), paid = await demo.route(`/api/cs/order/${svc.orders.find((o) => !o.money?.flags.length).Id}`);
  assert.equal(suggestions(c, short, null)[0], 'Take the payment for what’s missing');
  assert.ok(suggestions(c, over, null).includes('Finish the refund they’re owed'));
  assert.ok(!suggestions(c, paid, null).some((x) => /payment|refund/i.test(x)), 'not on an order that’s square');
  assert.ok([short, over].every((d) => suggestions(c, d, null).length <= 4));
});
