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
// Later one-to-one renames of current test paths (architecture/test-moves.json), applied after the baseline's own
// `moves`. The baseline keeps pointing at the paths it was recorded against; this chains them to where the files are now.
import fs from 'node:fs';
import { APP_URL } from '../../public/source-layout.js';

const manifest = JSON.parse(fs.readFileSync(new URL('test/architecture/test-moves.json', APP_URL)));
export const testRenames = manifest.moves;
// How many files each destination folder was renamed from, as recorded when the renames were made.
export const testRenameCounts = manifest.expected;

export const currentPath = (file, renames = testRenames) => renames[file] || file;

// Baseline original -> current: its own move, then any later rename.
export const chainMoves = (moves, renames = testRenames) =>
  Object.fromEntries(Object.entries(moves).map(([original, target]) => [original, currentPath(target, renames)]));
