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
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL('../../../../org/' + file, import.meta.url), 'utf8');
const eca = 'service-api/force-app/main/default/extlClntApp';
const perms = (app, name) => read(app + '/force-app/main/default/permissionsets/SOM_' + name + '.permissionset-meta.xml');

test('the relay requires approved, high-assurance users and rotating short-lived refresh tokens', () => {
  const globals = read(eca + 'GlobalOauthSets/SOM_Service_Self_glbloauth.ecaGlblOauth-meta.xml');
  const policy = read(eca + 'OauthPolicies/SOM_Service_Self_oauthPlcy.ecaOauthPlcy-meta.xml');
  assert.match(globals, /<isRefreshTokenRotationEnabled>true</);
  assert.match(policy, /<permittedUsersPolicyType>AdminApprovedPreAuthorized</);
  assert.match(policy, /<requiredSessionLevel>HIGH_ASSURANCE</);
  assert.match(policy, /<refreshTokenValidityPeriod>8</);
  assert.match(policy, /<refreshTokenValidityUnit>Hours</);
});

test('API Enabled is granted by optional permission sets', () => {
  for (const [app, name] of [['console-app', 'Console'], ['service-app', 'Service']]) {
    assert.doesNotMatch(perms(app, name + '_Access'), /<name>ApiEnabled</);
    assert.match(perms(app, name + '_API_Access'), /<name>ApiEnabled</);
  }
});
