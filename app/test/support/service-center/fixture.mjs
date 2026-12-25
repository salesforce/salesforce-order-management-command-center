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
// One sample org per test. No browser globals, network, shared state or real Salesforce credentials.
import { createDemo } from '../../../public/service-center/demo.js';
import { T0 } from '../../../tools/browser-kit.mjs';

const matches = (match, call) => typeof match === 'function' ? match(call) : call.path === match;
function queueHeldResponse(rules, pending, match) {
  let release, started;
  const gate = { promise: new Promise((resolve) => { release = resolve; }) };
  const control = { started: new Promise((resolve) => { started = resolve; }), release };
  rules.push({ match, answer: async (call) => {
    pending.add(gate); started(call);
    try { return await gate.promise; } finally { pending.delete(gate); }
  } });
  gate.release = release;
  return control;
}

export function createServiceFixture({ operations = [], demo = createDemo({ now: T0, latency: false }) } = {}) {
  const calls = [], problems = [], rules = [], pending = new Set(), waiters = new Set();
  let closed = false;
  const fail = (message) => { problems.push(message); return { status: 500, json: { error: message } }; };
  const respondNext = (match, response) => { rules.push({ match, answer: () => structuredClone(response) }); };
  // Unlike respondNext, answers every matching request, for a state the page may read more than once.
  const respondAlways = (match, response) => { rules.push({ match, always: true, answer: () => structuredClone(response) }); };
  const holdNext = (match) => queueHeldResponse(rules, pending, match);
  function waitForRequest(match) {
    const call = calls.find((c) => matches(match, c));
    if (call) return Promise.resolve(call);
    if (closed) return Promise.reject(new Error('Service fixture is closed'));
    return new Promise((resolve, reject) => waiters.add({ match, resolve, reject }));
  }
  async function handle({ path, method = 'GET', body = null }) {
    if (closed) return { status: 503, json: { error: 'Service fixture is closed' } };
    const url = new URL(path, 'http://fixture.invalid');
    let parsed;
    try { parsed = typeof body === 'string' ? JSON.parse(body) : structuredClone(body); }
    catch { return fail('Invalid fixture JSON body'); }
    const call = { path: url.pathname + url.search, pathname: url.pathname, method, body: parsed };
    calls.push(call);
    for (const waiter of waiters) if (matches(waiter.match, call)) { waiters.delete(waiter); waiter.resolve(call); }
    // Writes must be explicitly named by the test, even when a response override would otherwise match.
    if (!url.pathname.startsWith('/api/') || !(method === 'GET' || method === 'POST' && url.pathname === '/api/cs/action' && operations.includes(parsed?.op)))
      return fail(`Unexpected fixture request: ${method} ${call.path}${parsed?.op ? ' (' + parsed.op + ')' : ''}`);
    try {
      // A queued one-shot answer (respondNext, holdNext) comes before a standing one (respondAlways) for the same request.
      const hit = (always) => rules.findIndex((r) => !r.always === !always && matches(r.match, call));
      // Each rule's matcher runs once per kind: a stateful matcher (one that counts calls) must not be evaluated twice.
      const queued = hit(false);
      const index = queued >= 0 ? queued : hit(true);
      const override = index < 0 ? null : await (rules[index].always ? rules[index] : rules.splice(index, 1)[0]).answer(call);
      if (override) return override;
      const json = url.pathname === '/api/status'
        ? { connected: true, username: 'fixture@example.com', instanceUrl: 'https://fixture.my.salesforce.com' }
        : await demo.route(call.path, { method, ...(body != null && { body: JSON.stringify(parsed) }) });
      return { status: 200, json };
    } catch (e) { return { status: e.code || e.status || 500, json: { error: e.message } }; }
  }
  function dispose() {
    closed = true;
    for (const gate of pending) gate.release({ status: 503, json: { error: 'Service fixture is closed' } });
    for (const waiter of waiters) waiter.reject(new Error('Service fixture is closed'));
    waiters.clear(); rules.length = 0;
  }
  return { calls, problems, respondNext, respondAlways, holdNext, waitForRequest, handle, dispose };
}
