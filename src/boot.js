// Runtime check: install an APK on a device or emulator that uses 16 KB
// memory pages, launch it, and watch for native-library load failures and crashes.
// A static check proves the binaries are aligned; only booting proves the app starts.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openZip } from './zip.js';
import { readPackageName } from './manifest.js';
import { PAGE_16K } from './elf.js';

/** Thrown when the runtime check cannot run at all (no adb, no device, wrong page size...). */
export class BootSetupError extends Error {}

// Log lines that mean a native library failed to load, or the app crashed.
const NATIVE_FAILURE = /dlopen failed|UnsatisfiedLinkError|couldn't map/;
// Native crashes; only counted when the line names the app's process.
const FATAL_SIGNAL = /Fatal signal \d+/;

/** adb from ANDROID_HOME / ANDROID_SDK_ROOT if present, otherwise whatever is on PATH. */
export function findAdb(env = process.env) {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  for (const root of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) {
    if (!root) continue;
    const candidate = path.join(root, 'platform-tools', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exe;
}

function defaultExec(adb) {
  return (args) => {
    const r = spawnSync(adb, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error && r.error.code === 'ENOENT') {
      throw new BootSetupError('adb not found. Install Android platform-tools or set ANDROID_HOME.');
    }
    if (r.error) throw r.error;
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Read the package name from an APK's manifest. */
export function packageNameFromApk(apk) {
  const zip = openZip(apk);
  try {
    const entry = zip.entries.find((e) => e.name === 'AndroidManifest.xml');
    if (!entry) return null;
    return readPackageName(zip.extract(entry));
  } finally {
    zip.close();
  }
}

/** Serials of devices that are online, from `adb devices` output. */
export function parseDevices(stdout) {
  return stdout
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state === 'device')
    .map(([serial]) => serial);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `logcat -v threadtime`: "11-29 11:30:24.379  5084  5084 E tag: message"
const THREADTIME_PID = /^\S+\s+\S+\s+(\d+)\s+\d+\s/;

/**
 * Pick the log lines that point at the app failing to start.
 * `crash` is the crash buffer, `main` the main buffer (threadtime format),
 * both captured after launch. Only lines from the app's own process count:
 * system processes log unrelated `dlopen failed` lines all the time.
 * @param {{crash?: string, main?: string}} logs
 * @param {string} packageName
 * @param {string[]} [knownPids]  e.g. from `pidof`
 */
export function findProblems({ crash = '', main = '' }, packageName, knownPids = []) {
  const problems = [];
  const mainLines = main.split(/\r?\n/);

  // The app's processes: from ActivityManager's "Start proc <pid>:<package>" lines, plus any known pid.
  const startProc = new RegExp(`Start proc (\\d+):${escapeRe(packageName)}(?:[/:\\s]|$)`);
  const pids = new Set(knownPids.filter(Boolean));
  for (const line of mainLines) {
    const m = startProc.exec(line);
    if (m) pids.add(m[1]);
  }

  // The crash buffer holds whole Java / native crash reports.
  const crashLines = crash.split(/\r?\n/).filter(Boolean);
  if (crashLines.length && crash.includes(packageName)) {
    problems.push(...crashLines.filter((l) => /FATAL EXCEPTION|Process:|Exception|Error|signal|Abort|dlopen/.test(l)));
  }
  // Android 16+ runs misaligned apps in page-size compat mode and warns the user (logged by system_server).
  const mismatch = new RegExp(`PageSizeMismatchDialog for package ${escapeRe(packageName)}(?:\\s|$)`);
  for (const line of mainLines) if (mismatch.test(line)) problems.push(line);

  // Native library load failures, logged by the linker / runtime inside the app's process.
  for (const line of mainLines) {
    const pid = THREADTIME_PID.exec(line)?.[1];
    const fromApp = pid !== undefined && pids.has(pid);
    const relevant = (fromApp && NATIVE_FAILURE.test(line)) || (FATAL_SIGNAL.test(line) && line.includes(packageName));
    if (relevant && !problems.includes(line)) problems.push(line);
  }
  return problems.slice(0, 25).map((l) => l.trim());
}

/**
 * Install `apk` on a 16 KB device, launch it, wait, and report whether it is still running.
 * @param {{apk: string, packageName?: string, device?: string, seconds?: number,
 *          adb?: string, exec?: Function, sleep?: Function, log?: Function}} options
 */
export async function bootCheck(options) {
  const { apk, device, seconds = 10, log = () => {} } = options;
  const exec = options.exec ?? defaultExec(options.adb ?? findAdb());
  const sleep = options.sleep ?? defaultSleep;

  if (!/\.apk$/i.test(apk)) {
    throw new BootSetupError(
      '--boot needs an .apk. For an .aab, build a universal APK first:\n' +
      '  bundletool build-apks --bundle=app-release.aab --output=app.apks --mode=universal\n' +
      '  unzip -p app.apks universal.apk > app-universal.apk',
    );
  }

  const packageName = options.packageName ?? packageNameFromApk(apk);
  if (!packageName) throw new BootSetupError('Could not read the package name from the APK. Pass it with --package <id>.');

  const online = parseDevices(exec(['devices']).stdout);
  let serial = device;
  if (serial && !online.includes(serial)) {
    throw new BootSetupError(`Device ${serial} is not connected. Online: ${online.join(', ') || 'none'}`);
  }
  if (!serial) {
    if (online.length === 0) {
      throw new BootSetupError('No device or emulator connected. Start an emulator with a 16 KB page size system image (see README).');
    }
    if (online.length > 1) {
      throw new BootSetupError(`More than one device connected (${online.join(', ')}). Choose one with --device <serial>.`);
    }
    serial = online[0];
  }
  const adb = (...args) => exec(['-s', serial, ...args]);
  const shell = (...args) => adb('shell', ...args);

  const pageSize = Number.parseInt(shell('getconf', 'PAGE_SIZE').stdout.trim(), 10);
  if (pageSize !== PAGE_16K) {
    throw new BootSetupError(
      `${serial} uses ${Number.isNaN(pageSize) ? 'an unknown' : pageSize}-byte memory pages, so it cannot prove 16 KB support.\n` +
      'Use an emulator with a "16 KB Page Size" system image (Android 15+), or a device with the 16 KB developer option on.',
    );
  }
  const abi = shell('getprop', 'ro.product.cpu.abi').stdout.trim() || null;

  // Start from a clean install: Android keeps an app's page-size compat state
  // across `install -r`, which would make a fixed build look broken (and the reverse).
  const existing = shell('pm', 'path', packageName);
  if (existing.status === 0 && /package:/.test(existing.stdout)) {
    log(`Uninstalling the existing ${packageName} from ${serial} for a clean install (its data on that device is removed)…`);
    adb('uninstall', packageName);
  }

  log(`Installing ${path.basename(apk)} on ${serial} (${abi ?? 'unknown ABI'}, 16 KB pages)…`);
  const install = adb('install', '-t', apk);
  if (install.status !== 0 || !/Success/.test(install.stdout)) {
    throw new BootSetupError(`adb install failed:\n${(install.stdout + install.stderr).trim()}`);
  }

  adb('logcat', '-c');
  adb('logcat', '-b', 'crash', '-c');

  // Resolve the launcher activity and start it with `am start`. (`monkey` silently
  // aborts on emulators without hardware keys, so it can't be relied on.)
  const resolved = shell('cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', packageName);
  const component = resolved.stdout.split(/\r?\n/).map((l) => l.trim()).reverse().find((l) => l.startsWith(`${packageName}/`));
  if (!component) throw new BootSetupError(`Could not launch ${packageName}: no launcher activity found.`);

  log(`Launching ${component} and watching it for ${seconds}s…`);
  const launch = shell('am', 'start', '-W', '-n', component);
  if (launch.status !== 0 || /^Error/m.test(launch.stdout + launch.stderr)) {
    throw new BootSetupError(`Could not launch ${component}:\n${(launch.stdout + launch.stderr).trim()}`);
  }
  await sleep(seconds * 1000);

  const pid = shell('pidof', packageName);
  const pids = pid.status === 0 ? pid.stdout.trim().split(/\s+/).filter(Boolean) : [];
  const alive = pids.length > 0;
  const problems = findProblems(
    { crash: adb('logcat', '-d', '-b', 'crash').stdout, main: adb('logcat', '-d', '-v', 'threadtime').stdout },
    packageName,
    pids,
  );

  // Android 16+: non-zero pageSizeCompat means the app only runs in 4 KB compatibility mode.
  const compatMatch = /pageSizeCompat=(\d+)/.exec(shell('dumpsys', 'package', packageName).stdout);
  const pageSizeCompat = compatMatch ? Number(compatMatch[1]) : null;
  const compatMode = pageSizeCompat !== null && pageSizeCompat !== 0;

  return {
    device: serial, abi, pageSize, packageName, seconds, alive, compatMode, pageSizeCompat, problems,
    ok: alive && !compatMode && problems.length === 0,
  };
}
