// Programmatic API.
import path from 'node:path';
import { scan } from './scan.js';
import { buildPackageIndex } from './packages.js';
import { enrich, summarize, applyIgnore } from './report.js';

export { inspectElf, isAligned16k, PAGE_16K } from './elf.js';
export { openZip } from './zip.js';
export { readPackageName } from './manifest.js';
export { bootCheck, BootSetupError, packageNameFromApk } from './boot.js';
export { summarize, markdownReport } from './report.js';

/**
 * Check every native library in an APK, AAB, .apks, AAR, .so or directory.
 * @param {string} input
 * @param {{project?: string, ignore?: string[]}} [options]
 *   project: React Native project root, used to name the npm package behind each library.
 *   ignore:  library names or paths to skip (`*` wildcard).
 */
export function check16k(input, options = {}) {
  const { kind, libraries } = scan(input);
  const index = buildPackageIndex(path.resolve(options.project ?? process.cwd()));
  const enriched = applyIgnore(enrich(libraries, index), options.ignore);
  return { input, kind, summary: summarize(enriched), libraries: enriched };
}
