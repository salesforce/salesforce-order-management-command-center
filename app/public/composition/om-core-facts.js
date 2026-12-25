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
// Compatibility composition of shared display facts and Service validation facts.
import { displayFacts, POLICY_SHIPMENT, EXCHANGE_LINK, EXCHANGE_RETURN } from '../shared/data/display-facts.js';
import { actionFacts } from '../service-center/data/action-facts.js';
export { POLICY_SHIPMENT, EXCHANGE_LINK, EXCHANGE_RETURN };
export function factReads(k) {
  const shared = displayFacts(k), service = actionFacts(k);
  return { ...shared, ...service, routes: [...shared.routes, ...service.routes] };
}
