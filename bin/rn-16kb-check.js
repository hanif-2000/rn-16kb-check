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
  | libfoo.so | a directory

Options
  --project <dir>     React Native project root used to map libraries to npm
                      packages (default: current directory)
  --ignore <pattern>  Skip libraries by file name or path, * wildcard
                      (repeatable), e.g. --ignore libaccepted.so
  --all               List passing libraries too
  --json              Print machine-readable JSON
  --markdown          Print a Markdown report (for $GITHUB_STEP_SUMMARY or PRs)
  -v, --version       Print the version
  -h, --help          Show this help

Runtime check (APK only, needs adb)
  --boot              After the static check, do a clean install of the APK
                      on a connected 16 KB device or emulator (an existing
                      copy and its data are removed), launch it, and fail on
                      crashes, native load errors or page-size compat mode
  --package <id>      App id to launch (default: read from the APK)
  --device <serial>   Which device to use when several are connected
  --wait <seconds>    How long the app must stay up (default: 10)

Exit codes
  0  every 64-bit library is 16 KB compatible (and the app booted, with --boot)
  1  a library is not compatible or could not be read, or the app failed to boot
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
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline;
    if (a.startsWith('--') && a.includes('=')) [a, inline] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)];

    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--markdown') opts.markdown = true;
    else if (a === '--boot') opts.boot = true;
    else if (withValue[a]) {
      const v = inline ?? value(++i, a);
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
  if ((opts.packageName || opts.device || opts.wait !== undefined) && !opts.boot) {
    throw new Error('--package, --device and --wait only apply with --boot');
  }
  return opts;
}

let opts;
try {
  opts = parse(process.argv.slice(2));
} catch (err) {
  console.error(`${err.message}\n\nRun rn-16kb-check --help for usage.`);
  process.exit(2);
}

if (opts.version) { console.log(version); process.exit(0); }
if (opts.help || !opts.input) { console.log(HELP); process.exit(opts.help ? 0 : 2); }

try {
  if (!fs.existsSync(opts.input)) throw new Error(`File not found: ${opts.input}`);
  if (opts.project && !fs.existsSync(opts.project)) throw new Error(`Project directory not found: ${opts.project}`);
  const result = check16k(opts.input, { project: opts.project, ignore: opts.ignore });
  const human = !opts.json && !opts.markdown;
  if (human) printReport(result, { all: opts.all });

  let setupError = null;
  if (opts.boot) {
    try {
      result.boot = await bootCheck({
        apk: opts.input,
        packageName: opts.packageName,
        device: opts.device,
        seconds: opts.wait ?? 10,
        log: (msg) => console.error(msg),
      });
    } catch (err) {
      if (!(err instanceof BootSetupError)) throw err;
      setupError = err;
    }
  }

  if (opts.json) console.log(jsonReport(setupError ? { ...result, boot: { error: setupError.message } } : result));
  else if (opts.markdown) console.log(markdownReport(result));
  else if (result.boot) printBoot(result.boot);

  if (setupError) {
    console.error(`\nrn-16kb-check: runtime check could not run: ${setupError.message}`);
    // A failing static check still wins: the build is known to be broken.
    process.exit(result.summary.ok ? 2 : 1);
  }
  const failed = !result.summary.ok || (result.boot && !result.boot.ok);
  process.exit(failed ? 1 : 0);
} catch (err) {
  console.error(`rn-16kb-check: ${err.message}`);
  process.exit(2);
}
