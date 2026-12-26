#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check16k } from '../src/index.js';
import { bootCheck, BootSetupError } from '../src/boot.js';
import { printReport, printBoot, jsonReport, markdownReport } from '../src/report.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));

const HELP = `rn-16kb-check ${version}
Check Android native libraries for Google Play's 16 KB page size requirement,
and see which npm package each failing library comes from.

Usage
  npx rn-16kb-check <file-or-dir> [options]

Input
  app-release.aab | app-release.apk | app.apks (bundletool) | some-library.aar
  | libfoo.so | a .zip of any of these (e.g. a CI artifact) | a directory

Options
  --project <dir>     React Native project root used to map libraries to npm
                      packages (default: current directory; node_modules of
                      parent directories are read too)
  --ignore <pattern>  Skip libraries by file name or path, * wildcard
                      (repeatable), e.g. --ignore libaccepted.so
  --fail-on-empty     Exit 1 when no 64-bit library was checked at all
                      (wrong file, nothing but 32-bit libraries, all ignored)
  --no-gradle-cache   Don't read the local Gradle cache to name the Maven
                      artifact behind libraries that no npm package ships
  --all               List passing libraries too
  --json              Print machine-readable JSON
  --markdown          Print a Markdown report (for $GITHUB_STEP_SUMMARY or PRs)
  -v, --version       Print the version
  -h, --help          Show this help

Runtime check (APK only, needs adb)
  --boot              After a passing static check, do a clean install of the
                      APK on a connected 16 KB device or emulator (an existing
                      copy and its data are removed), launch it, and fail on
                      crashes, native load errors or page-size compat mode
  --boot-anyway       Run the runtime check even if the static check failed
  --no-uninstall      Keep an existing install and its data (adb install -r);
                      compat state from the previous build may carry over
  --package <id>      App id to launch (default: read from the APK)
  --device <serial>   Which device to use when several are connected
  --wait <seconds>    How long the app must stay up (default: 10)

Exit codes
  0  every 64-bit library is 16 KB compatible (and the app booted, with --boot)
  1  a library is not compatible or could not be read, an .aab asks for 4 KB
     zip alignment, the app failed to boot, or nothing was checked and
     --fail-on-empty was given
  2  usage error, unreadable input, or the runtime check could not run

Examples
  npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
  npx rn-16kb-check app-release.apk --all
  npx rn-16kb-check app-release.aab --markdown >> "$GITHUB_STEP_SUMMARY"
  npx rn-16kb-check app-release.apk --boot`;

function parse(argv) {
  const opts = { all: false, json: false, markdown: false, boot: false, ignore: [], input: undefined };
  const value = (i, name) => {
    const v = argv[i];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  const withValue = { '--project': 'project', '--ignore': 'ignore', '--package': 'packageName', '--device': 'device', '--wait': 'wait' };
  const flags = {
    '--all': 'all', '--json': 'json', '--markdown': 'markdown', '--boot': 'boot', '--help': 'help', '--version': 'version',
    '--fail-on-empty': 'failOnEmpty', '--no-gradle-cache': 'noGradleCache', '--boot-anyway': 'bootAnyway', '--no-uninstall': 'noUninstall',
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    if (a.startsWith('--') && a.includes('=')) [a, inline] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];

    if (a === '-h') opts.help = true;
    else if (a === '-v') opts.version = true;
    else if (Object.hasOwn(flags, a)) {
      if (inline !== undefined) throw new Error(`${a} does not take a value`);
      opts[flags[a]] = true;
    } else if (Object.hasOwn(withValue, a)) {
      const v = inline ?? value(++i, a);
      if (v === '') throw new Error(`${a} needs a value`);
      if (a === '--ignore') opts.ignore.push(v);
      else opts[withValue[a]] = v;
    } else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else if (!opts.input) opts.input = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  if (opts.json && opts.markdown) throw new Error('Use either --json or --markdown, not both');
  if (opts.wait !== undefined) {
    const n = Number(opts.wait);
    if (!Number.isFinite(n) || n < 0) throw new Error('--wait must be a number of seconds');
    opts.wait = n;
  }
  if (opts.bootAnyway) opts.boot = true;
  if ((opts.packageName || opts.device || opts.wait !== undefined || opts.noUninstall) && !opts.boot) {
    throw new Error('--package, --device, --wait and --no-uninstall only apply with --boot');
  }
  return opts;
}

// Set the exit code and let Node finish on its own: process.exit() right after
// console.log() cuts piped output off at 64 KB (e.g. `--json | jq` on a big app).
function main() {
  let opts;
  try {
    opts = parse(process.argv.slice(2));
  } catch (err) {
    console.error(`${err.message}\n\nRun rn-16kb-check --help for usage.`);
    return 2;
  }

  if (opts.version) { console.log(version); return 0; }
  if (opts.help || !opts.input) { console.log(HELP); return opts.help ? 0 : 2; }
  return run(opts);
}

async function run(opts) {
  try {
    if (!fs.existsSync(opts.input)) throw new Error(`File not found: ${opts.input}`);
    if (opts.project && !fs.existsSync(opts.project)) throw new Error(`Project directory not found: ${opts.project}`);
    const result = check16k(opts.input, { project: opts.project, ignore: opts.ignore, gradleHome: opts.noGradleCache ? false : undefined });
    const human = !opts.json && !opts.markdown;
    if (human) printReport(result, { all: opts.all });

    // boot: a bootCheck result, { error } when it could not run, { skipped } when it was not attempted.
    let boot;
    if (opts.boot && !result.summary.ok && !opts.bootAnyway) {
      boot = { skipped: 'the static check failed, so nothing was installed. Fix the libraries above first, or pass --boot-anyway.' };
    } else if (opts.boot) {
      try {
        boot = await bootCheck({
          apk: opts.input,
          packageName: opts.packageName,
          device: opts.device,
          seconds: opts.wait ?? 10,
          uninstall: !opts.noUninstall,
          log: (msg) => console.error(msg),
        });
      } catch (err) {
        if (!(err instanceof BootSetupError)) throw err;
        boot = { error: err.message };
      }
    }

    const full = boot ? { ...result, boot } : result;
    if (opts.json) console.log(jsonReport(full));
    else if (opts.markdown) console.log(markdownReport(full));
    else if (boot && boot.error === undefined && boot.skipped === undefined) printBoot(boot);

    const emptyFailure = opts.failOnEmpty && result.summary.empty;
    if (emptyFailure) console.error('\nrn-16kb-check: no 64-bit library was checked (--fail-on-empty).');
    if (boot?.skipped !== undefined) console.error(`\nrn-16kb-check: runtime check skipped: ${boot.skipped}`);
    if (boot?.error !== undefined) {
      console.error(`\nrn-16kb-check: runtime check could not run: ${boot.error}`);
      // A failing static check still wins: the build is known to be broken.
      return result.summary.ok && !emptyFailure ? 2 : 1;
    }
    const failed = !result.summary.ok || emptyFailure || (boot && boot.skipped === undefined && !boot.ok);
    return failed ? 1 : 0;
  } catch (err) {
    console.error(`rn-16kb-check: ${err.message}`);
    return 2;
  }
}

process.exitCode = await main();
