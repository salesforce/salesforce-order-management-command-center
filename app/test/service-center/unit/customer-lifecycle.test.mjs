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
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from '../../support/fake-dom.mjs';
installDom();
const { S, hooks } = await import('../../../public/service-center/ui.js');
const { clearCustomerSession, loadCustomer, refreshCustomer, recent, setIdentity, identity, brief, briefText } = await import('../../../public/service-center/customer.js');
const pending = [], storage = new Map();
let renders;
const keys = ['svc', 'acct', 'conv', 'cases', 'exc', 'years', 'links'];
beforeEach(() => {
  pending.length = 0; storage.clear(); renders = 0; S.convOpen = new Map();
  globalThis.sessionStorage = {
    get length() { return storage.size; },
    key: (i) => [...storage.keys()][i],
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: (k) => storage.delete(k),
  };
  hooks.render = () => { renders++; }; hooks.go = () => {};
  hooks.j = (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject }));
});
const settle = (batch, id) => batch.forEach((p, i) => p.resolve(i === 0 ? { account: { Id: id, Name: `Customer ${id}` }, orders: [] } : { tag: `${id}-${i}` }));

test('Customers lifecycle: all seven reads start independently and opening another customer clears transcripts', async () => {
  S.convOpen.set('old', { entries: [] }); const done = loadCustomer('A');
  assert.equal(pending.length, 7); assert.equal(S.convOpen.size, 0);
  assert.equal(S.cust.svc, null); assert.deepEqual(S.cust.err, {});
  assert.deepEqual(pending.map((x) => x.url), ['/api/service/customer/A', '/api/account/A', '/api/cs/conversations/A', '/api/cs/cases/A', '/api/cs/exceptions/A', '/api/cs/years/A', '/api/cs/paylinks/A']);
  settle(pending, 'A'); await done; assert.equal(recent()[0].accountId, 'A');
});
for (const failed of keys) test(`Customers lifecycle: failed ${failed} read does not hide the other six datasets`, async () => {
  const done = loadCustomer('A');
  pending.forEach((p, i) => keys[i] === failed ? p.reject(new Error(`${failed} unavailable`)) : p.resolve(i === 0 ? { account: { Id: 'A', Name: 'A' } } : { ready: true }));
  await done; assert.equal(S.cust[failed], null); assert.match(S.cust.err[failed], /unavailable/);
  for (const k of keys.filter((x) => x !== failed)) assert.ok(S.cust[k]);
});
for (const failure of [false, true]) test(`Customers lifecycle: all stale ${failure ? 'errors' : 'responses'} are ignored after switching customer`, async () => {
  const old = loadCustomer('A'), next = loadCustomer('B'); settle(pending.slice(7), 'B'); await next;
  const before = renders;
  if (failure) pending.slice(0, 7).forEach((p) => p.reject(new Error('Old outage'))); else settle(pending.slice(0, 7), 'A');
  await old; assert.equal(S.cust.id, 'B'); assert.equal(S.cust.svc.account.Id, 'B'); assert.deepEqual(S.cust.err, {}); assert.equal(renders, before);
  assert.deepEqual(recent().map((r) => r.accountId), ['B']);
});
test('Customers lifecycle: refresh preserves failed datasets and replaces successful ones without rereading conversations', async () => {
  const initial = loadCustomer('A'); settle(pending, 'A'); await initial;
  const oldAccount = S.cust.acct, oldConv = S.cust.conv;
  const refresh = refreshCustomer(), batch = pending.slice(7); assert.equal(batch.length, 6);
  assert.equal(batch.some((p) => p.url.includes('conversations')), false);
  batch.forEach((p, i) => i === 1 ? p.reject(new Error('Offline')) : p.resolve({ refreshed: true }));
  await refresh; assert.equal(S.cust.acct, oldAccount); assert.equal(S.cust.conv, oldConv); assert.equal(S.cust.svc.refreshed, true);
});
test('Customers lifecycle: pending refresh cannot replace a newly selected customer', async () => {
  const initial = loadCustomer('A'); settle(pending, 'A'); await initial;
  const refresh = refreshCustomer(), batch = pending.slice(7); const next = loadCustomer('B'); settle(pending.slice(13), 'B'); await next;
  batch.forEach((p) => p.resolve({ old: true })); await refresh;
  assert.equal(S.cust.svc.account.Id, 'B'); assert.equal(S.cust.svc.old, undefined);
});
test('Customers lifecycle: disconnect clears Service storage and ignores late customer data', async () => {
  storage.set('omsvc.recent', '[]');
  storage.set('other.preference', 'kept');
  setIdentity('A', 'checked');
  const old = loadCustomer('A');
  S.convOpen.set('old', { entries: [] });
  clearCustomerSession();
  const before = renders;
  settle(pending, 'A');
  await old;
  assert.equal(S.cust, null);
  assert.equal(S.convOpen.size, 0);
  assert.equal(renders, before);
  assert.deepEqual([...storage], [['other.preference', 'kept']]);
});
test('Customers identity: missing corrupt and unavailable storage stay usable and retain only identifiers', () => {
  assert.equal(identity('A'), null); storage.set('omsvc.verified', '{broken'); assert.equal(identity('A'), null);
  storage.clear(); setIdentity('A', 'checked'); assert.equal(identity('A'), 'checked');
  for (let i = 0; i < 55; i++) setIdentity(`ID${i}`, 'created');
  const all = JSON.parse(storage.get('omsvc.verified')); assert.equal(Object.keys(all).length, 50); assert.equal(all.ID54, 'created'); assert.equal(all.A, undefined);
  globalThis.sessionStorage = { getItem() { throw new Error('Denied'); }, setItem() { throw new Error('Denied'); } };
  assert.doesNotThrow(() => setIdentity('A', 'skipped')); assert.equal(identity('A'), null); assert.deepEqual(recent(), []);
});
test('Customers summary: missing details zero values and unsafe text produce readable plain text', () => {
  assert.deepEqual(brief({}).lines, []);
  const c = { svc: { account: { Name: '<b>Caller</b>', IsPersonAccount: true }, orders: [], attention: {} }, acct: { value: { orders: 0, spend: 0, aov: null }, returns: { n: 0, rate: null }, loyalty: { members: [] } }, conv: { items: [] } };
  const text = briefText(c); assert.match(text, /<b>Caller<\/b>/); assert.doesNotMatch(text, /NaN|undefined|Infinity/); assert.match(text, /never returned/i);
});

const { recent: recentHistory } = await import('../../../public/service-center/horizons.js');
test('Customers recent history: exact 90-day boundary includes each supported kind and excludes older missing and already-shown records', (t) => {
  const now = Date.UTC(2026, 9, 23, 15), day = 86400000; t.mock.method(Date, 'now', () => now);
  const edge = new Date(now - 90 * day).toISOString(), old = new Date(now - 90 * day - 1).toISOString();
  const c = { id: 'A', svc: { orders: [
    { Id: 'EDGE', OrderNumber: 'Edge order', OrderedDate: edge, GrandTotalAmount: 0 },
    { Id: 'OLD', OrderNumber: 'Old order', OrderedDate: old },
    { Id: 'SHOWN', OrderNumber: 'Already shown', OrderedDate: edge },
    { Id: 'UNDATED', OrderNumber: 'Undated order' },
  ], returns: { list: [{ Id: 'RET', ReturnOrderNumber: 'Edge return', CreatedDate: edge, GrandTotalAmount: 0 }, { Id: 'OLDRET', ReturnOrderNumber: 'Old return', CreatedDate: old }] } },
    conv: { items: [{ id: 'CHAT', kind: 'chat', title: 'Edge chat', at: edge }, { id: 'OLDCHAT', kind: 'chat', title: 'Old chat', at: old }, { id: 'CASECONV', kind: 'case', title: 'Case conversation', at: edge }] },
    cases: { cases: [{ Id: 'CASE', Subject: 'Edge closed case', IsClosed: true, CreatedDate: edge }, { Id: 'OLDCASE', Subject: 'Old closed case', IsClosed: true, CreatedDate: old }, { Id: 'OPEN', Subject: 'Open case', IsClosed: false, CreatedDate: edge }] }, err: {} };
  const root = recentHistory(c, new Set(['SHOWN'])), text = root.textContent;
  for (const wanted of ['Edge order', 'Edge return', 'Edge chat', 'Edge closed case']) assert.ok(text.includes(wanted), wanted);
  for (const absent of ['Old order', 'Already shown', 'Undated order', 'Old return', 'Old chat', 'Case conversation', 'Old closed case', 'Open case']) assert.ok(!text.includes(absent), absent);
  const hrefs = root.all().filter((e) => e.tagName === 'A').map((e) => e.href || e.getAttribute('href'));
  for (const route of ['orders', 'cases', 'exceptions', 'conversations']) assert.ok(hrefs.includes(`#/c/A/${route}`));
  assert.ok(hrefs.includes('#/c/A/r/Account/A')); assert.ok(hrefs.includes('#/c/A/o/EDGE/activity')); assert.ok(hrefs.includes('#/c/A/o/EDGE/timeline'));
});
test('Customers recent history: loading empty and failed conversation data remain distinct and preserve full-list links', () => {
  const c = { id: 'A', svc: { orders: [], returns: null }, conv: null, cases: null, err: {} };
  let root = recentHistory(c); assert.ok(root.all().some((e) => e.classList.contains('sk')));
  c.conv = { items: [] }; c.cases = { cases: [] }; root = recentHistory(c);
  assert.equal(root.all().some((e) => e.classList.contains('sk')), false); assert.ok(root.textContent.length);
  c.err.conv = 'Conversations offline'; root = recentHistory(c); assert.match(root.textContent, /Conversations offline/);
  assert.equal(root.all().filter((e) => e.tagName === 'NAV').length, 1);
});
test('Customers recent history: six-conversation preview preserves full-list count and plain text', () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: `CHAT${i}`, kind: 'chat', title: `<b>Chat ${i}</b>`, at: new Date().toISOString() }));
  const root = recentHistory({ id: 'A', svc: { orders: [] }, conv: { items }, cases: { cases: [] }, err: {} });
  assert.equal(root.all().filter((e) => e.classList.contains('tl')).length, 6);
  assert.match(root.textContent, /<b>Chat 0<\/b>/); assert.ok(root.textContent.includes('8 conversations'));
});
