// Regression tests for 0.3.6: bundles inside a .zip or a folder, linked packages, CMake source
// names, zip entries with "\" separators, unreadable files in a folder, damaged archives,
// an end-of-directory signature inside the archive comment, and inputs named like object properties.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeElf, makeZip, makeBundleConfig } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'rn-16kb-check.js');
const api = await import(pathToFileURL(path.join(ROOT, 'src', 'index.js')).href); // file:// URL: Windows paths are not valid ESM specifiers
const packages = await import(pathToFileURL(path.join(ROOT, 'src', 'packages.js')).href);
const { check16k } = api;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const good = makeElf();
const bad = makeElf({ aligns: [4096] });
const opts = (project) => ({ project, gradleHome: false });
const cli = (args, cwd) => spawnSync(process.execPath, [BIN, ...args, '--no-gradle-cache'], { encoding: 'utf8', cwd });

test('a bundle asking for 4 KB alignment fails inside a .zip and inside a folder too', () => {
  const dir = tmp();
  const aab = makeZip([{ name: 'BundleConfig.pb', data: makeBundleConfig({ alignment: 1 }) }, { name: 'base/lib/arm64-v8a/liba.so', data: good, compress: true }]);
  write(path.join(dir, 'artifact.zip'), makeZip([{ name: 'app-release.aab', data: aab }]));
  write(path.join(dir, 'out', 'bundle', 'app.aab'), aab);

  const zipped = check16k(path.join(dir, 'artifact.zip'), opts(dir));
  assert.equal(zipped.summary.ok, false);
  assert.deepEqual(zipped.bundle, { pageAlignment: '4K', uncompressNativeLibraries: true, path: 'app-release.aab' });

  const folder = check16k(path.join(dir, 'out'), opts(dir));
  assert.equal(folder.summary.ok, false);
  assert.equal(folder.bundle.path, 'bundle/app.aab');

  const r = cli([path.join(dir, 'artifact.zip')], dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /The bundle app-release\.aab asks for 4 KB zip alignment/);
});

test('of several bundles, the one asking for 4 KB decides the result; a direct .aab has no path', () => {
  const dir = tmp();
  const aab = (alignment) => makeZip([{ name: 'BundleConfig.pb', data: makeBundleConfig({ alignment }) }, { name: 'base/lib/arm64-v8a/liba.so', data: good, compress: true }]);
  write(path.join(dir, 'out', 'a-16k.aab'), aab(2));
  write(path.join(dir, 'out', 'b-4k.aab'), aab(1));
  write(path.join(dir, 'direct.aab'), aab(2));
  const folder = check16k(path.join(dir, 'out'), opts(dir));
  assert.equal(folder.bundle.path, 'b-4k.aab');
  assert.equal(folder.summary.ok, false);
  const direct = check16k(path.join(dir, 'direct.aab'), opts(dir));
  assert.deepEqual(direct.bundle, { pageAlignment: '16K', uncompressNativeLibraries: true });
  assert.equal(direct.summary.ok, true);
});

test('a library from a package linked into node_modules is named', { skip: process.platform === 'win32' && 'symlinks need extra rights on Windows' }, () => {
  const dir = tmp();
  const app = path.join(dir, 'apps', 'mobile');
  write(path.join(dir, 'packages', 'my-native', 'package.json'), JSON.stringify({ name: 'my-native', version: '0.1.0' }));
  write(path.join(dir, 'packages', 'my-native', 'android', 'src', 'main', 'jniLibs', 'arm64-v8a', 'libmynative.so'), bad);
  write(path.join(dir, 'packages', '@scope-pkg', 'package.json'), JSON.stringify({ name: '@acme/scoped', version: '2.0.0' }));
  write(path.join(dir, 'packages', '@scope-pkg', 'libs', 'libscoped.so'), bad);
  fs.mkdirSync(path.join(app, 'node_modules', '@acme'), { recursive: true });
  fs.symlinkSync(path.join(dir, 'packages', 'my-native'), path.join(app, 'node_modules', 'my-native'), 'dir');
  fs.symlinkSync(path.join(dir, 'packages', '@scope-pkg'), path.join(app, 'node_modules', '@acme', 'scoped'), 'dir');
  // A link that points back up must not loop.
  fs.symlinkSync(app, path.join(dir, 'packages', 'my-native', 'loop'), 'dir');

  write(path.join(dir, 'app.apk'), makeZip([{ name: 'lib/arm64-v8a/libmynative.so', data: bad }, { name: 'lib/arm64-v8a/libscoped.so', data: bad }]));
  const res = check16k(path.join(dir, 'app.apk'), opts(app));
  const by = Object.fromEntries(res.libraries.map((l) => [l.file, l.source]));
  assert.deepEqual(by, { 'libmynative.so': 'my-native@0.1.0', 'libscoped.so': '@acme/scoped@2.0.0' });
});

test('cmakeLibraryNames: a source file called static.cpp or interface.cpp does not hide a SHARED library', () => {
  const names = packages.cmakeLibraryNames;
  assert.deepEqual(names('add_library(staticnamed SHARED\n  static.cpp\n  other.cpp)'), ['staticnamed']);
  assert.deepEqual(names('add_library(foo SHARED src/interface.cpp)'), ['foo']);
  assert.deepEqual(names('add_library(bar object.cpp)'), ['bar']);
  assert.deepEqual(names('add_library(pre SHARED IMPORTED)\nadd_library(al ALIAS real)\nadd_library(st STATIC a.cpp)'), []);
});

test('zip entries written with "\\" between folders get a plain file name and a package', () => {
  const dir = tmp();
  write(path.join(dir, 'node_modules', 'rn-win', 'package.json'), JSON.stringify({ name: 'rn-win', version: '1.0.0' }));
  write(path.join(dir, 'node_modules', 'rn-win', 'android', 'libs', 'arm64-v8a', 'libwin.so'), bad);
  write(path.join(dir, 'win.zip'), makeZip([{ name: 'jniLibs\\arm64-v8a\\libwin.so', data: bad }, { name: 'jniLibs\\arm64-v8a\\libskip.so', data: bad }]));
  const res = check16k(path.join(dir, 'win.zip'), { ...opts(dir), ignore: ['libskip.so'] });
  const win = res.libraries.find((l) => l.file === 'libwin.so');
  assert.equal(win.source, 'rn-win@1.0.0');
  assert.equal(win.abi, 'arm64-v8a');
  assert.equal(res.summary.ignored, 1);
});

test('an unreadable library in a folder is listed as an error and the rest is still checked', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs file permissions that deny the current user' }, () => {
  const dir = tmp();
  write(path.join(dir, 'in', 'arm64-v8a', 'libbad.so'), bad);
  write(path.join(dir, 'in', 'arm64-v8a', 'libnoperm.so'), good);
  fs.chmodSync(path.join(dir, 'in', 'arm64-v8a', 'libnoperm.so'), 0o000);
  try {
    const r = cli([path.join(dir, 'in'), '--json'], dir);
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout);
    assert.equal(out.summary.failing, 1);
    assert.equal(out.summary.errors, 1);
    assert.match(out.libraries.find((l) => l.file === 'libnoperm.so').error, /EACCES|permission/i);
  } finally {
    fs.chmodSync(path.join(dir, 'in', 'arm64-v8a', 'libnoperm.so'), 0o644);
  }
});

test('a damaged archive is reported as corrupt, not with a raw Buffer error', () => {
  const dir = tmp();
  const zip = makeZip([{ name: 'lib/arm64-v8a/liba.so', data: good }]);
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const countTooBig = Buffer.from(zip); countTooBig.writeUInt16LE(50, eocd + 10);
  const offsetTooBig = Buffer.from(zip); offsetTooBig.writeUInt32LE(zip.length * 4, eocd + 16);
  for (const [name, data] of [['count.apk', countTooBig], ['offset.apk', offsetTooBig]]) {
    write(path.join(dir, name), data);
    const r = cli([path.join(dir, name)], dir);
    assert.equal(r.status, 2, name);
    assert.match(r.stderr, /Corrupt ZIP/, name);
    assert.doesNotMatch(r.stderr, /out of range|outside buffer/, name);
  }
  // Inside a folder it is one error row; the libraries around it are still checked.
  write(path.join(dir, 'in', 'broken.aar'), countTooBig);
  write(path.join(dir, 'in', 'arm64-v8a', 'libok.so'), good);
  const res = check16k(path.join(dir, 'in'), opts(dir));
  assert.match(res.libraries.find((l) => l.file === 'broken.aar').error, /Corrupt ZIP/);
  assert.equal(res.summary.passing, 1);
});

test('an end-of-directory signature inside the archive comment does not make the archive look empty', () => {
  const dir = tmp();
  const zip = makeZip([{ name: 'lib/arm64-v8a/libbad.so', data: bad }]);
  const comment = Buffer.concat([Buffer.from('note '), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(30)]);
  const withComment = Buffer.concat([zip, comment]);
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  withComment.writeUInt16LE(comment.length, eocd + 20);
  write(path.join(dir, 'comment.apk'), withComment);
  const res = check16k(path.join(dir, 'comment.apk'), opts(dir));
  assert.equal(res.summary.failing, 1);
  assert.equal(res.summary.empty, false);
});

test('an input named like an object property (constructor, toString) is an input, not a flag', () => {
  const dir = tmp();
  write(path.join(dir, 'constructor', 'arm64-v8a', 'libx.so'), bad);
  const r = cli(['constructor'], dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /libx\.so/);
  const missing = cli(['toString'], dir);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /not found/i);
});
