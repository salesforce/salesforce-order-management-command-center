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
// Read-only user preferences shared by both applications.
import { ID_RE } from './om-reads.js';
export function userSettingsReads({ pick, soql }) {
  const bad = (message) => { throw Object.assign(new Error(message), { code: 400 }); };
  const strEsc = (value) => String(value).replace(/[\\']/g, '\\$&');
  async function userSettings(username) {
    const f = await pick('User', ['LanguageLocaleKey', 'LocaleSidKey', 'TimeZoneSidKey']);
    const by = ID_RE.test(username) ? `Id = '${username}'` : `Username = '${strEsc(username)}'`;
    const u = f.length ? (await soql(`SELECT ${f.join(', ')} FROM User WHERE ${by} LIMIT 1`))[0] : null;
    return { language: u?.LanguageLocaleKey ?? null, locale: u?.LocaleSidKey ?? null, timeZone: u?.TimeZoneSidKey ?? null };
  }

  const routes = [['/api/me', (m, q) => (/^[^\s'\\]{1,80}$/.test(q('username') || '') ? userSettings(q('username')) : bad('Bad username'))]];
  return { userSettings, routes };
}
