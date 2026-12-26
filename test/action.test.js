// Tests for 0.4.0: the GitHub Action (action.yml), the CI matrix and the package.json export.
// action.yml is read as text: the package has no YAML parser and needs none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { makeElf, makeZip } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8').replace(/\r\n/g, '\n');
const pkg = JSON.parse(read('package.json'));
const action = read('action.yml');
const lines = action.split('\n');

/** Lines of the block that follows `header` (e.g. "inputs:"), up to the next line indented no deeper. */
function block(header) {
  const start = lines.findIndex((l) => l.trim() === header);
  assert.notEqual(start, -1, `${header} not found in action.yml`);
  const indent = lines[start].search(/\S/);
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && l.search(/\S/) <= indent) break;
    out.push(l);
  }
  return out;
}

const inputNames = block('inputs:').map((l) => /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(l)?.[1]).filter(Boolean);
const envLines = block('env:').filter((l) => l.trim() !== '');
const scriptLines = block('run: |');
const script = scriptLines.map((l) => l.replace(/^ {8}/, '')).join('\n');

test('action.yml is a composite action with the expected inputs', () => {
  assert.match(action, /^runs:\n {2}using: composite$/m);
  assert.match(action, /^ {6}shell: bash$/m);
  assert.deepEqual(inputNames, ['path', 'project', 'ignore', 'fail-on-empty', 'all', 'no-gradle-cache', 'summary', 'args']);
  assert.match(action, /^ {2}path:\n {4}description: .+\n {4}required: true$/m);
});

test('every input is passed through env and used by the script; nothing else is', () => {
  const mapped = new Map(); // input name -> env variable
  for (const l of envLines) {
    const m = /^ {8}([A-Z_]+): \$\{\{ inputs\.([a-z0-9-]+) \}\}$/.exec(l);
    assert.ok(m, `unexpected env line: ${l}`);
    mapped.set(m[2], m[1]);
  }
  assert.deepEqual([...mapped.keys()], inputNames);
  for (const [name, variable] of mapped) {
    assert.equal(variable, `INPUT_${name.toUpperCase().replaceAll('-', '_')}`);
    assert.ok(script.includes(`$${variable}`), `${variable} is not used in the script`);
  }
  // Every `inputs.<name>` in the file names a declared input.
  for (const [, name] of action.matchAll(/inputs\.([a-z0-9-]+)/g)) assert.ok(inputNames.includes(name), `inputs.${name} is not declared`);
});

test('the script has no ${{ }} expression in it (script injection)', () => {
  assert.ok(scriptLines.length > 10);
  for (const l of scriptLines) assert.ok(!l.includes('${{'), `expression inside the script: ${l.trim()}`);
  // The only expressions in the file are the env mappings.
  assert.equal(action.split('${{').length - 1, envLines.length);
});

test('the action runs this repo\'s CLI from GITHUB_ACTION_PATH, with flags the CLI knows', () => {
  const bin = Object.values(pkg.bin)[0];
  assert.ok(script.includes(`"$GITHUB_ACTION_PATH/${bin}"`));
  assert.ok(fs.existsSync(path.join(ROOT, bin)));
  assert.match(script, /node "\$cli" "\$\{args\[@\]\}"/);
  assert.ok(!/npm (install|ci)|npx/.test(action));
  const help = spawnSync(process.execPath, [path.join(ROOT, bin), '--help'], { encoding: 'utf8' }).stdout;
  const flags = [...new Set(script.replace(/^\s*#.*$/gm, '').match(/--[a-z][a-z-]+/g))];
  assert.deepEqual(flags.sort(), ['--all', '--fail-on-empty', '--ignore', '--markdown', '--no-gradle-cache', '--project']);
  for (const f of flags) assert.ok(help.includes(`  ${f}`), `${f} is not in --help`);
});

test('action.yml is not needed in the npm package, and the README documents every input', () => {
  assert.ok(!pkg.files.includes('action.yml'));
  const readme = read('README.md');
  const section = readme.slice(readme.indexOf('### GitHub Action'), readme.indexOf('### Expo'));
  assert.match(section, /uses: hanif-2000\/rn-16kb-check@\S+/);
  for (const name of inputNames) assert.ok(section.includes(`| \`${name}\` |`), `README does not list the ${name} input`);
});

test('package.json exports ./package.json and keeps the main entry', () => {
  assert.deepEqual(pkg.exports, {
    '.': { types: './src/index.d.ts', default: './src/index.js' },
    './package.json': './package.json',
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));
  const link = path.join(dir, 'node_modules', pkg.name);
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(ROOT, link, 'junction');
  const require = createRequire(path.join(dir, 'index.js'));
  assert.equal(require(`${pkg.name}/package.json`).version, pkg.version);
});

test('version 0.4.0 has a changelog entry at the top', () => {
  assert.equal(pkg.version, '0.4.0');
  assert.match(read('CHANGELOG.md'), /^# Changelog\n\n## 0\.4\.0\n/);
});

test('CI runs on Node 18, 20, 22 and 24 on three operating systems', () => {
  const ci = read('.github', 'workflows', 'ci.yml');
  assert.match(ci, /^ {8}node: \[18, 20, 22, 24\]$/m);
  assert.match(ci, /^ {8}os: \[ubuntu-latest, macos-latest, windows-latest\]$/m);
});

// The script itself, run with bash the way the runner does. Skipped on Windows, where `bash`
// on the PATH may be WSL and not the Git Bash that GitHub's `shell: bash` uses.
const noBash = process.platform === 'win32' ? 'bash from the PATH is not reliable on Windows'
  : spawnSync('bash', ['--version']).status !== 0 && 'bash not found';

function runAction(inputs, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), data);
  }
  const summary = path.join(dir, 'summary.md');
  fs.writeFileSync(summary, '');
  const file = path.join(dir, 'step.sh');
  fs.writeFileSync(file, script);
  const env = { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: dir, GITHUB_ACTION_PATH: ROOT, GITHUB_STEP_SUMMARY: summary };
  // Defaults as GitHub fills them in from action.yml.
  const all = { path: '', project: '', ignore: '', 'fail-on-empty': 'true', all: 'false', 'no-gradle-cache': 'true', summary: 'false', args: '', ...inputs };
  for (const [k, v] of Object.entries(all)) env[`INPUT_${k.toUpperCase().replaceAll('-', '_')}`] = v;
  const r = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', file], { encoding: 'utf8', cwd: dir, env });
  return { ...r, dir, summary: fs.readFileSync(summary, 'utf8') };
}

const good = makeElf();
const bad = makeElf({ aligns: [4096] });
const apk = (...libs) => makeZip(libs.map(([name, data]) => ({ name: `lib/arm64-v8a/${name}`, data, compress: true })));

test('action script: exit code is the CLI\'s (0 pass, 1 fail, 2 missing file)', { skip: noBash }, () => {
  const pass = runAction({ path: 'app.apk' }, { 'app.apk': apk(['liba.so', good]) });
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(pass.summary, '');
  const fail = runAction({ path: 'app.apk' }, { 'app.apk': apk(['liba.so', good], ['libbad.so', bad]) });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /libbad\.so/);
  assert.equal(runAction({ path: 'nope.apk' }, {}).status, 2);
  const noPath = runAction({}, {});
  assert.equal(noPath.status, 2);
  assert.match(noPath.stderr, /input 'path' is required/);
});

test('action script: summary appends the Markdown report and keeps the exit code', { skip: noBash }, () => {
  const fail = runAction({ path: 'app.apk', summary: 'true' }, { 'app.apk': apk(['libbad.so', bad]) });
  assert.equal(fail.status, 1);
  assert.match(fail.summary, /libbad\.so/);
  assert.equal(fail.summary, fail.stdout);
  const direct = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'rn-16kb-check.js'), 'app.apk', '--fail-on-empty', '--no-gradle-cache', '--markdown'], { encoding: 'utf8', cwd: fail.dir });
  assert.equal(fail.stdout, direct.stdout);
  const pass = runAction({ path: 'app.apk', summary: 'true' }, { 'app.apk': apk(['liba.so', good]) });
  assert.equal(pass.status, 0);
  assert.notEqual(pass.summary, '');
});

test('action script: ignore (one per line), all, fail-on-empty, project and args reach the CLI', { skip: noBash }, () => {
  const files = { 'app.apk': apk(['liba.so', good], ['libbad.so', bad], ['libworse.so', bad]), 'proj/package.json': '{}' };
  assert.equal(runAction({ path: 'app.apk', ignore: 'libbad.so\r\n\nlibworse.so\n' }, files).status, 0);
  assert.equal(runAction({ path: 'app.apk', ignore: 'libbad.so' }, files).status, 1);
  assert.equal(runAction({ path: 'app.apk', args: '--ignore lib*.so', 'fail-on-empty': 'false' }, files).status, 0);
  assert.equal(runAction({ path: 'app.apk', args: '--ignore lib*.so' }, files).status, 1); // nothing checked, fail-on-empty is on
  assert.match(runAction({ path: 'app.apk', args: '--ignore\nlibbad.so --ignore=libworse.so', all: 'true' }, files).stdout, /liba\.so/);
  assert.doesNotMatch(runAction({ path: 'app.apk', ignore: 'libbad.so\nlibworse.so' }, files).stdout, /PASS +liba\.so/);
  assert.equal(runAction({ path: 'app.apk', project: 'proj', ignore: 'libbad.so\nlibworse.so' }, files).status, 0);
  const missing = runAction({ path: 'app.apk', project: 'no such dir' }, files);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Project directory not found: no such dir/);
  const json = runAction({ path: 'app.apk', args: '--json' }, files);
  assert.equal(JSON.parse(json.stdout).summary.failing, 2);
});

test('action script: input values are data, never shell code or options', { skip: noBash }, () => {
  const files = { 'app.apk': apk(['liba.so', good]), 'my app $(touch pwned-file).apk': apk(['liba.so', good]), '-rf.apk': apk(['liba.so', good]) };
  const odd = runAction({ path: 'my app $(touch pwned-file).apk' }, files);
  assert.equal(odd.status, 0, odd.stderr);
  const dash = runAction({ path: '-rf.apk' }, files);
  assert.equal(dash.status, 0, dash.stderr);
  const evil = '"; touch pwned; echo "$(touch pwned2)`touch pwned3`';
  for (const key of ['path', 'project', 'ignore', 'args']) {
    const r = runAction({ path: 'app.apk', [key]: evil }, files);
    assert.deepEqual(fs.readdirSync(r.dir).filter((f) => f.startsWith('pwned')), [], `${key} was run as code`);
    assert.notEqual(r.status, null);
  }
  assert.deepEqual(fs.readdirSync(odd.dir).filter((f) => f.startsWith('pwned')), []);
  // args is split on whitespace without globbing: "*" stays a pattern for the CLI.
  const star = runAction({ path: 'app.apk', args: '--ignore *' , 'fail-on-empty': 'false' }, files);
  assert.equal(star.status, 0, star.stderr);
  assert.match(star.stdout, /ignored/i);
});

test('action script: a boolean input that is not true or false is a usage error', { skip: noBash }, () => {
  for (const key of ['fail-on-empty', 'all', 'no-gradle-cache', 'summary']) {
    const r = runAction({ path: 'app.apk', [key]: 'yes' }, { 'app.apk': apk(['liba.so', good]) });
    assert.equal(r.status, 2, key);
    assert.match(r.stderr, new RegExp(`input '${key}' must be true or false`));
  }
});
