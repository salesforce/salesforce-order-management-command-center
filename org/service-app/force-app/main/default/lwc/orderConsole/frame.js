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
// The address Order Console frames: OM Service Console's Multi-Framework app with ?order=<Id>, so it opens that order once it has
// loaded (start() in service/app.js finds the customer), and ?embed=1, so it leaves out its own top bar.
// Only an app-domain address is framed; anything else is null, and the component says so.
const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const MIN = 480, GAP = 12;

export function frameUrl(serviceUrl, recordId) {
  let u;
  try { u = new URL(serviceUrl); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.my.salesforce.app') || !u.pathname.startsWith('/app/')) return null;
  u.search = ''; u.hash = '';
  if (ID.test(recordId || '')) u.searchParams.set('order', recordId);
  u.searchParams.set('embed', '1');
  return u.toString();
}

// The frame's height: what the page sets, else the window below the frame's top, so Agentforce's button (bottom right of the
// frame) stays in view. Never under MIN.
export function frameHeight(height, top, viewport) {
  const set = Number(height) || 0;
  return Math.max(MIN, set > 0 ? set : viewport - Math.max(0, top) - GAP);
}
