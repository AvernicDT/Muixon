import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

export function openCodeProgram() {
  if (process.env.MUIXON_OPENCODE_PATH) return executable(path.resolve(process.env.MUIXON_OPENCODE_PATH));
  const program = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
  if (process.resourcesPath) {
    const bundled = executable(path.join(process.resourcesPath, 'opencode', program));
    if (bundled) return bundled;
  }
  if (process.platform === 'win32' && process.arch === 'x64') {
    try {
      const manifest = require.resolve('opencode-windows-x64-baseline/package.json');
      const bundled = executable(path.join(path.dirname(manifest), 'bin', program));
      if (bundled) return bundled;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  const folders = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32' && process.env.APPDATA) folders.unshift(path.join(process.env.APPDATA, 'npm'));
  for (const folder of folders) {
    const direct = executable(path.join(folder, program));
    if (direct) return direct;
    const global = executable(path.join(folder, 'node_modules', 'opencode-ai', 'bin', program));
    if (global) return global;
  }
  return null;
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

export async function withOpenCodeServer(program, cwd, env, signal, action) {
  signal.throwIfAborted();
  const port = await availablePort();
  signal.throwIfAborted();
  const password = randomBytes(24).toString('base64url');
  const auth = Buffer.from(`muixon:${password}`).toString('base64');
  const child = spawn(program, ['serve', '--hostname', '127.0.0.1', '--port', String(port), '--pure'], {
    cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...env, OPENCODE_SERVER_USERNAME: 'muixon', OPENCODE_SERVER_PASSWORD: password },
  });
  let startError;
  let stderr = '';
  child.once('error', error => { startError = error; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });

  const read = (url, { body, method, signal: requestSignal = signal } = {}) => fetch(`http://127.0.0.1:${port}${url}`, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: `Basic ${auth}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: requestSignal, redirect: 'error',
  });
  try {
    const startup = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    while (!startup.aborted) {
      if (startError) throw startError;
      if (child.exitCode !== null || child.signalCode) throw new Error(`OpenCode could not start.${stderr ? ` ${stderr.trim().slice(0, 500)}` : ''}`);
      const response = await read('/global/health', { signal: startup }).catch(() => null);
      if (response?.ok && (await response.json().catch(() => null))?.healthy === true) {
        return await action(read);
      }
      await response?.body?.cancel().catch(() => {});
      await delay(150, undefined, { signal: startup }).catch(() => {});
    }
    signal.throwIfAborted();
    throw new Error('OpenCode did not start within 20 seconds.');
  } finally {
    child.kill();
  }
}
