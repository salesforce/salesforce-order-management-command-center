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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { parseTranscript } from "../../../public/composition/om-core.js";

const LC = '570' + '0'.repeat(14) + '1';
const BODY = '<p align="center">Chat Started: Wednesday, August 09, 2023, 07:07:42 (-0700)</p>( 4s ) NTeeO: Hello, Philip! Please select:<br>'
  + '( 5s ) NTeeO: {ChatWindowButton:View Recent Orders,Ordered July 19, 2023  (#00026607),Transfer To Agent}<br>( 10s ) Philip: Transfer To Agent<br>'
  + '<p align="center">Chat Transferred From NTeeO To Admin U</p>( 39s ) Admin U: Sure, I&#39;d be happy to help &amp; <b>fix</b> it: see http://x<br>'
  + '( 3m 46s ) Admin U: Line one<br>line two<br>';

test('parseTranscript splits system lines, messages and bot buttons, and decodes to plain text', () => {
  const e = parseTranscript(BODY);
  assert.deepEqual(e[0], { kind: 'system', text: 'Chat Started: Wednesday, August 09, 2023, 07:07:42 (-0700)' });
  assert.deepEqual(e[1], { kind: 'message', at: '4s', who: 'NTeeO', text: 'Hello, Philip! Please select:' });
  assert.deepEqual(e[2], { kind: 'message', at: '5s', who: 'NTeeO', text: '', buttons: ['View Recent Orders', 'Ordered July 19, 2023 (#00026607)', 'Transfer To Agent'] });
  assert.equal(e[3].who, 'Philip');
  assert.deepEqual(e[4], { kind: 'system', text: 'Chat Transferred From NTeeO To Admin U' });
  assert.equal(e[5].text, "Sure, I'd be happy to help & fix it: see http://x");
  assert.deepEqual(e[6], { kind: 'message', at: '3m 46s', who: 'Admin U', text: 'Line one\nline two' });
  assert.equal(e.length, 7);
});

test('parseTranscript tolerates empty and odd bodies', () => {
  assert.deepEqual(parseTranscript(null), []);
  assert.deepEqual(parseTranscript(''), []);
  assert.deepEqual(parseTranscript('just text<script>x</script>'), [{ kind: 'system', text: 'just textx' }]);
});

test('/api/service/chat/:id reads one transcript by id and parses it', async () => {
  const { core, soql, calls } = fakeOrg({ queries: [[/FROM LiveChatTranscript WHERE Id =/, [{ Id: LC, Name: '00000404', Status: 'Completed', Body: BODY, Owner: { Name: 'Admin U' } }]]] });
  const r = await core.route(`/api/service/chat/${LC}`);
  assert.equal(r.chat.Name, '00000404');
  assert.equal(r.chat.Body, undefined);
  assert.equal(r.entries.length, 7);
  assert.equal(r.recordUrl, `https://test.my.salesforce.com/lightning/r/LiveChatTranscript/${LC}/view`);
  assert.match(soql()[0], new RegExp(`WHERE Id = '${LC}'`));
  assert.ok(calls.every((c) => !c.startsWith('/search')));
});

test('/api/service/chat rejects bad ids and 404s a missing transcript', async () => {
  const { core } = fakeOrg({ queries: [[/FROM LiveChatTranscript/, []]] });
  await assert.rejects(core.route("/api/service/chat/x'--"), { code: 400 });
  await assert.rejects(core.route(`/api/service/chat/${LC}`), { code: 404 });
});

test('/api/service/chat returns null entries when the org has no Body field', async () => {
  const { core } = fakeOrg({ schema: { LiveChatTranscript: [{ name: 'Id' }, { name: 'Name' }, { name: 'Status' }] }, queries: [[/FROM LiveChatTranscript/, [{ Id: LC, Name: '1', Status: 'Completed' }]]] });
  const r = await core.route(`/api/service/chat/${LC}`);
  assert.equal(r.entries, null);
});
