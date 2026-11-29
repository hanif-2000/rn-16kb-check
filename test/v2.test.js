// Tests for 0.2.0: nested .apks, unreadable libraries, --ignore, Markdown,
// manifest parsing and the --boot runtime check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { check16k, readPackageName, bootCheck, BootSetupError, markdownReport } from '../src/index.js';
import { findProblems, parseDevices } from '../src/boot.js';
import { packageName } from '../src/report.js';
import { makeElf, makeZip, makeAxml } from './helpers.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'rn-16kb-check.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));
const run = (cwd, args, env = {}) =>
  spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ...env } });

const bad = () => makeElf({ aligns: [4096] });

test('.apks: libraries inside nested split APKs are checked, with zip alignment', () => {
  const dir = tmp();
  const split = makeZip([
    { name: 'lib/arm64-v8a/libgood.so', data: makeElf(), alignTo: 16384 },
    { name: 'lib/arm64-v8a/libold.so', data: bad(), compress: true },
    { name: 'lib/arm64-v8a/libshifted.so', data: makeElf(), alignTo: 16384, misalignBy: 4096 },
  ]);
  const apks = path.join(dir, 'app.apks');
  fs.writeFileSync(apks, makeZip([
    { name: 'toc.pb', data: Buffer.from('toc') },
    { name: 'splits/base-arm64_v8a.apk', data: split },
  ]));
  const r = check16k(apks, { project: dir });
  const by = Object.fromEntries(r.libraries.map((l) => [l.file, l]));
  assert.equal(by['libgood.so'].status, 'ok');
  assert.equal(by['libold.so'].status, 'fail');
  assert.equal(by['libshifted.so'].zipAligned, false);
  assert.equal(by['libshifted.so'].status, 'fail');
  assert.equal(by['libold.so'].path, 'splits/base-arm64_v8a.apk!/lib/arm64-v8a/libold.so');
  assert.equal(run(dir, [apks]).status, 1);
});

test('archives under assets/ of an APK are not scanned', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'lib/arm64-v8a/liba.so', data: makeElf(), compress: true },
    { name: 'assets/plugin.apk', data: makeZip([{ name: 'lib/arm64-v8a/libplugin.so', data: bad(), compress: true }]) },
  ]));
  const r = check16k(apk, { project: dir });
  assert.deepEqual(r.libraries.map((l) => l.file), ['liba.so']);
});

test('an unreadable library fails the check instead of passing silently', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'lib/arm64-v8a/libjunk.so', data: Buffer.from('not an elf file, just some padding bytes here.........'), compress: true },
  ]));
  const r = check16k(apk, { project: dir });
  assert.equal(r.summary.errors, 1);
  assert.equal(r.summary.ok, false);
  const out = run(dir, [apk]);
  assert.equal(out.status, 1);
  assert.doesNotMatch(out.stdout, /All 0/);
  assert.match(out.stdout, /could not be read/);

  // --ignore accepts it explicitly
  const ignored = run(dir, [apk, '--ignore', 'libjunk.so']);
  assert.equal(ignored.status, 0);
  assert.match(ignored.stdout, /1 ignored/);
});

test('--ignore supports wildcards and paths, and ignored failures do not fail the run', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'lib/arm64-v8a/libvendor_a.so', data: bad(), compress: true },
    { name: 'lib/arm64-v8a/libvendor_b.so', data: bad(), compress: true },
    { name: 'lib/arm64-v8a/libmine.so', data: bad(), compress: true },
  ]));
  assert.equal(check16k(apk, { project: dir, ignore: ['libvendor_*.so'] }).summary.failing, 1);
  const r = check16k(apk, { project: dir, ignore: ['libvendor_*.so', 'lib/arm64-v8a/libmine.so'] });
  assert.equal(r.summary.failing, 0);
  assert.equal(r.summary.ignored, 3);
  assert.equal(run(dir, [apk, '--ignore=libvendor_*.so', '--ignore', 'libmine.so']).status, 0);
});

test('only 32-bit libraries: no misleading "All 0 libraries pass" line', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'lib/armeabi-v7a/liba.so', data: makeElf({ bits: 32, machine: 40, aligns: [4096] }), compress: true },
  ]));
  const out = run(dir, [apk]);
  assert.equal(out.status, 0);
  assert.doesNotMatch(out.stdout, /All 0/);
  assert.match(out.stdout, /No 64-bit libraries left to check/);
});

test('--markdown prints a table of failing libraries', () => {
  const dir = tmp();
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([{ name: 'lib/arm64-v8a/libold.so', data: bad(), compress: true }]));
  const out = run(dir, [apk, '--markdown']);
  assert.equal(out.status, 1);
  assert.match(out.stdout, /^## 16 KB page size check/m);
  assert.match(out.stdout, /\| `libold\.so` \| arm64-v8a \| ELF segments aligned to 4 KB/);
  assert.equal(run(dir, [apk, '--markdown', '--json']).status, 2);
});

test('fix hint names scoped packages correctly, with or without a version', () => {
  assert.equal(packageName('@scope/pkg@1.2.3'), '@scope/pkg');
  assert.equal(packageName('@scope/pkg'), '@scope/pkg');
  assert.equal(packageName('plain@2.0.0, other@1.0.0'), 'plain');
});

test('manifest: package name from UTF-8, UTF-16 and typed-value AXML', () => {
  assert.equal(readPackageName(makeAxml({ pkg: 'com.app.one' })), 'com.app.one');
  assert.equal(readPackageName(makeAxml({ pkg: 'com.app.two', utf8: false })), 'com.app.two');
  assert.equal(readPackageName(makeAxml({ pkg: 'com.app.three', typedOnly: true })), 'com.app.three');
  assert.throws(() => readPackageName(Buffer.from('<manifest package="x"/>')), /Not a binary/);
});

// ---- --boot -------------------------------------------------------------

/** Fake adb: answers by the command, records every call. */
function fakeAdb({ devices = ['emulator-5554'], pageSize = '16384', alive = true, crash = '', main = '', install = 'Success', launcher = true, installed = false, pageSizeCompat = '0' } = {}) {
  const calls = [];
  const exec = (args) => {
    calls.push(args.join(' '));
    const a = args[0] === '-s' ? args.slice(2) : args;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (a[0] === 'devices') return ok(`List of devices attached\n${devices.map((d) => `${d}\tdevice`).join('\n')}\n`);
    if (a[0] === 'install') return ok(install);
    if (a[0] === 'uninstall') return ok('Success');
    if (a[0] === 'shell' && a[1] === 'pm' && a[2] === 'path') return installed ? ok('package:/data/app/base.apk\n') : { status: 1, stdout: '', stderr: '' };
    if (a[0] === 'shell' && a[1] === 'dumpsys') return ok(pageSizeCompat === null ? '  Package [x]\n' : `    pageSizeCompat=${pageSizeCompat}\n`);
    if (a[0] === 'logcat' && a.includes('-d')) return ok(a.includes('crash') ? crash : main);
    if (a[0] === 'logcat') return ok();
    if (a[0] === 'shell' && a[1] === 'getconf') return ok(`${pageSize}\n`);
    if (a[0] === 'shell' && a[1] === 'getprop') return ok('x86_64\n');
    if (a[0] === 'shell' && a[1] === 'cmd' && a[2] === 'package') {
      const pkg = a[a.length - 1];
      return ok(launcher ? `priority=0 preferredOrder=0 match=0x108000\n${pkg}/.MainActivity\n` : 'No activity found\n');
    }
    if (a[0] === 'shell' && a[1] === 'am') return ok(`Starting: Intent { cmp=${a[a.length - 1]} }\nStatus: ok\nComplete\n`);
    if (a[0] === 'shell' && a[1] === 'pidof') return alive ? ok('4242\n') : { status: 1, stdout: '', stderr: '' };
    throw new Error(`unexpected adb call: ${args.join(' ')}`);
  };
  return { exec, calls };
}

function apkWithManifest(dir, pkg = 'com.example.app') {
  const apk = path.join(dir, 'app.apk');
  fs.writeFileSync(apk, makeZip([
    { name: 'AndroidManifest.xml', data: makeAxml({ pkg }), compress: true },
    { name: 'lib/x86_64/liba.so', data: makeElf({ machine: 62 }), compress: true },
  ]));
  return apk;
}

const noSleep = async () => {};

test('boot: app that stays up on a 16 KB device passes, package read from the APK', async () => {
  const apk = apkWithManifest(tmp(), 'com.rn.demo');
  const adb = fakeAdb();
  const r = await bootCheck({ apk, exec: adb.exec, sleep: noSleep });
  assert.equal(r.ok, true);
  assert.equal(r.packageName, 'com.rn.demo');
  assert.equal(r.pageSize, 16384);
  assert.equal(r.abi, 'x86_64');
  assert.ok(adb.calls.some((c) => c === `-s emulator-5554 install -t ${apk}`));
  assert.ok(!adb.calls.some((c) => c.includes('uninstall')));
  assert.equal(r.compatMode, false);
  assert.equal(r.pageSizeCompat, 0);
  assert.ok(adb.calls.some((c) => c === '-s emulator-5554 shell am start -W -n com.rn.demo/.MainActivity'));
});

test('boot: Android 16 page-size compat mode fails even though the app runs', async () => {
  const apk = apkWithManifest(tmp());
  // As measured on an Android 16 16 KB emulator with a 4 KB-aligned library.
  const main = '11-29 11:31:51.833   655   675 W AppWarnings: Showing PageSizeMismatchDialog for package com.example.app';
  const r = await bootCheck({ apk, exec: fakeAdb({ pageSizeCompat: '4', main }).exec, sleep: noSleep });
  assert.equal(r.alive, true);
  assert.equal(r.compatMode, true);
  assert.equal(r.ok, false);
  assert.match(r.problems.join('\n'), /PageSizeMismatchDialog/);
  // Older Android without the field: no compat signal, not a failure by itself.
  const old = await bootCheck({ apk, exec: fakeAdb({ pageSizeCompat: null }).exec, sleep: noSleep });
  assert.equal(old.compatMode, false);
  assert.equal(old.ok, true);
});

test('boot: an existing install is removed first, so stale compat state is not reused', async () => {
  const apk = apkWithManifest(tmp());
  const adb = fakeAdb({ installed: true });
  await bootCheck({ apk, exec: adb.exec, sleep: noSleep });
  const uninstallAt = adb.calls.indexOf('-s emulator-5554 uninstall com.example.app');
  const installAt = adb.calls.findIndex((c) => c.startsWith('-s emulator-5554 install '));
  assert.ok(uninstallAt >= 0 && uninstallAt < installAt);
});

test('boot: dlopen failure in logcat fails even if the process is alive', async () => {
  const apk = apkWithManifest(tmp());
  // threadtime format, as captured; the WVCdm line is a system process and must be ignored.
  const main = [
    '11-29 11:29:45.600   496   496 W WVCdm   : dlopen failed: library "liboemcrypto.so" not found',
    '11-29 11:30:24.329   655   684 I ActivityManager: Start proc 4242:com.example.app/u0a213 for next-top-activity',
    '11-29 11:30:24.500  4242  4242 E AndroidRuntime: java.lang.UnsatisfiedLinkError: dlopen failed: couldn\'t map "/data/app/libold.so" segment 1: Invalid argument',
  ].join('\n');
  const r = await bootCheck({ apk, exec: fakeAdb({ main }).exec, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.alive, true);
  assert.match(r.problems.join('\n'), /couldn't map/);
  assert.doesNotMatch(r.problems.join('\n'), /liboemcrypto/);
});

test('boot: app that died is reported, with its crash report', async () => {
  const apk = apkWithManifest(tmp());
  const crash = 'E/AndroidRuntime: FATAL EXCEPTION: main\nE/AndroidRuntime: Process: com.example.app, PID: 4242\nE/AndroidRuntime: java.lang.RuntimeException: boom';
  const r = await bootCheck({ apk, exec: fakeAdb({ alive: false, crash }).exec, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(r.alive, false);
  assert.match(r.problems.join('\n'), /FATAL EXCEPTION/);
});

test("boot: other processes' crashes and dlopen failures are not blamed on this app", () => {
  const crash = 'E/AndroidRuntime: FATAL EXCEPTION: main\nE/AndroidRuntime: Process: com.other.app, PID: 1';
  const main = [
    '11-29 11:30:24.329   655   684 I ActivityManager: Start proc 5084:com.example.app/u0a213 for activity',
    '11-29 11:30:25.000    99    99 F libc    : Fatal signal 11 (SIGSEGV), code 1 in tid 99 (RenderThread), pid 99 (com.other.app)',
    '11-29 11:29:40.937  1747  1932 D nativeloader: Load libgeller.so (caller=Velvet.apk): dlopen failed: library "libgeller.so" not found',
    // same prefix, different app
    '11-29 11:30:26.000   655   684 I ActivityManager: Start proc 7000:com.example.app.helper/u0a214 for service',
    '11-29 11:30:26.100  7000  7000 E linker  : dlopen failed: couldn\'t map "libx.so"',
  ].join('\n');
  assert.deepEqual(findProblems({ crash, main }, 'com.example.app'), []);
  // a pid known from pidof counts even without a Start proc line
  const line = '11-29 11:30:27.000  8000  8000 E linker  : dlopen failed: couldn\'t map "liby.so"';
  assert.deepEqual(findProblems({ main: line }, 'com.example.app', ['8000']), [line.trim()]);
});

test('boot: refuses to run on a 4 KB device, with several devices, or without a device', async () => {
  const apk = apkWithManifest(tmp());
  await assert.rejects(bootCheck({ apk, exec: fakeAdb({ pageSize: '4096' }).exec, sleep: noSleep }), (e) =>
    e instanceof BootSetupError && /4096-byte memory pages/.test(e.message));
  await assert.rejects(bootCheck({ apk, exec: fakeAdb({ devices: ['a', 'b'] }).exec, sleep: noSleep }), /--device/);
  await assert.rejects(bootCheck({ apk, exec: fakeAdb({ devices: [] }).exec, sleep: noSleep }), /No device/);
  await assert.rejects(bootCheck({ apk, device: 'zzz', exec: fakeAdb().exec, sleep: noSleep }), /zzz is not connected/);
  const chosen = await bootCheck({ apk, device: 'b', exec: fakeAdb({ devices: ['a', 'b'] }).exec, sleep: noSleep });
  assert.equal(chosen.device, 'b');
});

test('boot: an app without a launcher activity is a setup error', async () => {
  const apk = apkWithManifest(tmp());
  await assert.rejects(bootCheck({ apk, exec: fakeAdb({ launcher: false }).exec, sleep: noSleep }), /no launcher activity/);
});

test('boot: needs an APK and reports install failures', async () => {
  await assert.rejects(bootCheck({ apk: 'app-release.aab', exec: fakeAdb().exec }), /needs an \.apk/);
  const apk = apkWithManifest(tmp());
  await assert.rejects(
    bootCheck({ apk, exec: fakeAdb({ install: 'Failure [INSTALL_FAILED_NO_MATCHING_ABIS]' }).exec, sleep: noSleep }),
    /INSTALL_FAILED_NO_MATCHING_ABIS/,
  );
});

test('parseDevices ignores offline and unauthorized devices', () => {
  const out = 'List of devices attached\nemulator-5554\tdevice\nR58M\tunauthorized\nZX1\toffline\n\n';
  assert.deepEqual(parseDevices(out), ['emulator-5554']);
});

test('CLI --boot end to end with a fake adb on ANDROID_HOME', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  const apk = apkWithManifest(dir, 'com.cli.demo');
  const sdk = path.join(dir, 'sdk');
  fs.mkdirSync(path.join(sdk, 'platform-tools'), { recursive: true });
  const adbPath = path.join(sdk, 'platform-tools', 'adb');
  fs.writeFileSync(adbPath, `#!${process.execPath}
const a = process.argv.slice(2); const b = a[0] === '-s' ? a.slice(2) : a;
const page = process.env.FAKE_PAGE || '16384';
if (b[0] === 'devices') console.log('List of devices attached\\nemulator-5554\\tdevice');
else if (b[0] === 'install') console.log('Success');
else if (b[1] === 'getconf') console.log(page);
else if (b[1] === 'getprop') console.log('x86_64');
else if (b[1] === 'pidof') console.log('77');
else if (b[1] === 'cmd') console.log('priority=0\\ncom.cli.demo/.Main');
else if (b[1] === 'am') console.log('Status: ok');
else if (b[1] === 'pm') process.exit(1);
else if (b[1] === 'dumpsys') console.log('    pageSizeCompat=' + (process.env.FAKE_COMPAT || '0'));
`);
  fs.chmodSync(adbPath, 0o755);
  const env = { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: '' };

  const ok = run(dir, [apk, '--boot', '--wait', '0'], env);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Runtime check/);
  assert.match(ok.stdout, /package: com\.cli\.demo/);

  const json = JSON.parse(run(dir, [apk, '--boot', '--wait=0', '--json'], env).stdout);
  assert.equal(json.boot.ok, true);

  const compat = run(dir, [apk, '--boot', '--wait', '0'], { ...env, FAKE_COMPAT: '4' });
  assert.equal(compat.status, 1);
  assert.match(compat.stdout, /compatibility mode/);

  const wrongPage = run(dir, [apk, '--boot', '--wait', '0'], { ...env, FAKE_PAGE: '4096' });
  assert.equal(wrongPage.status, 2);
  assert.match(wrongPage.stdout, /All 1 64-bit libraries support 16 KB pages/); // static report still printed
  assert.match(wrongPage.stderr, /4096-byte memory pages/);

  assert.equal(run(dir, [apk, '--wait', '3']).status, 2); // --wait without --boot
});
