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
import { createBrowser } from '../../shared/transport/browser-runtime.js';
import { SERVICE_ONLY } from '../../shared/transport/om-mode.js';
import { createCore } from '../data/core.js';
const { meter, consolePath, login, completeLogin, takeLoginError, status, enableActions, route, logout } = createBrowser({ createCore, loadActions: () => import('../actions/om-actions.js'), meterSource: () => 'service', serviceOnly: SERVICE_ONLY });
export { meter, consolePath, login, completeLogin, takeLoginError, status, enableActions, route, logout };
