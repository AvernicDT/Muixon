import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

const ignored = new Set(['node_modules', '.git', '.muixon-data', '.env', '.aws', '.ssh', 'dist', 'build', '__pycache__']);

export async function workspaceRoot(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Enter an absolute folder path.');
  const root = await fs.realpath(folder);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('Select a folder.');
  return root;
}

export function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function checkedPath(root, relative = '.', creating = false) {
  const target = path.resolve(root, relative);
  if (!inside(root, target)) throw new Error('Path is outside the selected folder.');
  const segments = path.relative(root, target).split(path.sep);
  if (segments.some(segment => ignored.has(segment.toLowerCase()) || /^\.env\./i.test(segment))) {
    throw new Error('This path is excluded from the workspace.');
  }
  let current = target;
  while (true) {
    try {
      const resolved = await fs.realpath(current);
      if (!inside(root, resolved)) throw new Error('Path resolves outside the selected folder.');
      break;
    } catch (error) {
      if (!creating || error.code !== 'ENOENT' || current === root) throw error;
      current = path.dirname(current);
    }
  }
  return target;
}

export async function listFiles(root, relative = '.') {
  const directory = await checkedPath(root, relative);
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries.filter(entry => !ignored.has(entry.name.toLowerCase()) && !/^\.env\./i.test(entry.name) && !entry.isSymbolicLink())
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 500).map(entry => ({ name: entry.name, path: path.relative(root, path.join(directory, entry.name)), directory: entry.isDirectory() }));
}

export async function readFile(root, relative, maxBytes=256*1024) {
  const file = await checkedPath(root, relative);
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error(`Only text files up to ${maxBytes/1024} KB can be read.`);
  const data = await fs.readFile(file);
  if (data.includes(0)) throw new Error('This file is binary.');
  return data.toString('utf8');
}

const fileRevision = text => createHash('sha256').update(text).digest('hex');
const editing = new Map();

export async function readEditorFile(root, relative) {
  const text = await readFile(root, relative, 1024 * 1024);
  return { text, revision: fileRevision(text) };
}

export async function saveEditorFile(root, relative, text, revision) {
  const pieces = typeof relative === 'string' ? relative.split(/[\\/]/) : [];
  if (!pieces.length || pieces.some(part => !part || part==='.' || part==='..' || /[<>:"|?*\x00-\x1F]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('Enter a valid path relative to the project.');
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text)>1024*1024) throw new Error('Edit UTF-8 text files up to 1 MB.');
  if (revision !== null && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision))) throw new Error('Reload the file before saving.');
  const file = await checkedPath(root, pieces.join(path.sep), revision === null);
  const key = process.platform==='win32' ? file.toLowerCase() : file;
  const previous = editing.get(key) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    if (revision === null) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      try { await fs.writeFile(file, text, { flag: 'wx' }); }
      catch (error) { if (error.code==='EEXIST') throw new Error('That file already exists. Open it to edit.'); throw error; }
    } else {
      const current = await readEditorFile(root, relative);
      if (current.revision !== revision) throw new Error('The file changed on disk. Reopen it before saving.');
      const temporary = path.join(path.dirname(file), `.muixon-${randomUUID()}.tmp`);
      const stat = await fs.stat(file);
      try { await fs.writeFile(temporary, text, { mode: stat.mode, flag: 'wx' }); await fs.rename(temporary, file); }
      finally { await fs.rm(temporary, { force: true }); }
    }
    return { revision: fileRevision(text) };
  });
  editing.set(key, operation);
  try { return await operation; }
  finally { if (editing.get(key) === operation) editing.delete(key); }
}

function commandTarget(executable, args) {
  if (process.platform !== 'win32' || !/^(npm|npx)(?:\.cmd)?$/i.test(executable)) return { executable, args };
  const name = executable.toLowerCase().replace(/\.cmd$/, '');
  for (const folder of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const node = path.join(folder, 'node.exe');
    const cli = path.join(folder, 'node_modules', 'npm', 'bin', `${name}-cli.js`);
    if (existsSync(node) && existsSync(cli)) return { executable: node, args: [cli, ...args] };
  }
  throw new Error('Install Node.js with npm and add it to PATH.');
}

const schema = (description, name, properties, required) => ({ type: 'function', function: { name, description,
  parameters: { type: 'object', properties, required, additionalProperties: false } } });
const str = { type: 'string' };
export const workspaceTools = [
  schema('List files in a workspace directory.', 'list_files', { path: str }, []),
  schema('Read a UTF-8 file relative to the workspace.', 'read_file', { path: str }, ['path']),
  schema('Create or replace a text file in the workspace. Read existing files first.', 'write_file', { path: str, content: str }, ['path', 'content']),
];
export const commandTool = schema('Run an executable in the selected workspace. Use explicit arguments.', 'run_command', {
  executable: str, args: { type: 'array', items: str },
}, ['executable', 'args']);

export async function runTool(root, name, args, commands, signal, onOutput = () => {}) {
  if (signal.aborted) throw new Error('Stopped.');
  if (name === 'list_files') return JSON.stringify(await listFiles(root, args.path || '.'));
  if (name === 'read_file') return readFile(root, args.path);
  if (name === 'write_file') {
    if (typeof args.content !== 'string' || args.content.length > 1024 * 1024) throw new Error('File content must be text under 1 MB.');
    const file = await checkedPath(root, args.path, true);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, args.content, 'utf8');
    return `Saved ${path.relative(root, file)}`;
  }
  if (name === 'run_command' && commands) {
    if (typeof args.executable !== 'string' || !Array.isArray(args.args) || !args.args.every(arg => typeof arg === 'string')) throw new Error('Invalid command.');
    return new Promise((resolve, reject) => {
      const target = commandTarget(args.executable, args.args);
      const child = spawn(target.executable, target.args, { cwd: root, shell: false, windowsHide: true, signal, timeout: 60000, stdio: ['ignore','pipe','pipe'] });
      let output = '';
      const capture = chunk => { const text=chunk.toString();output=(output+text).slice(-32000);onOutput(text); };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      child.on('error', reject);
      child.on('close', code => resolve(`Exit code: ${code}\n${output}`));
    });
  }
  throw new Error(`Unknown or disabled tool: ${name}`);
}
