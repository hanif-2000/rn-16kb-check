// Tests for 0.3.0: RELRO rule, attribution without build output, nested and
// empty inputs, bundle alignment, piped output, and the --boot safety checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeElf, makeElfSegments, makeZip, makeAxml, makeBundleConfig } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'rn-16kb-check.js');
// Loaded by path so this file can also be run against an older source tree.
const api = await import(pathToFileURL(path.join(ROOT, 'src', 'index.js')).href); // file:// URL: Windows paths are not valid ESM specifiers
const boot = await import(pathToFileURL(path.join(ROOT, 'src', 'boot.js')).href); // file:// URL: Windows paths are not valid ESM specifiers
const packages = await import(pathToFileURL(path.join(ROOT, 'src', 'packages.js')).href); // file:// URL: Windows paths are not valid ESM specifiers
const { check16k, inspectElf, markdownReport, bootCheck, BootSetupError } = api;
const { findProblems } = boot;

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rn16k-'));
const EMPTY_GRADLE = tmp(); // keeps the machine's real Gradle cache out of the tests
const run = (cwd, args, env = {}) =>
  spawnSync(process.execPath, [BIN, ...args], {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', GRADLE_USER_HOME: EMPTY_GRADLE, ...env },
  });
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
};
const bad = () => makeElf({ aligns: [4096] });
const good = () => makeElf();
const check = (input, options = {}) => check16k(input, { gradleHome: false, ...options });
const lib = (result, file) => result.libraries.find((l) => l.file === file);

// ---- W1: RELRO -----------------------------------------------------------

test('RELRO: the four examples from the Android guide', () => {
  // Example 1: RELRO ends at 0xE1000 and .data/.bss follow in the same LOAD -> not compliant.
  const ex1 = inspectElf(makeElfSegments([
    { vaddr: 0, memsz: 0xcfaf0, flags: 5 },
    { vaddr: 0xdfaf0, memsz: 0x4510 },
    { type: 'relro', vaddr: 0xdfaf0, memsz: 0x1510 },
  ]));
  assert.equal(ex1.minLoadAlign, 16384);
  assert.equal(ex1.relroAligned, false);
  // Example 2: RELRO ends on a 16 KB boundary.
  assert.equal(inspectElf(makeElfSegments([
    { vaddr: 0, memsz: 0xcfaf0, flags: 5 }, { vaddr: 0xdfaf0, memsz: 0x3510 }, { type: 'relro', vaddr: 0xdfaf0, memsz: 0x510 },
  ])).relroAligned, true);
  // Example 3: no RELRO.
  assert.equal(inspectElf(makeElfSegments([{ vaddr: 0, memsz: 0x680, flags: 5 }, { vaddr: 0x4680, memsz: 0x1d8 }])).relroAligned, true);
  // Example 4: RELRO fills its LOAD segment.
  assert.equal(inspectElf(makeElfSegments([
    { vaddr: 0, memsz: 0x680, flags: 5 }, { vaddr: 0x4680, memsz: 0x980 }, { type: 'relro', vaddr: 0x4680, memsz: 0x980 },
  ])).relroAligned, true);
  // As lld writes it: RELRO size rounded up past the end of its own LOAD segment.
  assert.equal(inspectElf(makeElfSegments([
    { vaddr: 0, memsz: 0x27fa4, flags: 4 }, { vaddr: 0x700a0, memsz: 0xe948 }, { vaddr: 0x829e8, memsz: 0x107724 },
    { type: 'relro', vaddr: 0x700a0, memsz: 0xef60 },
  ])).relroAligned, true);
});

test('RELRO: a 16 KB-aligned library that breaks the rule fails, with its own reason', () => {
  const dir = tmp();
  const so = write(path.join(dir, 'arm64-v8a', 'librelro.so'), makeElfSegments([
    { vaddr: 0, memsz: 0xcfaf0, flags: 5 }, { vaddr: 0xdfaf0, memsz: 0x4510 }, { type: 'relro', vaddr: 0xdfaf0, memsz: 0x1510 },
  ]));
  const r = check(so);
  assert.equal(r.libraries[0].status, 'fail');
  assert.equal(r.libraries[0].elfAligned, true);
  assert.equal(r.libraries[0].relroAligned, false);
  const cli = run(dir, [so]);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /GNU_RELRO ends off a 16 KB boundary/);
  assert.doesNotMatch(cli.stdout, /ELF segments aligned to/);
});

// ---- W2 / W8 / W9: attribution and hints ---------------------------------

test('cmakeLibraryNames: literal names, ${VARS}, project() and non-shared targets', () => {
  const names = packages.cmakeLibraryNames;
  assert.deepEqual(names('project(rnscreens)\nadd_library(rnscreens\n  SHARED\n  a.cpp)'), ['rnscreens']);
  assert.deepEqual(names('project(GestureHandler)\nset(PACKAGE_NAME "gesturehandler")\nadd_library(${PACKAGE_NAME}\n SHARED a.cpp)'), ['gesturehandler']);
  assert.deepEqual(names('project(NitroMmkv)\nset (PACKAGE_NAME NitroMmkv)\nadd_library(${PACKAGE_NAME} SHARED a.cpp)'), ['NitroMmkv']);
  assert.deepEqual(names('project(VisionCamera)\nadd_library(\n  ${CMAKE_PROJECT_NAME}\n  SHARED\n a.cpp)'), ['VisionCamera']);
  assert.deepEqual(names('add_library(helper STATIC a.cpp)\nadd_library(settings INTERFACE)\nadd_library(pre SHARED IMPORTED)\n# add_library(commented SHARED x)\nadd_library(real SHARED a.cpp)'), ['real']);
  assert.deepEqual(names('project(onlyproject)\nadd_library(${UNKNOWN} SHARED a.cpp)'), ['onlyproject']);
});

function projectWithSources(dir) {
  const nm = path.join(dir, 'node_modules');
  write(path.join(nm, 'react-native-cam', 'package.json'), JSON.stringify({ name: 'react-native-cam', version: '4.0.0' }));
  write(path.join(nm, 'react-native-cam', 'android', 'CMakeLists.txt'), 'project(Cam)\nset(PACKAGE_NAME "VisionCam")\nadd_library(${PACKAGE_NAME} SHARED cam.cpp)\n');
  write(path.join(nm, 'react-native-screens', 'package.json'), JSON.stringify({ name: 'react-native-screens', version: '4.1.0', codegenConfig: { name: 'rnscreens' } }));
  write(path.join(nm, 'react-native-pdf', 'package.json'), JSON.stringify({ name: 'react-native-pdf', version: '6.7.0' }));
  write(path.join(nm, 'react-native-pdf', 'android', 'build.gradle'), "dependencies {\n  implementation 'io.legere:pdfiumandroid:1.0.24'\n}\n");
  // the same library copied into two packages' build output
  for (const p of ['aaa-consumer', 'zzz-owner']) {
    write(path.join(nm, p, 'package.json'), JSON.stringify({ name: p, version: '1.0.0' }));
    write(path.join(nm, p, 'android', 'build', 'intermediates', 'arm64-v8a', 'libshared.so'), bad());
  }
  return dir;
}

function gradleHomeWith(dir, coordinate, version, libName) {
  const [group, artifact] = coordinate.split(':');
  write(
    path.join(dir, 'caches', 'modules-2', 'files-2.1', group, artifact, version, 'abc123', `${artifact}-${version}.aar`),
    makeZip([{ name: `jni/arm64-v8a/${libName}`, data: good(), compress: true }]),
  );
  return dir;
}

const failingApk = (dir, names) =>
  write(path.join(dir, 'app.apk'), makeZip(names.map((n) => ({ name: `lib/arm64-v8a/${n}`, data: bad(), compress: true }))));

test('attribution: libraries built from source are named from CMakeLists.txt and codegen names', () => {
  const dir = projectWithSources(tmp());
  const apk = failingApk(dir, ['libVisionCam.so', 'libreact_codegen_rnscreens.so', 'libappmodules.so', 'libreact_codegen_rncore.so', 'libshared.so']);
  const r = check(apk, { project: dir });
  assert.equal(lib(r, 'libVisionCam.so').source, 'react-native-cam@4.0.0');
  // codegen libraries belong to the package with that codegenConfig name, not to React Native
  assert.equal(lib(r, 'libreact_codegen_rnscreens.so').source, 'react-native-screens@4.1.0');
  assert.equal(lib(r, 'libreact_codegen_rncore.so').source, 'react-native (core)');
  assert.match(lib(r, 'libappmodules.so').source, /^your app/);
  // a codegen library whose package is not installed is still the app's own build output, not a Maven SDK
  assert.equal(lib(check(failingApk(tmp(), ['libreact_codegen_gone.so']), { project: dir }), 'libreact_codegen_gone.so').sourceKind, 'app');
  // found in two packages: both named, in a stable order, and the hint does not pick one
  assert.equal(lib(r, 'libshared.so').source, 'aaa-consumer@1.0.0, zzz-owner@1.0.0');
  const out = run(dir, [apk, '--no-gradle-cache']).stdout;
  assert.match(out, /Found in more than one package \(aaa-consumer, zzz-owner\)/);
  assert.match(out, /fix:  Upgrade react-native-screens to its latest version/);
  assert.match(out, /Built by your own Gradle project/);
});

test('attribution: node_modules hoisted to a parent directory is found', () => {
  const root = projectWithSources(tmp());
  const app = path.join(root, 'apps', 'mobile');
  fs.mkdirSync(app, { recursive: true });
  const r = check(failingApk(app, ['libVisionCam.so']), { project: app });
  assert.equal(r.libraries[0].source, 'react-native-cam@4.0.0');
});

test('attribution: a Maven library is named from the Gradle cache, with the npm package that pulls it in', () => {
  const dir = projectWithSources(tmp());
  const gradleHome = gradleHomeWith(tmp(), 'io.legere:pdfiumandroid', '1.0.24', 'libpdfium.so');
  gradleHomeWith(gradleHome, 'com.vendor:sdk', '2.0', 'libvendor.so');
  const apk = failingApk(dir, ['libpdfium.so', 'libvendor.so', 'libmystery.so']);
  const r = check16k(apk, { project: dir, gradleHome });
  assert.equal(lib(r, 'libpdfium.so').source, 'io.legere:pdfiumandroid (Maven), used by react-native-pdf@6.7.0');
  assert.equal(lib(r, 'libpdfium.so').sourceKind, 'maven');
  assert.equal(lib(r, 'libvendor.so').source, 'com.vendor:sdk (Maven)');
  assert.equal(lib(r, 'libmystery.so').source, null);

  const out = run(dir, [apk], { GRADLE_USER_HOME: gradleHome }).stdout;
  assert.match(out, /Upgrade react-native-pdf \(it pulls in io\.legere:pdfiumandroid\)/);
  assert.match(out, /Upgrade the Maven dependency com\.vendor:sdk/);
  // unknown library: say where it probably comes from instead of "rebuild it with the NDK"
  assert.match(out, /Not found in node_modules — likely a Gradle\/Maven dependency/);
  assert.doesNotMatch(out, /fix:  Rebuild it with NDK/);
  // both linker flags from the Android guide
  assert.match(out, /-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384/);
  // --no-gradle-cache turns the lookup off
  assert.doesNotMatch(run(dir, [apk, '--no-gradle-cache'], { GRADLE_USER_HOME: gradleHome }).stdout, /Maven\)/);
});

// ---- W4 / W5: nothing may be skipped silently ----------------------------

test('directory: an unreadable archive is reported by name and does not hide other failures', () => {
  const dir = tmp();
  write(path.join(dir, 'libs', 'arm64-v8a', 'libbad.so'), bad());
  write(path.join(dir, 'vendor', 'broken.aar'), Buffer.from('this is not a zip'));
  const r = run(dir, [dir, '--json']);
  assert.equal(r.status, 1, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.equal(lib(json, 'libbad.so').status, 'fail');
  assert.equal(lib(json, 'broken.aar').status, 'error');
  assert.match(lib(json, 'broken.aar').path, /vendor.broken\.aar$/);
});

test('containers: .apks inside a .zip, and a .zip inside a directory, are scanned', () => {
  const dir = tmp();
  const apk = makeZip([{ name: 'lib/arm64-v8a/libbad.so', data: bad(), compress: true }]);
  const apks = makeZip([{ name: 'splits/base-arm64_v8a.apk', data: apk }]);
  const artifact = write(path.join(dir, 'a', 'artifact.zip'), makeZip([{ name: 'out/app.apks', data: apks }]));
  const nested = check(artifact);
  assert.equal(nested.summary.failing, 1);
  assert.equal(nested.libraries[0].path, 'out/app.apks!/splits/base-arm64_v8a.apk!/lib/arm64-v8a/libbad.so');

  write(path.join(dir, 'b', 'ci', 'artifact.zip'), makeZip([{ name: 'app-release.apk', data: apk }]));
  const inDir = check(path.join(dir, 'b'));
  assert.equal(inDir.summary.failing, 1);
  assert.equal(run(dir, [path.join(dir, 'b')]).status, 1);
});

test('a 32-bit library in a 64-bit ABI folder fails instead of being skipped', () => {
  const dir = tmp();
  const apk = write(path.join(dir, 'app.apk'), makeZip([
    { name: 'lib/arm64-v8a/libwrong.so', data: makeElf({ bits: 32, machine: 40, aligns: [4096] }), compress: true },
    { name: 'lib/armeabi-v7a/libfine.so', data: makeElf({ bits: 32, machine: 40, aligns: [4096] }), compress: true },
  ]));
  const r = check(apk);
  assert.equal(lib(r, 'libwrong.so').status, 'fail');
  assert.equal(lib(r, 'libfine.so').status, 'skipped');
  const cli = run(dir, [apk]);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /32-bit library in the 64-bit arm64-v8a folder/);
});

test('--fail-on-empty: exit 1 when no 64-bit library was checked', () => {
  const dir = tmp();
  const none = write(path.join(dir, 'none.apk'), makeZip([{ name: 'classes.dex', data: Buffer.from('dex') }]));
  const only32 = write(path.join(dir, 'only32.apk'), makeZip([{ name: 'lib/armeabi-v7a/liba.so', data: makeElf({ bits: 32, machine: 40 }), compress: true }]));
  const ok = write(path.join(dir, 'ok.apk'), makeZip([{ name: 'lib/arm64-v8a/liba.so', data: good(), compress: true }]));
  assert.equal(run(dir, [none]).status, 0);
  for (const f of [none, only32]) {
    const r = run(dir, [f, '--fail-on-empty']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no 64-bit library was checked/);
  }
  assert.equal(run(dir, [ok, '--fail-on-empty', '--ignore', '*']).status, 1);
  assert.equal(run(dir, [ok, '--fail-on-empty']).status, 0);
  assert.equal(check(none).summary.empty, true);
  assert.equal(check(ok).summary.empty, false);
});

// ---- AAB bundle config ----------------------------------------------------

test('.aab: the zip alignment in BundleConfig.pb is read; 4 KB fails the bundle', () => {
  const dir = tmp();
  const aab = (name, config) => write(path.join(dir, name), makeZip([
    ...(config ? [{ name: 'BundleConfig.pb', data: config }] : []),
    { name: 'base/lib/arm64-v8a/liba.so', data: good(), compress: true },
  ]));
  const k16 = check(aab('k16.aab', makeBundleConfig({ alignment: 2 })));
  assert.deepEqual(k16.bundle, { pageAlignment: '16K', uncompressNativeLibraries: true });
  assert.equal(k16.summary.ok, true);

  const k4 = aab('k4.aab', makeBundleConfig({ alignment: 1 }));
  assert.equal(check(k4).bundle.pageAlignment, '4K');
  assert.equal(check(k4).summary.ok, false);
  const cli = run(dir, [k4]);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /bundle asks for 4 KB zip alignment \(PAGE_ALIGNMENT_4K/);
  assert.match(run(dir, [k4, '--markdown']).stdout, /PAGE_ALIGNMENT_4K/);

  const unstated = run(dir, [aab('unstated.aab', makeBundleConfig())]);
  assert.equal(unstated.status, 0);
  assert.match(unstated.stdout, /does not state a page alignment/);
  assert.match(run(dir, [path.join(dir, 'k16.aab')]).stdout, /bundle asks for 16 KB zip alignment/);
  // no config at all (hand-made bundle): old wording, still a pass
  assert.equal(run(dir, [aab('bare.aab')]).status, 0);
});

// ---- W6: piped output ------------------------------------------------------

test('large --json and --markdown output survives a pipe', () => {
  const dir = tmp();
  const entries = [];
  for (let i = 0; i < 1500; i++) entries.push({ name: `lib/arm64-v8a/libx${i}.so`, data: bad(), compress: true });
  const apk = write(path.join(dir, 'big.apk'), makeZip(entries));
  const json = run(dir, [apk, '--json']);
  assert.ok(json.stdout.length > 200000, `only ${json.stdout.length} bytes arrived`);
  assert.equal(JSON.parse(json.stdout).summary.failing, 1500);
  assert.equal(json.status, 1);
  assert.match(run(dir, [apk, '--markdown']).stdout, /libx1499\.so/);
});

// ---- W11: messages and option parsing --------------------------------------

test('messages: truncated and segment-less ELF files, singular wording, riscv64', () => {
  assert.throws(() => inspectElf(makeElf().subarray(0, 54)), /Truncated ELF header/);
  assert.throws(() => inspectElf(makeElf({ aligns: [] })), /no loadable \(PT_LOAD\) segments/);
  assert.equal(inspectElf(makeElf({ machine: 243 })).machine, 'riscv64');

  const dir = tmp();
  const noLoad = run(dir, [write(path.join(dir, 'libnoload.so'), makeElf({ aligns: [] }))]);
  assert.equal(noLoad.status, 1);
  assert.match(noLoad.stdout, /no loadable \(PT_LOAD\) segments/);
  assert.doesNotMatch(noLoad.stdout, /aligned to -/);

  assert.match(run(dir, [write(path.join(dir, 'a', 'libone.so'), good())]).stdout, /The 64-bit library supports 16 KB pages/);
  const one = run(dir, [write(path.join(dir, 'b', 'libone.so'), bad())]);
  assert.match(one.stdout, /1 of 1 64-bit library is not 16 KB compatible/);
});

test('options: flags reject values, value options reject empty values', () => {
  const dir = tmp();
  const so = write(path.join(dir, 'liba.so'), good());
  for (const args of [[so, '--json=false'], [so, '--all=no'], [so, '--boot', '--wait='], [so, '--project=']]) {
    const r = run(dir, args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
  }
  assert.match(run(dir, [so, '--json=false']).stderr, /--json does not take a value/);
  assert.equal(run(dir, [so, '--no-uninstall']).status, 2); // only with --boot
});

// ---- W3 / W7: --boot -------------------------------------------------------

test('boot: the package is matched as a whole name, not as a prefix', () => {
  const other = [
    '11-29 11:30:25.000  9001  9001 E AndroidRuntime: FATAL EXCEPTION: main',
    '11-29 11:30:25.000  9001  9001 E AndroidRuntime: Process: com.foo.debug, PID: 9001',
    '11-29 11:30:25.000  9001  9001 E AndroidRuntime: java.lang.RuntimeException: boom',
  ].join('\n');
  assert.deepEqual(findProblems({ crash: other }, 'com.foo'), []);
  assert.deepEqual(findProblems({ crash: 'E/AndroidRuntime: FATAL EXCEPTION: main\nE/AndroidRuntime: Process: com.foo.debug, PID: 1\nE/AndroidRuntime: java.lang.RuntimeException: boom' }, 'com.foo'), []);
  const signal = '11-29 11:30:25.000    99    99 F libc    : Fatal signal 11 (SIGSEGV), code 1 in tid 99 (RenderThread), pid 99 (com.foo.debug)';
  assert.deepEqual(findProblems({ main: signal }, 'com.foo'), []);
  // an unrelated crash is not pulled in because the package is mentioned somewhere in the buffer
  const system = 'F libc: Fatal signal 6 (SIGABRT) pid 300 (surfaceflinger)\nF DEBUG: Cmdline: /system/bin/surfaceflinger\nF DEBUG: note: last focused window com.foo/.Main';
  assert.deepEqual(findProblems({ crash: system }, 'com.foo'), []);

  // the app's own reports still count: by name, by pid, as a tombstone, and from "<pkg>:process"
  const mine = other.replaceAll('com.foo.debug', 'com.foo');
  assert.equal(findProblems({ crash: mine }, 'com.foo').length, 3);
  assert.equal(findProblems({ crash: other.replaceAll('com.foo.debug', 'com.foo:remote') }, 'com.foo').length, 3);
  assert.equal(findProblems({ crash: other }, 'com.foo', ['9001']).length, 3);
  const tombstone = '11-29 11:30:26.000  9100  9100 F DEBUG   : Fatal signal 11 (SIGSEGV)\n11-29 11:30:26.000  9100  9100 F DEBUG   : pid: 9050, tid: 9050, name: com.foo  >>> com.foo <<<';
  assert.equal(findProblems({ crash: tombstone }, 'com.foo').length, 1);
  assert.deepEqual(findProblems({ main: signal.replace('com.foo.debug', 'com.foo') }, 'com.foo'), [signal.replace('com.foo.debug', 'com.foo')]);
});

function fakeAdb({ abilist = 'x86_64', installed = false, install = 'Success' } = {}) {
  const calls = [];
  const exec = (args) => {
    calls.push(args.join(' '));
    const a = args[0] === '-s' ? args.slice(2) : args;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (a[0] === 'devices') return ok('List of devices attached\nemulator-5554\tdevice\n');
    if (a[0] === 'install') return ok(install);
    if (a[0] === 'uninstall') return ok('Success');
    if (a[0] === 'logcat') return ok('');
    if (a[1] === 'pm') return installed ? ok('package:/data/app/base.apk\n') : { status: 1, stdout: '', stderr: '' };
    if (a[1] === 'dumpsys') return ok('    pageSizeCompat=0\n');
    if (a[1] === 'getconf') return ok('16384\n');
    if (a[1] === 'getprop') return ok(a[2] === 'ro.product.cpu.abilist' ? `${abilist}\n` : `${abilist.split(',')[0]}\n`);
    if (a[1] === 'cmd') return ok(`${a[a.length - 1]}/.MainActivity\n`);
    if (a[1] === 'am') return ok('Status: ok\n');
    if (a[1] === 'pidof') return ok('4242\n');
    throw new Error(`unexpected adb call: ${args.join(' ')}`);
  };
  return { exec, calls };
}

const bootApk = (dir, abi = 'x86_64', elf = makeElf({ machine: 62 })) => write(path.join(dir, 'app.apk'), makeZip([
  { name: 'AndroidManifest.xml', data: makeAxml({ pkg: 'com.example.app' }), compress: true },
  { name: `lib/${abi}/liba.so`, data: elf, compress: true },
]));
const noSleep = async () => {};

test('boot: an APK the device cannot run is refused before anything is uninstalled', async () => {
  const apk = bootApk(tmp(), 'arm64-v8a', good());
  const adb = fakeAdb({ abilist: 'x86_64', installed: true });
  await assert.rejects(bootCheck({ apk, exec: adb.exec, sleep: noSleep }), (e) =>
    e instanceof BootSetupError && /arm64-v8a only, but emulator-5554 runs x86_64/.test(e.message) && /Nothing was changed/.test(e.message));
  assert.ok(!adb.calls.some((c) => /uninstall|install/.test(c)), adb.calls.join('\n'));
  // a device that lists the ABI (e.g. x86_64 image with arm64 translation) goes ahead
  const both = fakeAdb({ abilist: 'x86_64,arm64-v8a', installed: true });
  assert.equal((await bootCheck({ apk, exec: both.exec, sleep: noSleep })).ok, true);
  assert.ok(both.calls.some((c) => c.endsWith('uninstall com.example.app')));
});

test('boot: uninstall: false keeps the installed app and its data', async () => {
  const apk = bootApk(tmp());
  const adb = fakeAdb({ installed: true });
  const r = await bootCheck({ apk, uninstall: false, exec: adb.exec, sleep: noSleep });
  assert.equal(r.ok, true);
  assert.equal(r.cleanInstall, false);
  assert.ok(!adb.calls.some((c) => c.includes('uninstall')));
  assert.ok(adb.calls.some((c) => c === `-s emulator-5554 install -r -t ${apk}`));
});

test('CLI --boot: skipped when the static check failed, unless --boot-anyway; setup errors reach the Markdown report', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  const sdk = path.join(dir, 'sdk');
  const log = path.join(dir, 'adb-calls.log');
  const adbPath = write(path.join(sdk, 'platform-tools', 'adb'), `#!${process.execPath}
const a = process.argv.slice(2); const b = a[0] === '-s' ? a.slice(2) : a;
require('fs').appendFileSync(${JSON.stringify(log)}, b.join(' ') + '\\n');
if (b[0] === 'devices') console.log('List of devices attached\\n' + (process.env.FAKE_NO_DEVICE ? '' : 'emulator-5554\\tdevice'));
else if (b[0] === 'install') console.log('Success');
else if (b[1] === 'getconf') console.log('16384');
else if (b[1] === 'getprop') console.log('x86_64');
else if (b[1] === 'pidof') console.log('77');
else if (b[1] === 'cmd') console.log('com.example.app/.Main');
else if (b[1] === 'am') console.log('Status: ok');
else if (b[1] === 'pm') console.log('package:/data/app/base.apk');
else if (b[1] === 'dumpsys') console.log('    pageSizeCompat=0');
`);
  fs.chmodSync(adbPath, 0o755);
  const env = { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: '' };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');

  const failing = bootApk(path.join(dir, 'failing'), 'x86_64', makeElf({ machine: 62, aligns: [4096] }));
  const skipped = run(dir, [failing, '--boot', '--wait', '0'], env);
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /runtime check skipped: the static check failed/);
  assert.equal(calls(), '', 'adb must not be called at all');
  assert.match(run(dir, [failing, '--boot', '--markdown'], env).stdout, /Skipped: the static check failed/);
  assert.equal(JSON.parse(run(dir, [failing, '--boot', '--json'], env).stdout).boot.skipped.startsWith('the static check failed'), true);
  assert.equal(calls(), '');

  const anyway = run(dir, [failing, '--boot-anyway', '--wait', '0'], env);
  assert.equal(anyway.status, 1);
  assert.match(anyway.stdout, /Runtime check/);
  assert.match(calls(), /^uninstall com\.example\.app$/m);

  fs.rmSync(log);
  const passing = bootApk(path.join(dir, 'passing'));
  const kept = run(dir, [passing, '--boot', '--no-uninstall', '--wait', '0'], env);
  assert.equal(kept.status, 0, kept.stderr);
  assert.doesNotMatch(calls(), /^uninstall/m);
  assert.match(calls(), /^install -r -t /m);

  const md = run(dir, [passing, '--boot', '--markdown'], { ...env, FAKE_NO_DEVICE: '1' });
  assert.equal(md.status, 2);
  assert.match(md.stdout, /runtime check could not run.*No device or emulator connected/s);
  assert.match(markdownReport({ input: 'a.apk', kind: 'apk', libraries: [], boot: { error: 'no adb' } }), /could not run.*no adb/);
});

// ---- W10 / packaging -------------------------------------------------------

test('README badges are not turned into a heading; CHANGELOG ships in the package', () => {
  // Windows checkouts may use CRLF; compare with LF line endings.
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  // a line of text directly above "---" is a setext heading in Markdown
  assert.doesNotMatch(readme, /^[^\n-][^\n]*\n---\s*$/m);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('CHANGELOG.md'));
});
