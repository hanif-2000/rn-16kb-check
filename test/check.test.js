import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { inspectElf, isAligned16k, openZip, check16k } from '../src/index.js';
import { makeElf, makeZip } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'rn-16kb-check.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));

test('ELF: 64-bit library with 16 KB segments is aligned', () => {
  const info = inspectElf(makeElf({ aligns: [16384, 16384, 65536] }));
  assert.equal(info.bits, 64);
  assert.equal(info.machine, 'arm64-v8a');
  assert.equal(info.minLoadAlign, 16384);
  assert.equal(isAligned16k(info), true);
});

test('ELF: one 4 KB segment makes the library fail', () => {
  const info = inspectElf(makeElf({ aligns: [16384, 4096] }));
  assert.equal(info.minLoadAlign, 4096);
  assert.equal(isAligned16k(info), false);
});

test('ELF: 32-bit libraries are parsed', () => {
  const info = inspectElf(makeElf({ bits: 32, machine: 40, aligns: [4096] }));
  assert.equal(info.bits, 32);
  assert.equal(info.machine, 'armeabi-v7a');
});

test('ELF: non-ELF input throws', () => {
  assert.throws(() => inspectElf(Buffer.from('definitely not an elf file at all, padding padding padding')), /Not an ELF/);
});

test('ZIP: reads stored and deflated entries', () => {
  const zip = openZip(makeZip([
    { name: 'a.txt', data: Buffer.from('hello') },
    { name: 'b.txt', data: Buffer.from('world'.repeat(100)), compress: true },
  ]));
  assert.deepEqual(zip.entries.map((e) => e.name), ['a.txt', 'b.txt']);
  assert.equal(zip.extract(zip.entries[0]).toString(), 'hello');
  assert.equal(zip.extract(zip.entries[1]).toString(), 'world'.repeat(100));
});

test('APK: stored library on a 16 KB boundary passes, misaligned one fails zip alignment', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'AndroidManifest.xml', data: Buffer.from('<manifest/>') },
    { name: 'lib/arm64-v8a/libgood.so', data: makeElf(), alignTo: 16384 },
    { name: 'lib/arm64-v8a/libshifted.so', data: makeElf(), alignTo: 16384, misalignBy: 4096 },
    { name: 'lib/arm64-v8a/libdeflated.so', data: makeElf(), compress: true },
    { name: 'lib/arm64-v8a/libold.so', data: makeElf({ aligns: [4096] }), compress: true },
    { name: 'lib/armeabi-v7a/libold.so', data: makeElf({ bits: 32, machine: 40, aligns: [4096] }), compress: true },
  ]));
  const r = check16k(apk, { project: dir });
  const by = Object.fromEntries(r.libraries.map((l) => [`${l.abi}/${l.file}`, l]));

  assert.equal(by['arm64-v8a/libgood.so'].status, 'ok');
  assert.equal(by['arm64-v8a/libgood.so'].zipAligned, true);
  assert.equal(by['arm64-v8a/libshifted.so'].status, 'fail');
  assert.equal(by['arm64-v8a/libshifted.so'].elfAligned, true);
  assert.equal(by['arm64-v8a/libshifted.so'].zipAligned, false);
  assert.equal(by['arm64-v8a/libdeflated.so'].status, 'ok');
  assert.equal(by['arm64-v8a/libdeflated.so'].zipAligned, undefined);
  assert.equal(by['arm64-v8a/libold.so'].status, 'fail');
  assert.equal(by['armeabi-v7a/libold.so'].status, 'skipped');
  assert.deepEqual(
    { checked: r.summary.checked, failing: r.summary.failing, skipped: r.summary.skipped },
    { checked: 4, failing: 2, skipped: 1 },
  );
});

test('AAB: ABI comes from base/lib/<abi>/ and zip alignment is not checked', () => {
  const dir = tmp();
  const aab = path.join(dir, 'app.aab');
  fs.writeFileSync(aab, makeZip([
    { name: 'base/lib/arm64-v8a/libfine.so', data: makeElf(), misalignBy: 1 },
    { name: 'base/lib/x86_64/libbad.so', data: makeElf({ machine: 62, aligns: [4096] }) },
  ]));
  const r = check16k(aab, { project: dir });
  const by = Object.fromEntries(r.libraries.map((l) => [l.file, l]));
  assert.equal(by['libfine.so'].abi, 'arm64-v8a');
  assert.equal(by['libfine.so'].status, 'ok');
  assert.equal(by['libbad.so'].abi, 'x86_64');
  assert.equal(by['libbad.so'].status, 'fail');
});

test('maps failing libraries to the npm package that ships them (loose .so and .aar)', () => {
  const project = tmp();
  const pkgA = path.join(project, 'node_modules', 'react-native-loose');
  fs.mkdirSync(path.join(pkgA, 'android', 'libs', 'arm64-v8a'), { recursive: true });
  fs.writeFileSync(path.join(pkgA, 'package.json'), JSON.stringify({ name: 'react-native-loose', version: '1.2.3' }));
  fs.writeFileSync(path.join(pkgA, 'android', 'libs', 'arm64-v8a', 'libloose.so'), makeElf({ aligns: [4096] }));

  const pkgB = path.join(project, 'node_modules', '@scope', 'aar-lib');
  fs.mkdirSync(path.join(pkgB, 'android'), { recursive: true });
  fs.writeFileSync(path.join(pkgB, 'package.json'), JSON.stringify({ name: '@scope/aar-lib', version: '4.0.0' }));
  fs.writeFileSync(path.join(pkgB, 'android', 'prebuilt.aar'),
    makeZip([{ name: 'jni/arm64-v8a/libfromaar.so', data: makeElf({ aligns: [4096] }), compress: true }]));

  // Build output: the package's own compiled library, plus a copy of a React
  // Native core library that must NOT be attributed to this package.
  const out = path.join(pkgA, 'android', 'build', 'intermediates', 'arm64-v8a');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'libbuildonly.so'), makeElf({ aligns: [4096] }));
  fs.writeFileSync(path.join(out, 'libreactnative.so'), makeElf());

  const apk = path.join(project, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'lib/arm64-v8a/libbuildonly.so', data: makeElf({ aligns: [4096] }), compress: true },
    { name: 'lib/arm64-v8a/libloose.so', data: makeElf({ aligns: [4096] }), compress: true },
    { name: 'lib/arm64-v8a/libfromaar.so', data: makeElf({ aligns: [4096] }), compress: true },
    { name: 'lib/arm64-v8a/libreactnative.so', data: makeElf(), compress: true },
  ]));

  const r = check16k(apk, { project });
  const by = Object.fromEntries(r.libraries.map((l) => [l.file, l]));
  assert.equal(by['libloose.so'].source, 'react-native-loose@1.2.3');
  assert.equal(by['libfromaar.so'].source, '@scope/aar-lib@4.0.0');
  assert.equal(by['libreactnative.so'].source, 'react-native (core)');
  assert.equal(by['libbuildonly.so'].source, 'react-native-loose@1.2.3');
});

test('CLI: exit codes and --json', () => {
  const dir = tmp();
  const good = path.join(dir, 'good.apk');
  const bad = path.join(dir, 'bad.apk');
  fs.writeFileSync(good, makeZip([{ name: 'lib/arm64-v8a/liba.so', data: makeElf(), compress: true }]));
  fs.writeFileSync(bad, makeZip([{ name: 'lib/arm64-v8a/liba.so', data: makeElf({ aligns: [4096] }), compress: true }]));
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });

  assert.equal(run(good).status, 0);
  const failing = run(bad);
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /FAIL\s+liba\.so/);

  const json = JSON.parse(run(bad, '--json').stdout);
  assert.equal(json.summary.failing, 1);
  assert.equal(json.libraries[0].loadAlign, 4096);

  assert.equal(run(path.join(dir, 'missing.apk')).status, 2);
  assert.equal(run(good, '--nope').status, 2);
  assert.equal(run('--version').stdout.trim(), JSON.parse(fs.readFileSync(path.join(path.dirname(BIN), '..', 'package.json'), 'utf8')).version);
});
