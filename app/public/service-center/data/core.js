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
// OM Service Center read profile; the action gate is assembled separately by its transports.
import { userSettingsReads } from '../../shared/data/user-settings.js';
import { createReader } from '../../shared/data/om-reads.js';
import { currencyReads } from '../../shared/data/currency-reads.js';
import { createReadRuntime } from '../../shared/data/read-runtime.js';
import { orderReads } from '../../shared/data/order-reads.js';
import { customerReads } from '../../shared/data/customer-reads.js';
import { displayFacts } from '../../shared/data/display-facts.js';
import { orgReads } from '../../shared/data/om-core-org.js';
import { csReads } from './om-core-cs.js';
import { findReads } from './om-core-find.js';
import { recordReads } from './om-core-records.js';
import { commerceReads } from './om-core-commerce.js';
import { actionFacts } from './action-facts.js';

export const PROVIDERS = [userSettingsReads,currencyReads,
  { name: 'orders', make: orderReads, needs: ['featureOff', 'scoper'] },
  { name: 'customers', make: customerReads, needs: ['moneyFacts'] }, displayFacts, orgReads,
  { name: 'customer-service', make: csReads, needs: ['serviceChat', 'relRows', 'policyBook', 'shipmentsOf', 'moneyFacts', 'cardsOf', 'storeGateway', 'routingFor'] },
  findReads, { name: 'records', make: recordReads, needs: ['csCases', 'relRows', 'bundleLine'] },
  { name: 'validation', make: actionFacts, needs: ['policyBook', 'relRows', 'bundleLine', 'moneyFacts', 'currencyContext'] },
  { name: 'commerce', make: commerceReads, needs: ['featureOff'] }];
export const createCore = (options) => createReadRuntime({ ...options, createReader }, PROVIDERS);
