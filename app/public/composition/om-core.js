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
// Salesforce Order Management Operations Console — read model shared by the local server (server.mjs), the browser-only build (om-browser.js), the app inside
// Salesforce (om-platform.js) and the Cowork artifact. Everything here only needs an authenticated REST caller, so the same
// queries run whether the token came from the sf CLI, an OAuth PKCE login, or the user's session inside Salesforce.
// createCore() makes the transport (batching into /composite, describe, pick, safe) and hands it to each area as a kit; an
// area (om-core-<area>.js) returns its reads and the routes that answer them. Queries live only in those files and om-reads.js.
import { userSettingsReads } from '../shared/data/user-settings.js';
import { createReader, RANGES, ID_RE } from '../shared/data/om-reads.js';
import { REQUEST_MS, COMPOSITE_MS, tooSlow, errorText, isTooSlow, READ_ONLY_POSTS } from '../shared/transport/om-http.js';
import { CUSTOMER_FIELDS, customerRecords, POLICY_KINDS, POLICY_FIELDS, POLICY_ACTIONS, policyFor, deliveriesOf, discountedSince, policyCheck, policyRule, creditRoom, moneyState, MONEY_SETTLE_MS, CHARGE_SETTLE_MS } from '../shared/data/om-rules.js';
import { parseTranscript } from '../shared/data/om-core-util.js';
import { consoleReads } from './om-core-console.js';
import { dashboardReads, PROD_ROWS, PROD_FLOOR, productRates } from '../operations-console/data/om-core-dashboard.js';
import { serviceReads } from './om-core-service.js';
import { csReads } from '../service-center/data/om-core-cs.js';
import { findReads, classifyQuery } from '../service-center/data/om-core-find.js';
import { recordReads, CS_RECORDS } from '../service-center/data/om-core-records.js';
import { factReads } from './om-core-facts.js';
import { commerceReads, cartBreakdown } from '../service-center/data/om-core-commerce.js';
import { orgReads } from '../shared/data/om-core-org.js';
// What om-core.js has always exported, from wherever it lives now, so nothing that imports it changes.
export { RANGES, ID_RE, REQUEST_MS, COMPOSITE_MS, tooSlow, errorText, isTooSlow, READ_ONLY_POSTS };
export { CUSTOMER_FIELDS, customerRecords, POLICY_KINDS, POLICY_FIELDS, POLICY_ACTIONS, policyFor, deliveriesOf, discountedSince, policyCheck, policyRule, creditRoom, moneyState, MONEY_SETTLE_MS, CHARGE_SETTLE_MS };
export { classifyQuery, parseTranscript, PROD_ROWS, PROD_FLOOR, productRates, cartBreakdown, CS_RECORDS };

// request(path, post?) → parsed JSON for /services/data/vXX.X{path}, failing with an Error that carries .httpStatus;
// instanceUrl() → the org's base URL for record links; apiVersion() → the 'XX.X' request uses (turns on /composite batching).
import { currencyReports } from '../operations-console/data/currency-reports.js';
import { currencyReads } from '../shared/data/currency-reads.js';
import { createReadRuntime } from '../shared/data/read-runtime.js';

export function createCore(options) {
  return createReadRuntime({ ...options, createReader }, [userSettingsReads, currencyReads, currencyReports, consoleReads, dashboardReads, serviceReads, csReads, findReads, recordReads, factReads, commerceReads, orgReads]);
}
