import fs from 'node:fs/promises';
import path from 'node:path';
import { workspaceRoot, readFile } from './workspace.mjs';

const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function starterFiles(template, name) {
  if (template === 'empty') return {};
  if (template === 'node') {
    const packageName = name.toLowerCase().replace(/[^a-z\d-]+/g, '-').replace(/^-+|-+$/g, '') || 'local-project';
    return {
      'package.json': JSON.stringify({ name: packageName, private: true, type: 'module', scripts: { start: 'node index.js', build: 'node --check index.js', test: 'node --test' } }, null, 2) + '\n',
      'index.js': 'export function greet(name) {\n  return `Hello, ${name}!`;\n}\n\nconsole.log(greet("Muixon"));\n',
      'index.test.js': 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { greet } from "./index.js";\n\ntest("greets by name", () => {\n  assert.equal(greet("Muixon"), "Hello, Muixon!");\n});\n',
    };
  }
  if (template === 'web') return {
    'index.html': '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Local web project</title>\n<h1 id="title">Local web project</h1>\n<script src="./main.js" defer></script>\n</html>\n',
    'main.js': 'document.querySelector("#title").textContent = "Project running locally";\n',
  };
  if (template === 'python') return { 'main.py': 'def main():\n    print("Project running locally")\n\n\nif __name__ == "__main__":\n    main()\n' };
  throw new Error('Choose a project template.');
}

export async function createProject(parent, name, template) {
  const base = await workspaceRoot(parent);
  const title = typeof name === 'string' ? name.trim() : '';
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,79}$/u.test(title) || title.endsWith('.') || reserved.test(title)) throw new Error('Enter a valid project name using letters, numbers, spaces, dots, dashes, or underscores.');
  const files = starterFiles(template, title);
  const folder = path.join(base, title);
  try { await fs.mkdir(folder); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('A file or folder with that name already exists.'); throw error; }
  const created = [];
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(folder, name);
      const handle = await fs.open(file, 'wx');
      created.push(file);
      try { await handle.writeFile(content); }
      finally { await handle.close(); }
    }
  } catch (error) {
    await Promise.allSettled(created.map(file => fs.unlink(file)));
    await fs.rmdir(folder).catch(() => {});
    throw error;
  }
  return { folder, template };
}

export async function projectTasks(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name.toLowerCase()));
  const tasks = [];
  const add = (id, label, command) => tasks.push({ id, label, command });
  const windows = process.platform === 'win32';
  if (files.has('package.json')) {
    let scripts;
    try { scripts = JSON.parse(await readFile(root, 'package.json')).scripts; } catch {}
    for (const [script,label] of [['build','Build (npm)'], ['test','Test (npm)'], ['start','Run (npm)'], ['dev','Dev server (npm)']]) {
      if (typeof scripts?.[script] === 'string' && scripts[script].trim()) add(`npm-${script}`, label, `${windows?'npm.cmd':'npm'} run ${script}`);
    }
  }
  if ([...files].some(file => /\.(slnx?|csproj|fsproj|vbproj)$/.test(file))) {
    add('dotnet-build', 'Build (.NET)', 'dotnet build'); add('dotnet-test', 'Test (.NET)', 'dotnet test');
  }
  if (files.has('cargo.toml')) { add('cargo-build', 'Build (Cargo)', 'cargo build'); add('cargo-test', 'Test (Cargo)', 'cargo test'); }
  if (files.has('pom.xml')) { add('maven-build', 'Build (Maven)', `${windows?'mvn.cmd':'mvn'} package`); add('maven-test', 'Test (Maven)', `${windows?'mvn.cmd':'mvn'} test`); }
  const gradle = windows ? 'gradlew.bat' : 'gradlew';
  if (files.has(gradle)) add('gradle-build', 'Build (Gradle)', `${windows?'.\\':'./'}${gradle} build`);
  if (files.has('makefile')) add('make-build', 'Build (Make)', 'make');
  if (files.has('main.py') || files.has('pyproject.toml')) add('python-check', 'Compile (Python)', `${windows?'python':'python3'} -m compileall -q .`);
  if (files.has('main.py')) add('python-run', 'Run main.py', `${windows?'python':'python3'} main.py`);
  if (!files.has('package.json') && files.has('main.js')) add('js-check', 'Check main.js', 'node --check main.js');
  return tasks;
}
