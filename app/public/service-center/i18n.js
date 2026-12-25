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
// Service Console keeps its public translator API and its own pack state.
import en from './i18n-en.js';
import { createCoreI18n, toTag } from '../shared/ui/i18n.js';
const i18n = createCoreI18n(en, {
  da: () => import('./i18n-da.js'), de: () => import('./i18n-de.js'), es: () => import('./i18n-es.js'), 'es-MX': () => import('./i18n-es-MX.js'),
  fi: () => import('./i18n-fi.js'), fr: () => import('./i18n-fr.js'), it: () => import('./i18n-it.js'), ja: () => import('./i18n-ja.js'),
  ko: () => import('./i18n-ko.js'), nl: () => import('./i18n-nl.js'), no: () => import('./i18n-no.js'), pt: () => import('./i18n-pt.js'),
  'pt-BR': () => import('./i18n-pt-BR.js'), 'pt-PT': () => import('./i18n-pt-PT.js'), ru: () => import('./i18n-ru.js'),
  sv: () => import('./i18n-sv.js'), th: () => import('./i18n-th.js'), 'zh-CN': () => import('./i18n-zh-CN.js'), 'zh-TW': () => import('./i18n-zh-TW.js')
});
export const LANGUAGES = i18n.LANGUAGES;
export const language = i18n.language;
export const locale = i18n.locale;
export const packFor = i18n.packFor;
export const setLanguage = i18n.setLanguage;
export const t = i18n.t;
export const translateDom = i18n.translateDom;
export { toTag };
