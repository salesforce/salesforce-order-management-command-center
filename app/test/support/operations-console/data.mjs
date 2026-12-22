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
import { UI } from '../../../tools/browser-kit.mjs';
import { demoDash, demoData } from '../../../public/operations-console/console-demo.js';
import { connected, hold, json, localReads, ready, session } from './authentication.mjs';

export const commandDataTestOptions = (pw) => ({ skip: UI.skip(pw), timeout: 30_000 });

export const responseMarker = 'x-command-test-read';
const readTimeoutMs = 8_000;

async function withinReadTimeout(pending, message) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), readTimeoutMs);
    });
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function observeResponses(page) {
  return page.addInitScript((marker) => {
    const readJson = Response.prototype.json;
    const channel = new MessageChannel();
    window.commandResponsesRead = new Set();
    window.commandReadsSettled = new Set();
    channel.port1.onmessage = ({ data }) => {
      window.commandReadsSettled.add(data);
      window.dispatchEvent(new Event('command-read-' + data));
    };
    Response.prototype.json = async function (...args) {
      const body = await readJson.apply(this, args);
      const id = this.headers.get(marker);
      // The message runs after the promise chain has processed the JSON and painted.
      if (id) {
        window.commandResponsesRead.add(id);
        channel.port2.postMessage(id);
      }
      return body;
    };
  }, responseMarker);
}

export function waitForResponseProcessed(page, id, timeoutMessage = `The page did not process response ${id}`) {
  const processed = page.evaluate((key) => {
    if (window.commandReadsSettled.has(key)) return;
    return new Promise((resolve) => window.addEventListener('command-read-' + key, resolve, { once: true }));
  }, id);
  return withinReadTimeout(processed, timeoutMessage);
}

export async function openCommandData(t, pw, name, { setup, theme, handle } = {}) {
  const waiting = [], holds = [];
  t.after(() => { for (const gate of holds) gate.release(json({ error: 'Test ended' }, 503)); });
  const s = await session(t, pw, name, {
    path: '/?auth=server&lang=en',
    theme,
    setup: async (page) => {
      await observeResponses(page);
      await setup?.(page);
    },
    handle(call) {
      if (!call.local || call.method !== 'GET') return;
      const index = waiting.findIndex(({ pathname }) => call.path === pathname);
      if (index !== -1) {
        const [{ gate, seen }] = waiting.splice(index, 1);
        seen(call.address.searchParams);
        return gate.respond();
      }
      const override = handle?.(call);
      if (override) return override;
      if (call.path === '/api/status') return json(connected);
      const scope = Object.fromEntries(call.address.searchParams);
      if (call.path === '/api/console') return json(demoData(scope.range, scope));
      if (call.path === '/api/dashboard') return json(demoDash(scope.period, scope));
      return localReads(call);
    },
  });
  await ready(s.page);
  return {
    ...s,
    next(pathname) {
      const gate = hold(), id = String(holds.push(gate));
      const { promise, resolve } = Promise.withResolvers();
      waiting.push({ pathname, gate, seen: resolve });
      return {
        async expectQuery(expected) {
          const query = await withinReadTimeout(promise, `No GET request for ${pathname}`);
          assert.deepEqual(Object.fromEntries(query), expected);
        },
        async reply(body, status = 200) {
          gate.release({ ...json(body, status), headers: { [responseMarker]: id } });
          await waitForResponseProcessed(s.page, id, `The page did not process response ${id} for ${pathname}`);
        },
      };
    },
  };
}

export const consoleOrders = (page) => page.locator('#kpis .kpi').filter({ has: page.getByText('Orders', { exact: true }) });
