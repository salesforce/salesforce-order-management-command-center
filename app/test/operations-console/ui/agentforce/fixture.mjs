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
import assert from 'node:assert/strict';
import { loadPlaywright, T0, UI } from '../../../../tools/browser-kit.mjs';
import { demoDash, demoData, demoRecord } from '../../../../public/operations-console/console-demo.js';
import { connected, hold, json, localReads, ready, session } from '../../../support/operations-console/authentication.mjs';

const pw = await loadPlaywright();
export const options = { skip: UI.skip(pw), timeout: 60_000 };
export { ORDER, json } from '../../../support/operations-console/authentication.mjs';
export const CASE = '500000000000001';
export const exceptionCategory = 'FixtureRoutingDelay';
export const caseSubject = 'PrivateFixtureCaseSubject';
export const privateCustomers = [
  { name: 'PrivateFixtureCustomerOne', id: '001000000000101', spend: 612345 },
  { name: 'PrivateFixtureCustomerTwo', id: '001000000000102', spend: 723456 },
];
export const agentPath = '/api/agent';
export const reply = (text) => json({ text, actions: [], guardHit: false });

function agentResponses({ message, info, sessionStart, messages, sessions }) {
  let starts = 0;
  return ({ method, path, request }) => {
    if (method === 'GET' && path === agentPath + '/info') return info?.() ?? json({ agent: { id: 'fixture-agent' } });
    if (method === 'POST' && path === agentPath + '/session') {
      const sessionId = 'fixture-' + ++starts;
      sessions.push(['start', sessionId]);
      return sessionStart?.(sessionId, starts) ?? json({ sessionId });
    }
    if (method === 'DELETE' && path.startsWith(agentPath + '/session/fixture-')) {
      sessions.push(['end', path.split('/').at(-1)]);
      return json({ ok: true });
    }
    if (method === 'POST' && path === agentPath + '/message') {
      const body = request.postDataJSON();
      messages.push(body);
      return message?.(body, messages.length) ?? reply('Fixture reply ' + messages.length);
    }
  };
}

function commandReads(call) {
  if (call.method !== 'GET') return;
  if (call.path === '/api/status') return json(connected);
  if (call.path === '/api/console') {
    const { range, ...scope } = Object.fromEntries(call.address.searchParams);
    return json(demoData(range, scope));
  }
  if (call.path === '/api/dashboard') {
    const { period, ...scope } = Object.fromEntries(call.address.searchParams);
    const dashboard = demoDash(period, scope);
    dashboard.exCategory.data = [{ key: exceptionCategory, n: 47 }];
    privateCustomers.forEach((row, index) => Object.assign(dashboard.customers.data.bySpend[index], row));
    return json(dashboard);
  }
  if (call.path === '/api/meter') return json({ entries: [] });
  if (call.path === '/api/limits') return json({
    at: new Date(T0).toISOString(),
    org: { ok: true, data: { DailyApiRequests: { Max: 1000, Remaining: 850 } } },
  });
  if (call.path === '/api/record/Case/' + CASE) {
    const record = demoRecord('Case', CASE);
    record.record.Id = CASE;
    record.record.Subject = caseSubject;
    return json(record);
  }
  return localReads(call);
}

export async function openAgent(t, name, { message, info, sessionStart, theme, setup } = {}) {
  const messages = [], sessions = [], pending = [];
  const agentResponse = agentResponses({ message, info, sessionStart, messages, sessions });
  t.after(() => { for (const request of pending) request.release(reply('Test cleanup')); });
  const browser = await session(t, pw, name, {
    path: '/?auth=server&lang=en',
    theme,
    setup,
    handle: (call) => call.local ? agentResponse(call) ?? commandReads(call) : undefined,
  });
  const { page } = browser;
  await ready(page);
  const panel = page.getByRole('dialog', { name: 'Agentforce' });
  const launcher = page.locator('#agentBtn');
  const input = panel.getByRole('textbox', { name: 'Message' });
  const questions = panel.locator('.agent-m.me');
  const waitForReply = (text) => panel.getByText(text, { exact: true }).waitFor();
  return {
    ...browser, panel, launcher, input, questions, messages, sessions, waitForReply,
    holdReply() {
      const request = hold();
      pending.push(request);
      return request;
    },
    async ask(text) {
      await input.fill(text);
      await input.press('Enter');
    },
    assertQuestions(expected) {
      return questions.allTextContents().then((actual) => assert.deepEqual(actual, expected));
    },
  };
}
