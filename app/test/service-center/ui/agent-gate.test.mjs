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
/*
 * The Agentforce button follows /api/agent/info
 *
 * Purpose
 *   The real Service page (not demo mode) shows the Agentforce launcher only when the org has the console's agent with an
 *   Active version. An org without one (ccintstg: no BotDefinition at all) must never see it; an org with one (sample-org) must.
 *   A check that fails for another reason keeps the button, greyed, so the person can see why.
 *
 * Steps
 *   Open the Service page against the in-memory Salesforce-shaped fixture, with /api/agent/info answering one of:
 *   no agent ({ agent: null }), an agent ({ agent: { id } }), or a 500 error. Wait for that request, then read the page.
 *
 * Assertions
 *   - No agent: the launcher is hidden, #app has agent-none, and an Ask button (.agent-ask) inside it is hidden by the page's CSS.
 *   - Agent: the launcher is visible and not greyed, and #app has no agent-none.
 *   - Error: the launcher stays visible, greyed (.off), its title says why, and #app has no agent-none.
 *   - /api/agent/info is asked exactly once, and the page never throws.
 * Never calls a real org.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT, ORDER, sampleOrder } from '../../support/service-center/cancel.mjs';
import { openServiceSession } from '../../support/service-center/session.mjs';
import { loadPlaywright, until } from '../../../tools/browser-kit.mjs';

const pw = await loadPlaywright(), skip = pw ? false : 'Playwright is needed';
const AGENT_ID = '0Xx000000000004CAA';

async function openWith(name, agentInfo) {
  const session = await openServiceSession(pw, name, {
    path: '/service/#/c/DACC00000000001/o/DOS000000000007',
    setup: ({ fixture }) => fixture.respondNext('/api/agent/info', { status: agentInfo.status, json: agentInfo.answer }),
  });
  const { page } = session;
  try {
    assert.ok(await until(page, '.agent-btn', 15000), 'the launcher is mounted');
    // Wait for the response to be reflected in the actual launcher, rather than video pacing.
    await page.waitForFunction(({ status, answer }) => {
      const app = document.getElementById('app'), btn = document.querySelector('.agent-btn');
      return status !== 200 ? btn?.classList.contains('off') : answer.agent ? btn && !btn.classList.contains('off') : app.classList.contains('agent-none');
    }, agentInfo);
    assert.equal(session.fixture.calls.filter((c) => c.pathname === '/api/agent/info').length, 1);
    return { session, page };
  } catch (e) { await session.close(); throw e; }
}

const read = (page) => page.evaluate(() => {
  const btn = document.querySelector('.agent-btn'), app = document.getElementById('app');
  const ask = Object.assign(document.createElement('button'), { className: 'agent-ask', textContent: 'Ask' });
  app.append(ask);
  const askShown = getComputedStyle(ask).display !== 'none';
  ask.remove();
  const box = btn.getBoundingClientRect(), style = getComputedStyle(btn); // the launcher is position:fixed, so no offsetParent
  return { shown: style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0, off: btn.classList.contains('off'), title: btn.title, none: app.classList.contains('agent-none'), askShown };
});

test('an org without the active agent never sees the Agentforce button or Ask buttons', { skip }, async () => {
  const { session, page } = await openWith('service-agent-gate-none', { status: 200, answer: { agent: null } });
  try {
    const s = await read(page);
    assert.equal(s.shown, false, 'the launcher is hidden');
    assert.equal(s.none, true, '#app carries agent-none');
    assert.equal(s.askShown, false, 'Ask buttons are hidden');
    session.assertHealthy();
  } finally { await session.close(); }
});

test('an org with the active agent sees the Agentforce button', { skip }, async () => {
  const { session, page } = await openWith('service-agent-gate-active', { status: 200, answer: { agent: { id: AGENT_ID } } });
  try {
    const s = await read(page);
    assert.equal(s.shown, true, 'the launcher is visible');
    assert.equal(s.off, false, 'and not greyed');
    assert.equal(s.none, false);
    assert.equal(s.askShown, true, 'Ask buttons stay');
    session.assertHealthy();
  } finally { await session.close(); }
});

test('a failed agent check keeps the button, greyed, with the reason', { skip }, async () => {
  const { session, page } = await openWith('service-agent-gate-error', { status: 500, answer: { error: 'Network down' } });
  try {
    const s = await read(page);
    assert.equal(s.shown, true, 'the launcher stays');
    assert.equal(s.off, true, 'greyed');
    assert.ok(s.title && s.title !== 'Agentforce', `its title says why: ${s.title}`);
    assert.equal(s.none, false);
    session.assertHealthy();
  } finally { await session.close(); }
});

const EDIT_ORDER = 'DOS000000000001', EDIT_HASH = '#/c/' + ACCOUNT + '/o/' + EDIT_ORDER;
const proposal = (kind, fields) => '[[som:' + kind + ' ' + JSON.stringify(fields) + ']]';
const actionCalls = (fixture) => fixture.calls.filter((call) => call.pathname === '/api/cs/action');

async function openAgentReplySession(name, replies, { operations = [], setup = () => {} } = {}) {
  const session = await openServiceSession(pw, name, {
    path: '/service/?lang=en' + EDIT_HASH, operations,
    setup: async ({ page, fixture }) => {
      setup(fixture);
      await page.route('**/api/agent/**', async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === '/api/agent/info') return route.fulfill({ json: { agent: { id: AGENT_ID } } });
        if (pathname === '/api/agent/session') return route.fulfill({ json: { sessionId: 'service-fixture' } });
        if (pathname !== '/api/agent/message') return route.fulfill({ json: {} });

        const { text } = route.request().postDataJSON();
        const match = Object.keys(replies).find((question) => text.startsWith(question));
        const answer = match ? await replies[match]() : 'Ready to help.';
        return route.fulfill({ json: { text: answer } });
      });
    },
  });
  const { page } = session, panel = page.locator('#agentPanel');
  const message = panel.getByRole('textbox', { name: 'Message' });
  try {
    await page.locator('#agentBtn').click();
    await panel.getByText('Ready to help.', { exact: true }).waitFor();
    const ask = async (question) => { await message.fill(question); await message.press('Enter'); };
    return { ...session, panel, ask };
  } catch (error) {
    await session.close();
    throw error;
  }
}

test('Agentforce waits for both fill and pricing clicks before building a cart', { skip }, async () => {
  const order = await sampleOrder(EDIT_ORDER), line = order.lines.find((item) => item.editable && item.productId);
  const edit = proposal('fill', { action: 'edit', label: 'Show details', order: EDIT_ORDER, reason: order.reasonsFor.edit[0],
    shipTos: [{ address: 'account:shipping', lines: [{ item: line.id, quantity: 1 }] }] });
  let releaseEdit;
  const waitForThinking = new Promise((resolve) => { releaseEdit = resolve; });
  const session = await openAgentReplySession('service-agent-click-approval', {
    'Propose an edit': async () => { await waitForThinking; return edit; },
  }, {
    // The fixture records pricing attempts without creating a cart.
    operations: ['cart.build'],
    setup: (fixture) => fixture.respondAlways('/api/cs/action', { status: 503, json: { error: 'The test store is offline.' } }),
  });
  const { page, panel, ask, fixture } = session;
  try {
    await ask('Propose an edit');
    await panel.locator('.typing[aria-label="Thinking"]').waitFor();
    releaseEdit();

    const fill = panel.getByRole('button', { name: 'Fill in Edit order' });
    const price = page.getByRole('button', { name: 'Check prices in the store' });
    await fill.waitFor();
    assert.equal(new URL(page.url()).hash, EDIT_HASH);
    assert.equal(await price.count(), 0);
    assert.deepEqual(actionCalls(fixture), []);

    await fill.click();
    await price.waitFor();
    assert.equal(new URL(page.url()).hash, EDIT_HASH + '/edit');
    assert.deepEqual(actionCalls(fixture), [], 'filling alone neither prices nor previews');
    await price.click();
    await fixture.waitForRequest((call) => call.body?.op === 'cart.build');
    assert.deepEqual(actionCalls(fixture).map(({ body }) => body.op), ['cart.build']);
    session.assertHealthy();
  } finally {
    releaseEdit();
    await session.close();
  }
});

test('Service waits for an Agentforce step click and checks the order before filling', { skip }, async () => {
  const steps = [
    'Review these steps.',
    proposal('fill', { action: 'edit', order: ORDER }),
    proposal('go', { to: 'orders' }),
  ].join('\n');
  const session = await openAgentReplySession('service-agent-order-scope', { 'Show more steps': () => steps });
  const { page, panel, ask, fixture } = session;
  try {
    await ask('Show more steps');
    const go = panel.getByRole('button', { name: 'Show their orders' });
    const fill = panel.getByRole('button', { name: 'Fill in Edit order' });
    await go.waitFor();
    assert.equal(new URL(page.url()).hash, EDIT_HASH);
    await fill.click();
    await panel.getByText('Open the order for this change, then ask again.').waitFor();
    assert.equal(new URL(page.url()).hash, EDIT_HASH);

    await go.click();
    await page.waitForURL((url) => url.hash === '#/c/' + ACCOUNT + '/orders');
    await fill.click();
    await panel.getByText('Return to the customer or record you asked about, then ask again.').waitFor();
    assert.equal(new URL(page.url()).hash, '#/c/' + ACCOUNT + '/orders');
    assert.deepEqual(actionCalls(fixture), []);
    session.assertHealthy();
  } finally { await session.close(); }
});

test('Agentforce reports a record read failure without changing scope', { skip }, async () => {
  const id = 'DCS000000000001', path = '/api/cs/record/Case/' + id;
  const session = await openAgentReplySession('service-agent-record-read-fails', {
    'Open the case': () => proposal('go', { to: 'record', object: 'Case', id }),
  }, { setup: (fixture) => fixture.respondAlways(path, { status: 503, json: { error: 'Fixture outage' } }) });
  const { page, panel, ask, fixture } = session;
  try {
    await ask('Open the case');
    await panel.locator('[data-do]').click();
    await panel.getByText('That record couldn’t be loaded. Try again.').waitFor();
    assert.equal(new URL(page.url()).hash, EDIT_HASH);
    assert.deepEqual(actionCalls(fixture), []);
    session.assertHealthy();
  } finally { await session.close(); }
});
