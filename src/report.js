// Human-readable and JSON output.

import { formatAlign, PAGE_16K } from './elf.js';
import { sourceFor, isCoreLibrary } from './packages.js';

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const dim = paint(2);
const bold = paint(1);

export function summarize(libraries) {
  const checked = libraries.filter((l) => l.status === 'ok' || l.status === 'fail');
  return {
    total: libraries.length,
    checked: checked.length,
    passing: libraries.filter((l) => l.status === 'ok').length,
    failing: libraries.filter((l) => l.status === 'fail').length,
    skipped: libraries.filter((l) => l.status === 'skipped').length,
    errors: libraries.filter((l) => l.status === 'error').length,
  };
}

export function enrich(libraries, packageIndex) {
  return libraries.map((l) => ({ ...l, source: sourceFor(l.file, packageIndex) }));
}

function why(l) {
  const reasons = [];
  if (l.elfAligned === false) reasons.push(`ELF segments aligned to ${formatAlign(l.loadAlign)} (needs ${formatAlign(PAGE_16K)})`);
  if (l.zipAligned === false) reasons.push(`stored uncompressed at offset ${l.zipOffset}, not on a 16 KB boundary (zip alignment)`);
  return reasons.join('; ');
}

function hint(l) {
  if (l.zipAligned === false && l.elfAligned) {
    return 'Rebuild the APK with Android Gradle Plugin 8.5.1+ (it zip-aligns uncompressed libraries to 16 KB).';
  }
  if (l.file === 'libc++_shared.so') {
    return 'This C++ runtime comes from an older NDK (NDK r27+ ships a 16 KB-aligned one): upgrade React Native and the native modules that bundle it.';
  }
  if (isCoreLibrary(l.file)) {
    return 'Comes from React Native / the NDK runtime: upgrade React Native to a 16 KB-compatible release.';
  }
  if (l.source) return `Upgrade ${l.source.split(',')[0].replace(/@[^@]*$/, '')} to its latest version; if it still fails, report it to the maintainers.`;
  return 'Rebuild it with NDK r28+, or link with -Wl,-z,max-page-size=16384.';
}

export function printReport({ input, kind, libraries }, { all = false } = {}) {
  const s = summarize(libraries);
  const out = [];
  out.push(`${bold('rn-16kb-check')} ${dim(`· ${input} (${kind})`)}`);
  out.push('');

  if (libraries.length === 0) {
    out.push('No native libraries (.so) found — nothing to check.');
    console.log(out.join('\n'));
    return;
  }

  const fails = libraries.filter((l) => l.status === 'fail');
  const shown = all ? libraries : fails.concat(libraries.filter((l) => l.status === 'error'));

  for (const l of shown) {
    const tag =
      l.status === 'ok' ? green('✔ PASS') :
      l.status === 'fail' ? red('✖ FAIL') :
      l.status === 'skipped' ? dim('– SKIP') : yellow('! ERROR');
    out.push(`${tag}  ${bold(l.file)} ${dim(`[${l.abi ?? '?'}]`)}  ${dim(formatAlign(l.loadAlign))}`);
    if (l.source) out.push(`        from: ${l.source}`);
    if (l.status === 'fail') {
      out.push(`        why:  ${why(l)}`);
      out.push(`        fix:  ${hint(l)}`);
    }
    if (l.status === 'skipped') out.push(dim(`        ${l.reason}`));
    if (l.status === 'error') out.push(yellow(`        ${l.error}`));
    if (l.path && l.path !== l.file) out.push(dim(`        ${l.path}`));
    out.push('');
  }

  const line =
    s.failing === 0
      ? green(`✔ All ${s.checked} 64-bit libraries support 16 KB pages.`)
      : red(`✖ ${s.failing} of ${s.checked} 64-bit libraries are not 16 KB compatible.`);
  out.push(line);
  const extra = [];
  if (s.skipped) extra.push(`${s.skipped} 32-bit skipped`);
  if (s.errors) extra.push(`${s.errors} unreadable`);
  if (!all && s.passing) extra.push(`${s.passing} passing hidden — use --all to list them`);
  if (extra.length) out.push(dim(extra.join(' · ')));

  console.log(out.join('\n'));
}

export function jsonReport({ input, kind, libraries }) {
  return JSON.stringify({ input, kind, summary: summarize(libraries), libraries }, null, 2);
}
