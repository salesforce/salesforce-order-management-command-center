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
// Theme before first paint, shared with the Salesforce Order Management Operations Console (localStorage omc.theme). A file, not inline: the Salesforce app
// domain's CSP allows only script files. A validated ?theme= choice is saved before first paint and removed from the URL;
// unknown saved or URL values fall back to Standard.
(function () {
  var t = 'standard', valid = /^(standard|slds-light|slds-dark|sf-light|sf-dark)$/;
  try {
    var loc = window.location, q = loc && window.URLSearchParams ? new window.URLSearchParams(loc.search) : null, requested = q && q.get('theme');
    if (valid.test(requested || '')) localStorage.setItem('omc.theme', requested);
    if (q && q.has('theme')) { q.delete('theme'); window.history.replaceState(null, '', loc.pathname + (q.toString() ? '?' + q : '') + loc.hash); }
  } catch (e) {}
  try { var s = localStorage.getItem('omc.theme'); if (valid.test(s || '')) t = s; } catch (e) {}
  if (t !== 'standard') document.documentElement.dataset.theme = t;
})();
