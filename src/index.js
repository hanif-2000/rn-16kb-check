// Programmatic API.
import path from 'node:path';
import { scan } from './scan.js';
import { buildPackageIndex } from './packages.js';
import { enrich, summarize } from './report.js';

export { inspectElf, isAligned16k, PAGE_16K } from './elf.js';
export { openZip } from './zip.js';
export { summarize } from './report.js';

/**
 * Check every native library in an APK, AAB, AAR, .so or directory.
 * @param {string} input
 * @param {{project?: string}} [options]  React Native project root, used to name the npm package behind each library.
 */
export function check16k(input, options = {}) {
  const { kind, libraries } = scan(input);
  const index = buildPackageIndex(path.resolve(options.project ?? process.cwd()));
  const enriched = enrich(libraries, index);
  return { input, kind, summary: summarize(enriched), libraries: enriched };
}
