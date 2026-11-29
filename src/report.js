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
  const count = (status) => libraries.filter((l) => l.status === status).length;
  const failing = count('fail');
  const errors = count('error');
  return {
    total: libraries.length,
    checked: count('ok') + failing,
    passing: count('ok'),
    failing,
    skipped: count('skipped'),
    ignored: count('ignored'),
    errors,
    // A library that could not be read was not checked, so it can't count as a pass.
    ok: failing === 0 && errors === 0,
  };
}

function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/**
 * Mark libraries matching any pattern (file name or path, `*` wildcard) as ignored.
 * Use it for libraries you have accepted, or files named .so that aren't native code.
 */
export function applyIgnore(libraries, patterns = []) {
  if (!patterns.length) return libraries;
  const res = patterns.map(globToRegExp);
  return libraries.map((l) =>
    res.some((re) => re.test(l.file) || re.test(l.path ?? '')) ? { ...l, status: 'ignored' } : l,
  );
}

/** npm package name from "name@version" or "@scope/name@version" (version optional). */
export function packageName(source) {
  const first = source.split(',')[0].trim();
  const at = first.lastIndexOf('@');
  return at > 0 ? first.slice(0, at) : first;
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
  if (l.source) return `Upgrade ${packageName(l.source)} to its latest version; if it still fails, report it to the maintainers.`;
  return 'Rebuild it with NDK r28+, or link with -Wl,-z,max-page-size=16384.';
}

function summaryLines(s, kind) {
  const lines = [];
  if (s.failing > 0) lines.push(red(`✖ ${s.failing} of ${s.checked} 64-bit libraries are not 16 KB compatible.`));
  if (s.errors > 0) {
    lines.push(yellow(`! ${s.errors} ${s.errors === 1 ? 'library' : 'libraries'} could not be read, so the check is not complete (treated as a failure).`));
    lines.push(dim('  If a file named .so is not native code, skip it with --ignore <name>.'));
  }
  if (s.ok && s.checked > 0) lines.push(green(`✔ All ${s.checked} 64-bit libraries support 16 KB pages.`));
  if (s.ok && s.checked === 0) {
    lines.push(yellow(s.total === 0
      ? `No native libraries (.so) found in this ${kind}, nothing to check. If the app has native code, check you passed the right file.`
      : 'No 64-bit libraries left to check, so 16 KB support is not proven either way.'));
  }
  return lines;
}

const TAGS = {
  ok: () => green('✔ PASS'),
  fail: () => red('✖ FAIL'),
  skipped: () => dim('– SKIP'),
  ignored: () => dim('– IGNORED'),
  error: () => yellow('! ERROR'),
};

export function printReport({ input, kind, libraries }, { all = false } = {}) {
  const s = summarize(libraries);
  const out = [];
  out.push(`${bold('rn-16kb-check')} ${dim(`· ${input} (${kind})`)}`);
  out.push('');

  const shown = all ? libraries : libraries.filter((l) => l.status === 'fail' || l.status === 'error');
  for (const l of shown) {
    out.push(`${TAGS[l.status]()}  ${bold(l.file)} ${dim(`[${l.abi ?? '?'}]`)}  ${dim(formatAlign(l.loadAlign))}`);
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

  out.push(...summaryLines(s, kind));
  const extra = [];
  if (s.skipped) extra.push(`${s.skipped} 32-bit skipped`);
  if (s.ignored) extra.push(`${s.ignored} ignored`);
  if (!all && s.passing) extra.push(`${s.passing} passing hidden — use --all to list them`);
  if (extra.length) out.push(dim(extra.join(' · ')));
  if (kind === 'aab' && s.checked > 0) {
    out.push(dim('Zip alignment is set when APKs are generated from the bundle. To check it too, run this on the .apks from `bundletool build-apks`.'));
  }

  console.log(out.join('\n'));
}

export function printBoot(boot) {
  const out = [''];
  out.push(bold('Runtime check (16 KB device)'));
  out.push(dim(`  device: ${boot.device} · ${boot.abi ?? 'unknown ABI'} · ${boot.pageSize}-byte pages · package: ${boot.packageName}`));
  if (boot.ok) {
    out.push(green(`✔ The app started and was still running after ${boot.seconds}s, with no native load errors or crashes in logcat.`));
  } else {
    if (boot.compatMode) {
      out.push(red('✖ Android ran the app in 4 KB page-size compatibility mode, and shows users a warning dialog.'));
      out.push(dim('    The app starts, but it is not 16 KB compatible. Fix the libraries flagged above.'));
    }
    if (!boot.alive) out.push(red(`✖ The app was not running ${boot.seconds}s after launch.`));
    else if (boot.problems.length && !boot.compatMode) out.push(red('✖ The app is running, but logcat shows native library or crash errors:'));
    for (const p of boot.problems) out.push(`    ${p}`);
    if (!boot.alive && boot.problems.length === 0) {
      out.push(dim('    No crash lines found. Check `adb logcat` — the app may have exited on its own or needs a longer --wait.'));
    }
  }
  console.log(out.join('\n'));
}

const mdEscape = (s) => String(s).replace(/\|/g, '\\|');

/** Markdown report, for $GITHUB_STEP_SUMMARY or a PR comment. */
export function markdownReport({ input, kind, libraries, boot }) {
  const s = summarize(libraries);
  const out = [`## 16 KB page size check`, '', `\`${mdEscape(input)}\` (${kind})`, ''];
  const plain = summaryLines(s, kind).map((l) => l.replace(/\x1b\[\d+m/g, '').trim());
  out.push(...plain.map((l) => `**${l}**`), '');

  const rows = libraries.filter((l) => l.status === 'fail' || l.status === 'error');
  if (rows.length) {
    out.push('| Library | ABI | Problem | From | Fix |', '| --- | --- | --- | --- | --- |');
    for (const l of rows) {
      const problem = l.status === 'error' ? `unreadable: ${l.error}` : why(l);
      const fix = l.status === 'error' ? '—' : hint(l);
      out.push(`| \`${mdEscape(l.file)}\` | ${l.abi ?? '?'} | ${mdEscape(problem)} | ${mdEscape(l.source ?? '—')} | ${mdEscape(fix)} |`);
    }
    out.push('');
  }
  const extra = [`${s.passing} passing`];
  if (s.skipped) extra.push(`${s.skipped} 32-bit skipped`);
  if (s.ignored) extra.push(`${s.ignored} ignored`);
  out.push(extra.join(' · '));

  if (boot) {
    out.push('', '### Runtime check (16 KB device)', '');
    out.push(boot.ok
      ? `✔ Started on \`${boot.device}\` (${boot.pageSize}-byte pages) and was still running after ${boot.seconds}s.`
      : `✖ ${boot.compatMode ? 'Ran only in 4 KB page-size compatibility mode' : boot.alive ? 'Native library or crash errors in logcat' : `Not running ${boot.seconds}s after launch`} on \`${boot.device}\`.`);
    if (boot.problems.length) out.push('', '```text', ...boot.problems, '```');
  }
  return out.join('\n');
}

export function jsonReport({ input, kind, libraries, boot }) {
  return JSON.stringify({ input, kind, summary: summarize(libraries), libraries, ...(boot ? { boot } : {}) }, null, 2);
}
