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
// Compatibility composition for customer reads and the Command queue.
import { queueReads } from '../operations-console/data/queue-reads.js';
import { customerReads } from '../shared/data/customer-reads.js';
export function serviceReads(k) {
  const queue = queueReads(k), customers = customerReads(k);
  return { ...queue, ...customers, routes: [...queue.routes, ...customers.routes] };
}
