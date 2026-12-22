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
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
// Starts <dir>/app/server.mjs on a free port and resolves when it answers.
export async function serve(dir) {
  const port = await freePort(), child = spawn(process.execPath, [path.join(dir, 'app', 'server.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/?demo=1`)).ok) return { url: `http://localhost:${port}`, stop: () => child.kill() }; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)); }
  child.kill(); throw new Error(`browser-kit: the server in ${dir} didn't start`);
}
