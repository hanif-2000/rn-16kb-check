#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check16k } from '../src/index.js';
import { printReport, jsonReport } from '../src/report.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));

const HELP = `rn-16kb-check ${version}
Check Android native libraries for Google Play's 16 KB page size requirement,
and see which npm package each failing library comes from.

Usage
  npx rn-16kb-check <file-or-dir> [options]

Input
  app-release.aab | app-release.apk | some-library.aar | libfoo.so | a directory

Options
  --project <dir>  React Native project root used to map libraries to npm
                   packages (default: current directory)
  --all            List passing libraries too
  --json           Print machine-readable JSON
  -v, --version    Print the version
  -h, --help       Show this help

Exit codes
  0  every 64-bit library is 16 KB compatible
  1  at least one library is not
  2  usage error or unreadable input

Examples
  npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
  npx rn-16kb-check app-release.apk --all
  npx rn-16kb-check app-release.aab --json > 16kb-report.json`;

function parse(argv) {
  const opts = { all: false, json: false, project: undefined, input: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--project') opts.project = argv[++i];
    else if (a.startsWith('--project=')) opts.project = a.slice('--project='.length);
    else if (a.startsWith('-')) throw new Error(`Unknown option: ${a}`);
    else if (!opts.input) opts.input = a;
    else throw new Error(`Unexpected argument: ${a}`);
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
  const result = check16k(opts.input, { project: opts.project });
  if (opts.json) console.log(jsonReport(result));
  else printReport(result, { all: opts.all });
  process.exit(result.summary.failing > 0 ? 1 : 0);
} catch (err) {
  console.error(`rn-16kb-check: ${err.message}`);
  process.exit(2);
}
