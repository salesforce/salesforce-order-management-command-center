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
// The record pages' actions (om-actions-records.js) through the gate, against a fake transport that refuses anything the gate
// wouldn't permit: each write keeps its one shape, bad input and statuses the app never sets fail before anything is sent, and
// the sample org (?demo=1) applies each one so the record page shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { createActions, permitted, recordWrite, allowed, WAREHOUSE_STATUS, RETURN_NOT_SET } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";
import { fakeOrg } from "../../support/fake-org.mjs";
import { createDemo } from "../../../public/service-center/demo.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), PE = id18('0PE', 1), CASE = id18('500', 1), ACC = id18('001', 1), FO = id18('0a3', 1), RO = id18('0RO', 1), RL1 = id18('0RL', 1), RL2 = id18('0RL', 2), INV = id18('3tt', 1), CM = id18('50g', 1);
const V = '/services/data/v68.0/sobjects/';
const MODIFIED = '2026-12-10T18:00:00.000Z';

function fake(answer = () => ({ status: 204, body: null }), fulfillmentOrderState = async () => ({ status: 'Allocated', category: 'ACTIVATED', modifiedAt: MODIFIED })) {
  const calls = [];
  const send = async (method, path, body, scope) => {
    assert.ok(permitted(method, path, body), `not permitted: ${method} ${path} ${JSON.stringify(body)}`);
    calls.push({ method, path, body, ...(scope && { scope }) });
    return answer({ method, path, body, scope });
  };
  return { run: createActions({ send: relayChecked(send), version: '68.0', fulfillmentOrderState }).run, calls };
}

test('the record writes keep their one shape each, and nothing near them is permitted', () => {
  assert.ok(recordWrite('PATCH', `/sobjects/ProcessException/${PE}`, { Status: 'Resolved', Description: 'a\n\nb', CaseId: CASE }));
  assert.ok(!recordWrite('PATCH', `/sobjects/ProcessException/${PE}`, { Status: 'Resolved', OwnerId: ACC }), 'only status, note and case');
  assert.ok(!recordWrite('PATCH', `/sobjects/ProcessException/${PE}`, {}));
  assert.ok(!recordWrite('PATCH', `/sobjects/ProcessException/${PE}`, { Status: "Resolved'; DELETE" }));
  assert.ok(!recordWrite('PATCH', `/sobjects/ProcessException/${PE}`, { CaseId: '@{case.id}' }), 'a reference only inside the composite');
  for (const s of ['Fulfilled', 'Cancelled', 'Rejected', 'Closed', 'Shipped']) assert.ok(!recordWrite('PATCH', `/sobjects/FulfillmentOrder/${FO}`, { Status: s }), s);
  assert.ok(recordWrite('PATCH', `/sobjects/FulfillmentOrder/${FO}`, { Status: 'Pick Complete' }));
  assert.ok(!recordWrite('PATCH', `/sobjects/FulfillmentOrder/${FO}`, { Status: 'Pick Complete', FulfilledFromLocationId: ACC }));
  assert.ok(!recordWrite('PATCH', `/sobjects/Case/${CASE}`, { Status: 'Closed' }));
  assert.ok(allowed('POST', `/commerce/order-management/order-summaries/${OS}/async-actions/ensure-funds-async`));
  const kase = (body = { Subject: 'Stuck', AccountId: ACC }, pe = { CaseId: '@{case.id}', Status: 'Triaged' }) => ({ allOrNone: true, compositeRequest: [
    { method: 'POST', url: `${V}Case`, referenceId: 'case', body }, { method: 'PATCH', url: `${V}ProcessException/${PE}`, referenceId: 'pe', body: pe }] });
  assert.ok(recordWrite('POST', '/composite', kase()));
  assert.ok(!recordWrite('POST', '/composite', kase({ Subject: 'Stuck', AccountId: ACC, OwnerId: ACC })), 'only the case fields');
  assert.ok(!recordWrite('POST', '/composite', kase({ Subject: ' ', AccountId: ACC })), 'a case has a subject');
  assert.ok(!recordWrite('POST', '/composite', kase(undefined, { CaseId: CASE })), 'tied to the case it makes');
  const q = (n, i = 1) => ({ method: 'PATCH', url: `${V}ReturnOrderLineItem/${RL1}`, referenceId: `q${i}`, body: { QuantityExpected: n } });
  assert.ok(recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [q(1)] }));
  assert.ok(!recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [q(0)] }), 'at least one');
  assert.ok(!recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [q(1.5)] }));
  assert.ok(!recordWrite('POST', '/composite', { allOrNone: false, compositeRequest: [q(1)] }));
  assert.ok(!recordWrite('POST', '/composite', { allOrNone: true, compositeRequest: [{ ...q(1), body: { QuantityExpected: 1, ReasonForReturn: 'x' } }] }));
});

test('an exception’s status and note go in one write, the note on the end of what was there', async () => {
  const { run, calls } = fake();
  const b = { exceptionId: PE, from: { status: 'New', description: 'No stock at Dallas.' }, status: 'Resolved', note: 'Stock arrived.\nReallocated.' };
  const p = await run({ op: 'exception.preview', ...b });
  assert.deepEqual([calls.length, p.changes.map((c) => [c.label, c.from, c.to])], [0, [['Status', 'New', 'Resolved'], ['Note', null, 'Stock arrived.\nReallocated.']]]);
  await assert.rejects(run({ op: 'exception.submit', ...b }), /confirm/);
  await run({ op: 'exception.submit', ...b, confirm: true });
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].method, calls[0].path, calls[0].body.Status], ['PATCH', `/sobjects/ProcessException/${PE}`, 'Resolved']);
  assert.match(calls[0].body.Description, /^No stock at Dallas\.\n\n\d{4}-\d\d-\d\d \d\d:\d\d UTC: Stock arrived\.\nReallocated\.$/);
});

test('record notes retain line breaks while subjects and notes replace other controls', async () => {
  const { run, calls } = fake();
  const preview = await run({ op: 'exception.preview', exceptionId: PE, from: { description: '' },
    note: ' First\r\nSecond\rThird\u0000\tFourth\u007f😀 ', newCase: { subject: ' Subject\u0000\nName ', accountId: ACC } });
  assert.equal(preview.changes.find((c) => c.label === 'Note').to, 'First\nSecond\nThird  Fourth 😀');
  assert.equal(preview.changes.find((c) => c.label === 'Case').to, 'New case: Subject  Name');
  await assert.rejects(run({ op: 'exception.preview', exceptionId: PE, note: 'x'.repeat(2001) }), /Note is too long/);
  await assert.rejects(run({ op: 'exception.preview', exceptionId: PE, newCase: { subject: 'x'.repeat(256), accountId: ACC } }), /Case subject is too long/);
  assert.equal(calls.length, 0);
});

test('a new case for an exception is made and tied in one all-or-nothing request; a case and a new case can’t both be asked', async () => {
  const { run, calls } = fake(() => ({ status: 200, body: { compositeResponse: [{ referenceId: 'case', httpStatusCode: 201, body: { id: CASE } }, { referenceId: 'pe', httpStatusCode: 204, body: null }] } }));
  const r = await run({ op: 'exception.submit', exceptionId: PE, from: { status: 'New' }, newCase: { subject: 'Stuck order', priority: 'High', accountId: ACC }, confirm: true });
  assert.equal(r.caseId, CASE);
  assert.deepEqual(calls[0].body.compositeRequest.map((s) => [s.method, s.referenceId, s.body]), [['POST', 'case', { Subject: 'Stuck order', AccountId: ACC, Priority: 'High' }], ['PATCH', 'pe', { CaseId: '@{case.id}' }]]);
  await assert.rejects(run({ op: 'exception.preview', exceptionId: PE, caseId: CASE, newCase: { subject: 'x', accountId: ACC } }), /not both/);
  await assert.rejects(run({ op: 'exception.preview', exceptionId: PE, from: {} }), /Change the status, add a note, or tie it/);
  assert.equal(calls.length, 1);
});

test('statuses the app never sets are refused before anything is sent', async () => {
  const { run, calls } = fake();
  await assert.rejects(run({ op: 'fostatus.preview', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Cancelled' }), /Cancel items/);
  await assert.rejects(run({ op: 'fostatus.preview', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Fulfilled' }), /warehouse/);
  await assert.rejects(run({ op: 'rostatus.preview', returnOrderId: RO, from: { status: 'Submitted' }, status: 'Closed' }), /Receive it instead/);
  await assert.rejects(run({ op: 'rostatus.preview', returnOrderId: RO, from: { status: 'Submitted' }, status: 'Pending Exchange' }), /exchange/);
  await assert.rejects(run({ op: 'roexpected.preview', returnOrderId: RO, lines: [{ id: RL1, from: 2, quantity: 2 }] }), /only go down/);
  assert.equal(calls.length, 0);
  await run({ op: 'fostatus.submit', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Pick Complete', confirm: true });
  await run({ op: 'roexpected.submit', returnOrderId: RO, lines: [{ id: RL1, from: 3, quantity: 1, name: 'Tee' }, { id: RL2, from: 2, quantity: 1, name: 'Cap' }], confirm: true });
  assert.deepEqual(calls.map((c) => [c.method, c.path]), [['PATCH', `/sobjects/FulfillmentOrder/${FO}`], ['POST', '/composite']]);
  assert.deepEqual(calls[0].scope, { fulfillmentStatus: 'Allocated', fulfillmentModifiedAt: MODIFIED });
  assert.deepEqual(calls[1].body.compositeRequest.map((s) => [s.referenceId, s.body.QuantityExpected]), [['q1', 1], ['q2', 1]]);
});

test('fulfillment status rejects a regression and reports a conflict from the conditional write', async () => {
  const edit = { op: 'fostatus.submit', fulfillmentOrderId: FO, status: 'Assigned', from: { status: 'Pack Complete' }, confirm: true };
  const advanced = fake(undefined, async () => ({ status: 'Pack Complete', category: 'FULFILLING', modifiedAt: MODIFIED }));
  await assert.rejects(advanced.run(edit), { code: 409, message: /not supported/ });
  assert.deepEqual(advanced.calls, []);
  const unversioned = fake(undefined, async () => ({ status: 'Allocated', category: 'ACTIVATED' }));
  await assert.rejects(unversioned.run({ ...edit, from: { status: 'Allocated' } }), { code: 503, message: /version/ });
  assert.deepEqual(unversioned.calls, []);
  const conflicts = [
    { status: 409, body: [{ errorCode: 'FULFILLMENT_STATUS_CHANGED', message: 'The fulfillment order changed. Reopen it and preview again.' }] },
    { status: 412, body: [] },
  ];
  for (const response of conflicts) {
    const changed = fake(() => response);
    await assert.rejects(changed.run({ ...edit, from: { status: 'Allocated' } }), { code: 409, message: /order changed/ });
    assert.deepEqual(changed.calls, [{
      method: 'PATCH', path: `/sobjects/FulfillmentOrder/${FO}`, body: { Status: 'Assigned' },
      scope: { fulfillmentStatus: 'Allocated', fulfillmentModifiedAt: MODIFIED },
    }]);
  }
});

test('fulfillment status changes depend on a fresh read before preview and submit', async () => {
  let row = { Status: 'Allocated', StatusCategory: 'ACTIVATED' };
  const { core, soql } = fakeOrg({
    queries: [[/FROM FulfillmentOrder WHERE Id = /, () => row ? [row] : []]],
  });
  const { run, calls } = fake(undefined, core.fulfillmentOrderState);
  const edit = { fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Pick Complete' };
  const preview = await run({ ...edit, op: 'fostatus.preview' });
  assert.deepEqual(preview.changes, [{ label: 'Status', from: 'Allocated', to: 'Pick Complete' }]);
  row = { Status: 'Assigned', StatusCategory: 'FULFILLING' };
  await assert.rejects(() => run({ ...edit, op: 'fostatus.submit', confirm: true }), { code: 409, message: /status changed/ });
  await assert.rejects(() => run({ ...edit, from: { status: 'Assigned' }, status: 'Allocated', op: 'fostatus.submit', confirm: true }), { code: 409, message: /not supported/ });
  row = { Status: 'Complete', StatusCategory: 'CLOSED' };
  await assert.rejects(() => run({ ...edit, from: { status: 'Complete' }, op: 'fostatus.submit', confirm: true }), { code: 409 });
  row = null;
  await assert.rejects(() => run({ ...edit, op: 'fostatus.submit', confirm: true }), { code: 503 });
  assert.deepEqual(soql(), Array(5).fill(`SELECT Status, StatusCategory, LastModifiedDate FROM FulfillmentOrder WHERE Id = '${FO}' LIMIT 1`));
  assert.deepEqual(calls, []);
});

test('an expired or blocked session during a fulfillment status read keeps the sign-in response', async () => {
  const edit = { op: 'fostatus.submit', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Pick Complete', confirm: true };
  const expired = Object.assign(new Error('fixture read error'), { httpStatus: 401 });
  const refused = Object.assign(new Error('This org is blocked'), { code: 409, orgBlocked: true });
  for (const [error, expected] of [[expired, { code: 401, message: 'Your session has expired. Sign in again.' }], [refused, { code: 409, orgBlocked: true }]]) {
    const { core } = fakeOrg({ queries: [[/FROM FulfillmentOrder WHERE Id = /, () => { throw error; }]] });
    const { run, calls } = fake(undefined, core.fulfillmentOrderState);
    await assert.rejects(() => run(edit), expected);
    assert.deepEqual(calls, []);
  }
});

test('a missing or failing fulfillment status provider returns a generic refusal', async () => {
  const edit = { op: 'fostatus.submit', fulfillmentOrderId: FO, from: { status: 'Allocated' }, status: 'Pick Complete', confirm: true };
  for (const read of [null, async () => { throw new Error('fixture read error'); }]) {
    const { run, calls } = fake(undefined, read);
    await assert.rejects(() => run(edit), { code: 503, message: 'The current fulfillment order status could not be verified. Try again.' });
    assert.deepEqual(calls, []);
  }
});

test('collecting an invoice and refunding a credit memo run Order Management’s own Ensure Funds and Ensure Refunds', async () => {
  const { run, calls } = fake(() => ({ status: 200, body: { backgroundOperationId: 'op1' } }));
  await assert.rejects(run({ op: 'collect.preview', orderSummaryId: OS, invoiceId: INV, balance: 0 }), /no balance/);
  const r = await run({ op: 'collect.submit', orderSummaryId: OS, invoiceId: INV, balance: 25, confirm: true });
  await run({ op: 'memorefund.submit', orderSummaryId: OS, creditMemoId: CM, balance: 8.5, confirm: true });
  assert.equal(r.operationId, 'op1');
  assert.deepEqual(calls.map((c) => [c.path.split('/').pop(), c.body]), [['ensure-funds-async', { invoiceId: INV }], ['ensure-refunds-async', { creditMemoId: CM }]]);
});

test('the record page refuses the same statuses the gate does: one rule, in om-rules.js', async () => {
  const rules = await import("../../../public/shared/data/om-rules.js"), src = readFileSync(new URL("../../../public/service-center/record-actions.js", import.meta.url), 'utf8');
  assert.equal(WAREHOUSE_STATUS, rules.WAREHOUSE_STATUS);
  assert.equal(RETURN_NOT_SET, rules.RETURN_NOT_SET);
  assert.match(src, /import \{ RETURN_NOT_SET, fulfillmentStatusAllowed \} from '\.\.\/om-rules\.js';/);
  const { RECORD_ACTIONS } = await import('../../../public/service-center/record-actions.js');
  const choices = ['Allocated', 'Pick Complete', 'Pack Complete', 'Fulfilled', 'Custom'];
  const fo = (status, category, statuses = choices) => ({ status, edit: { values: { StatusCategory: category }, statuses } });
  assert.ok(RECORD_ACTIONS.FulfillmentOrder.fostatus.can(fo('Draft', 'DRAFT')));
  assert.ok(!RECORD_ACTIONS.FulfillmentOrder.fostatus.can(fo('Pick Complete', 'FULFILLING', ['Allocated', 'Fulfilled', 'Custom'])));
  assert.ok(!RECORD_ACTIONS.FulfillmentOrder.fostatus.can(fo('Pack Complete', 'FULFILLING', ['Assigned', 'Pick Complete'])));
  assert.ok(!RECORD_ACTIONS.FulfillmentOrder.fostatus.can(fo('Fulfilled', 'CLOSED')));
});

test('the sample org applies each write, and the record page reads it back', async () => {
  const demo = createDemo({ latency: false }), act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) }), rec = (o, id) => demo.route(`/api/cs/record/${o}/${id}`);
  const acc = 'DACC00000000001', ex = (await demo.route(`/api/cs/exceptions/${acc}`)).groups[0].rows[0];
  let pe = await rec('ProcessException', ex.id);
  await act({ op: 'exception.submit', exceptionId: pe.id, from: { status: pe.status, description: pe.edit.values.Description }, status: 'Resolved', newCase: { subject: 'Stuck order', accountId: pe.accountId }, confirm: true });
  pe = await rec('ProcessException', ex.id);
  const kase = pe.fields.find((f) => f.label === 'Case');
  assert.deepEqual([pe.status, kase.obj], ['Resolved', 'Case']);
  assert.ok((await demo.route(`/api/cs/cases/${acc}`)).cases.some((k) => k.Id === kase.id && k.Subject === 'Stuck order'), 'the new case is the customer’s');

  const fo = await rec('FulfillmentOrder', 'DFO000000000002');
  const foEdit = { fulfillmentOrderId: fo.id, from: { status: fo.status }, status: 'Pick Complete' };
  await act({ ...foEdit, op: 'fostatus.preview' });
  await act({ ...foEdit, op: 'fostatus.submit', confirm: true });
  assert.equal((await rec('FulfillmentOrder', fo.id)).status, 'Pick Complete');
  await assert.rejects(() => act({ ...foEdit, op: 'fostatus.submit', confirm: true }), { code: 409 });

  // A return order of two, brought down to one, then cancelled with a note.
  const d = await demo.route('/api/cs/order/DOS000000000056'), l = d.lines.find((x) => x.returnable >= 2); // Northwind's shipped order of ten
  const made = await act({ op: 'rma.submit', orderSummaryId: d.order.Id, reason: 'Wrong size', lines: [{ id: l.id, quantity: 2 }], confirm: true });
  let ro = await rec('ReturnOrder', made.returnOrderId);
  await act({ op: 'roexpected.submit', returnOrderId: ro.id, orderSummaryId: d.order.Id, lines: [{ id: ro.edit.lines[0].id, from: 2, quantity: 1, name: l.name }], confirm: true });
  ro = await rec('ReturnOrder', made.returnOrderId);
  assert.equal(ro.edit.lines[0].expected, 1);
  await act({ op: 'rostatus.submit', returnOrderId: ro.id, from: { status: ro.status, description: '' }, status: 'Canceled', note: 'Keeping it', confirm: true });
  ro = await rec('ReturnOrder', made.returnOrderId);
  assert.equal(ro.status, 'Canceled');
  assert.match(ro.edit.values.Description, /UTC: Keeping it$/);
});

test('collecting an invoice holds the balance to an amount and needs the order, the invoice and a confirmation', async () => {
  for (const balance of [0, -5, '', null, 'abc', NaN]) {
    const { run, calls } = fake();
    await assert.rejects(run({ op: 'collect.preview', orderSummaryId: OS, invoiceId: INV, balance }), /no balance|0 or more/, `${balance} is refused`);
    assert.equal(calls.length, 0);
  }
  for (const [b, re] of [[{ orderSummaryId: 'x', invoiceId: INV }, /Bad order Id/], [{ orderSummaryId: OS, invoiceId: 'x' }, /Bad invoice Id/],
    [{ invoiceId: INV }, /Bad order Id/], [{ orderSummaryId: OS }, /Bad invoice Id/]]) {
    const { run, calls } = fake();
    await assert.rejects(run({ op: 'collect.submit', balance: 25, confirm: true, ...b }), re);
    assert.equal(calls.length, 0);
  }
  const { run, calls } = fake(() => ({ status: 200, body: { backgroundOperationId: 'op1' } }));
  const preview = await run({ op: 'collect.preview', orderSummaryId: OS, invoiceId: INV, balance: 25 });
  await assert.rejects(run({ op: 'collect.submit', orderSummaryId: OS, invoiceId: INV, balance: 25 }), /confirm/);
  await assert.rejects(run({ op: 'collect.submit', orderSummaryId: OS, invoiceId: INV, balance: 25, confirm: false }), /confirm/);
  assert.equal(preview.amount, 25);
  assert.equal(calls.length, 0, 'neither a preview nor an unconfirmed submit reached Order Management');
});

// ---- The record page's own availability, validation and request rules (what each action's panel enforces before a gate call) ----
globalThis.document ??= { activeElement: null, querySelector: () => null };
const { RECORD_ACTIONS: PAGE, recordStatuses } = await import('../../../public/service-center/record-actions.js');
const rec = (obj, status, values, edit = {}) => ({ obj, id: 'X1', status, accountId: 'ACC1', order: { id: 'OS1' }, fields: [], edit: { values, statuses: [], ...edit } });

test('exception status offers every status but its own, and a note-only or case write names no status', () => {
  const d = rec('ProcessException', 'New', { Description: 'Was', CaseId: null }, { statuses: ['New', 'Triaged', 'Resolved'] });
  const { exstatus, exnote, excase } = PAGE.ProcessException;
  assert.ok(exstatus.can(d) && exnote.can(d) && excase.can(d));
  const f = { ...exstatus.init(d), status: 'Triaged', note: 'why' };
  assert.deepEqual(exstatus.request(f, d), { op: 'exception.preview', exceptionId: 'X1', from: { status: 'New', description: 'Was', caseId: null }, status: 'Triaged', note: 'why' });
  assert.equal(exstatus.missing({ ...f, status: '' }, d), 'Choose the new status.');
  assert.equal(exstatus.missing(f, d), null);
  assert.equal('status' in exnote.request({ ...exnote.init(d), note: 'n' }, d), false);
  assert.ok(exnote.missing({ note: ' \n ' }, d), 'a blank note is missing');
});

test('tying an exception to a case holds it to one case, a subject for a new one, and a customer to make it for', () => {
  const tiedTo = rec('ProcessException', 'New', { Description: '', CaseId: 'C1' });
  const free = rec('ProcessException', 'New', { Description: '', CaseId: null });
  const { excase } = PAGE.ProcessException;
  assert.ok(excase.missing({ ...excase.init(free), caseId: '' }, free), 'a case must be chosen');
  assert.ok(excase.missing({ ...excase.init(tiedTo), caseId: 'C1' }, tiedTo), 'the case it is already tied to is refused');
  assert.equal(excase.missing({ ...excase.init(tiedTo), caseId: 'C2' }, tiedTo), null);
  assert.ok(excase.missing({ ...excase.init(free), caseMode: 'new', subject: '  ' }, free), 'a new case needs a subject');
  assert.ok(excase.missing({ ...excase.init(free), caseMode: 'new', subject: 'S' }, { ...free, accountId: '' }), 'a new case needs the customer');
  const asked = excase.request({ ...excase.init(free), caseMode: 'new', subject: 'S', priority: 'High', description: 'D', caseId: 'IGNORED' }, free);
  assert.deepEqual(asked.newCase, { subject: 'S', priority: 'High', description: 'D', accountId: 'ACC1' });
  assert.equal('caseId' in asked, false, 'a new case and an existing one are never asked together');
  assert.equal('newCase' in excase.request({ ...excase.init(free), caseId: 'C2' }, free), false);
});

test('a fulfillment order’s status picker offers only forward steps and nothing once it is finished', () => {
  const statuses = ['Draft', 'Allocated', 'Assigned', 'Pick Complete', 'Pack Complete', 'Fulfilled', 'Cancelled', 'Rejected'];
  const open = rec('FulfillmentOrder', 'Allocated', { StatusCategory: 'ACTIVATED' }, { statuses });
  const { fostatus } = PAGE.FulfillmentOrder;
  assert.equal(fostatus.can(open), true);
  assert.deepEqual(recordStatuses('fostatus', open), ['Assigned', 'Pick Complete', 'Pack Complete'], 'no regression, no warehouse step, no cancel');
  assert.deepEqual(recordStatuses('fostatus', rec('FulfillmentOrder', 'Pick Complete', { StatusCategory: 'ACTIVATED' }, { statuses })), ['Pack Complete']);
  const done = rec('FulfillmentOrder', 'Fulfilled', { StatusCategory: 'CLOSED' }, { statuses });
  assert.equal(fostatus.can(done), false);
  assert.ok(fostatus.why.length > 0);
  assert.deepEqual(fostatus.request({ status: 'Assigned' }, open), { op: 'fostatus.preview', fulfillmentOrderId: 'X1', from: { status: 'Allocated', description: '', caseId: null }, status: 'Assigned' });
  assert.ok(fostatus.missing({ status: '' }, open));
});

test('a return can be canceled, or have its status changed to Canceled, only while nothing on it is received', () => {
  const statuses = ['Draft', 'Submitted', 'Approved', 'Received', 'Closed', 'Canceled'];
  const line = (received) => ({ id: 'L1', expected: 2, received, orderItemSummaryId: 'I1' });
  const fresh = rec('ReturnOrder', 'Submitted', { Description: '' }, { statuses, lines: [line(0)] });
  const some = rec('ReturnOrder', 'Submitted', { Description: '' }, { statuses, lines: [line(1)] });
  const closed = rec('ReturnOrder', 'Closed', { Description: '' }, { statuses, lines: [line(0)] });
  const { rocancel, rostatus, ronote } = PAGE.ReturnOrder;
  assert.equal(rocancel.can(fresh), true);
  assert.equal(rocancel.can(some), false, 'received items stop a cancellation');
  assert.equal(rocancel.can(closed), false);
  assert.equal(rocancel.can(rec('ReturnOrder', 'Submitted', {}, { statuses: ['Submitted', 'Approved'], lines: [line(0)] })), false, 'an org with no cancel status can’t cancel');
  assert.ok(rocancel.missing({ note: ' ' }, fresh), 'a reason is needed');
  assert.deepEqual(rocancel.request({ note: 'why' }, fresh), { op: 'rostatus.preview', returnOrderId: 'X1', from: { status: 'Submitted', description: '', caseId: null }, status: 'Canceled', note: 'why' });
  assert.ok(rostatus.missing({ status: 'Canceled', note: '' }, some), 'Canceled through Change status is refused after a receipt');
  assert.equal(rostatus.missing({ status: 'Canceled', note: '' }, fresh), null);
  assert.equal(rostatus.missing({ status: 'Approved', note: '' }, some), null, 'other statuses are not held back by a receipt');
  assert.equal(rostatus.can(closed), false);
  assert.equal(ronote.can(closed), true, 'a note can be added to any return');
  assert.equal('status' in ronote.request({ note: 'n' }, closed), false);
});

test('expected quantities only go down, stay at one or more, and only on lines nothing was received on', () => {
  const lines = [{ id: 'L1', expected: 3, received: 0, orderItemSummaryId: 'I1', name: 'A' }, { id: 'L2', expected: 2, received: 1, orderItemSummaryId: 'I2', name: 'B' }, { id: 'L3', expected: 1, received: 0, orderItemSummaryId: 'I3', name: 'C' }];
  const d = rec('ReturnOrder', 'Submitted', {}, { statuses: ['Submitted'], lines });
  const { roexpected } = PAGE.ReturnOrder;
  assert.equal(roexpected.can(d), true);
  const ask = (qty) => { const f = { qty }, b = roexpected.request(f, d); return { b, need: roexpected.missing(f, d, b) }; };
  assert.deepEqual(ask({}).b.lines, [], 'nothing is sent for what was not changed');
  assert.ok(ask({}).need, 'a lower number is needed');
  const ok = ask({ L1: '1' });
  assert.deepEqual(ok.b.lines, [{ id: 'L1', orderItemSummaryId: 'I1', name: 'A', from: 3, quantity: 1 }]);
  assert.equal(ok.need, null);
  assert.ok(ask({ L1: '0' }).need, 'zero is refused');
  assert.deepEqual(ask({ L1: '3' }).b.lines, [], 'the same number is no change');
  assert.ok(ask({ L1: '4' }).need, 'a higher number is refused');
  assert.equal(roexpected.can(rec('ReturnOrder', 'Closed', {}, { statuses: [], lines })), false);
  assert.equal(roexpected.can(rec('ReturnOrder', 'Submitted', {}, { statuses: [], lines: [lines[1], lines[2]] })), false, 'one unit, or something received, leaves nothing to lower');
});
