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
import test from 'node:test';
import { observeResponses, responseMarker, waitForResponseProcessed } from '../../../support/operations-console/data.mjs';
import { agentPath, json, openAgent, options, reply } from './fixture.mjs';

const sentQuestions = (s) => s.messages.map(({ text }) => text.split('\n\n')[0]);

async function observeMessageDispatch(page) {
  await observeResponses(page);
  await page.addInitScript((messagePath) => {
    const fetch = window.fetch;
    window.fixtureMessageDispatches = [];
    window.fetch = function (resource, options) {
      if (resource === messagePath && options?.method === 'POST') {
        const question = JSON.parse(options.body).text.split('\n\n')[0];
        const firstReplyRead = window.commandResponsesRead.has('fixture-1');
        window.fixtureMessageDispatches.push({ question, firstReplyRead });
      }
      return fetch.call(this, resource, options);
    };
  }, agentPath + '/message');
}

test('Command Agentforce queues questions in one session and renders each reply once', options, async (t) => {
  const s = await openAgent(t, 'command-agent-queue', {
    setup: observeMessageDispatch,
    message: (_body, turn) => turn === 1 ? first.respond() : reply('Second reply'),
  });
  const first = s.holdReply();
  await s.launcher.click();
  await s.ask('First question');
  await first.started;
  await s.ask('Second question');
  await s.questions.nth(1).waitFor();
  assert.deepEqual(await s.page.evaluate(() => window.fixtureMessageDispatches),
    [{ question: 'First question', firstReplyRead: false }]);
  await s.panel.getByLabel('Thinking').waitFor();
  await releaseTurn(s.page, first, 'fixture-1', 'First reply');
  await s.waitForReply('Second reply');
  assert.deepEqual(await s.page.evaluate(() => window.fixtureMessageDispatches), [
    { question: 'First question', firstReplyRead: false },
    { question: 'Second question', firstReplyRead: true },
  ]);
  assert.deepEqual(sentQuestions(s), ['First question', 'Second question']);
  assert.deepEqual(s.messages.map(({ sessionId }) => sessionId), ['fixture-1', 'fixture-1']);
  assert.deepEqual(s.sessions, [['start', 'fixture-1']]);
  assert.deepEqual(await s.panel.locator('.agent-m:not(.typing)').allTextContents(),
    ['First question', 'First reply', 'Second question', 'Second reply']);
  s.healthy();
});

async function releaseTurn(page, gate, sessionId, text) {
  gate.release({ ...reply(text), headers: { [responseMarker]: sessionId } });
  await waitForResponseProcessed(page, sessionId);
}

async function startNewChat(s) {
  const [ended] = await Promise.all([
    s.page.waitForResponse((response) => response.request().method() === 'DELETE'
      && new URL(response.url()).pathname === agentPath + '/session/fixture-1'),
    s.panel.getByRole('button', { name: 'New chat' }).click(),
  ]);
  assert.equal(ended.ok(), true);
  await s.questions.first().waitFor({ state: 'detached' });
  await s.assertQuestions([]);
  assert.equal(await s.input.evaluate((node) => node === document.activeElement), true);
}

for (const ordering of ['old-first', 'fresh-first']) {
  test(`Command Agentforce New chat drops queued questions and late replies (${ordering})`, options, async (t) => {
    const s = await openAgent(t, 'command-agent-new-chat-' + ordering, {
      setup: observeResponses,
      message: (_body, turn) => turn === 1 ? oldReply.respond() : freshReply.respond(),
    });
    const oldReply = s.holdReply();
    const freshReply = s.holdReply();
    await s.launcher.click();
    await s.ask('Old question');
    await oldReply.started;
    await s.ask('Discard this question');
    await s.questions.nth(1).waitFor();
    await startNewChat(s);

    await s.ask('Fresh question');
    await freshReply.started;
    assert.deepEqual(sentQuestions(s), ['Old question', 'Fresh question']);
    assert.deepEqual(s.messages.map(({ sessionId }) => sessionId), ['fixture-1', 'fixture-2']);
    const busyLauncher = s.page.locator('#agentBtn.thinking');
    // Both responses must reach the page. A transport abort would not exercise stale-reply rendering.
    if (ordering === 'old-first') {
      await releaseTurn(s.page, oldReply, 'fixture-1', 'Old reply');
      assert.equal(await s.panel.getByLabel('Thinking').isVisible(), true);
      assert.equal(await s.panel.getByText('Old reply', { exact: true }).count(), 0);
      await releaseTurn(s.page, freshReply, 'fixture-2', 'Fresh reply');
    } else {
      await releaseTurn(s.page, freshReply, 'fixture-2', 'Fresh reply');
      await s.waitForReply('Fresh reply');
      await releaseTurn(s.page, oldReply, 'fixture-1', 'Old reply');
    }
    await s.waitForReply('Fresh reply');
    await busyLauncher.waitFor({ state: 'hidden' });
    await s.assertQuestions(['Fresh question']);
    assert.equal(await s.panel.getByText('Old reply', { exact: true }).count(), 0);
    assert.equal(await s.panel.getByText('Fresh reply', { exact: true }).count(), 1);
    assert.deepEqual(sentQuestions(s), ['Old question', 'Fresh question']);
    assert.deepEqual(s.sessions, [['start', 'fixture-1'], ['end', 'fixture-1'], ['start', 'fixture-2']]);
    s.healthy();
  });
}

test('Command Agentforce resends after expiry and Retry recovers without a second question bubble', options, async (t) => {
  const s = await openAgent(t, 'command-agent-retry', {
    message(_body, turn) {
      if (turn === 1) return json({ kind: 'expired', error: 'Fixture session expired' }, 401);
      if (turn === 3) return json({ kind: 'retry', error: 'Fixture transient error' }, 503);
      return reply(turn === 2 ? 'Recovered on a new session' : 'Recovered after Retry');
    },
  });
  await s.launcher.click();
  await s.ask('Expired question');
  await s.waitForReply('Recovered on a new session');
  assert.deepEqual(s.messages.map(({ sessionId }) => sessionId), ['fixture-1', 'fixture-2']);
  assert.equal(s.messages[0].text, s.messages[1].text);
  await s.ask('Retry this question');
  await s.panel.getByText('Fixture transient error').waitFor();
  await s.panel.getByRole('button', { name: 'Retry', exact: true }).click();
  await s.waitForReply('Recovered after Retry');
  await s.assertQuestions(['Expired question', 'Retry this question']);
  assert.deepEqual(sentQuestions(s), ['Expired question', 'Expired question', 'Retry this question', 'Retry this question']);
  assert.deepEqual(s.messages.slice(2).map(({ sessionId }) => sessionId), ['fixture-2', 'fixture-2']);
  assert.equal(s.messages[2].text, s.messages[3].text);
  assert.equal(await s.panel.getByRole('button', { name: 'Retry', exact: true }).count(), 0);
  s.healthy();
});

test('Command Agentforce Retry recovers from a failed session start before sending a message', options, async (t) => {
  const s = await openAgent(t, 'command-agent-start-retry', {
    sessionStart: (_id, attempt) => attempt === 1 ? json({ kind: 'retry', error: 'Fixture session start failed' }, 503) : undefined,
  });
  await s.launcher.click();
  await s.ask('Question after a failed start');
  await s.panel.getByText('Fixture session start failed').waitFor();
  assert.deepEqual(s.sessions, [['start', 'fixture-1']]);
  assert.deepEqual(s.messages, []);

  await s.panel.getByRole('button', { name: 'Retry', exact: true }).click();
  await s.waitForReply('Fixture reply 1');
  await s.assertQuestions(['Question after a failed start']);
  assert.deepEqual(s.sessions, [['start', 'fixture-1'], ['start', 'fixture-2']]);
  assert.deepEqual(s.messages.map(({ sessionId }) => sessionId), ['fixture-2']);
  assert.deepEqual(sentQuestions(s), ['Question after a failed start']);
  s.healthy();
});

test('Command Agentforce reports an unavailable agent and retries after it recovers', options, async (t) => {
  let available = false;
  const s = await openAgent(t, 'command-agent-unavailable', {
    info: () => available ? undefined
      : json({ kind: 'unavailable', error: 'Fixture agent unavailable' }, 503),
  });
  await s.launcher.click();
  await s.panel.getByText(/Agentforce isn't available right now/).waitFor();
  await s.ask('Try again when ready');
  const retry = s.panel.getByRole('button', { name: 'Retry', exact: true });
  await retry.waitFor();
  assert.deepEqual(s.sessions, []);
  assert.deepEqual(s.messages, []);
  available = true;
  await retry.click();
  await s.waitForReply('Fixture reply 1');
  await s.assertQuestions(['Try again when ready']);
  assert.deepEqual(s.sessions, [['start', 'fixture-1']]);
  assert.deepEqual(sentQuestions(s), ['Try again when ready']);
  s.healthy();
});
