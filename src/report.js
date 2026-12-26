// Human-readable and JSON output.

import { formatAlign, PAGE_16K } from './elf.js';
import { describeSource, buildMavenIndex } from './packages.js';

const useColor = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor() ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const dim = paint(2);
const bold = paint(1);

const LINKER_FLAGS = '-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384';
const libs = (n) => (n === 1 ? 'library' : 'libraries');

/** An .aab whose BundleConfig.pb asks for 4 KB zip alignment produces misaligned APKs. */
export function bundleOk(bundle) {
  return !bundle || bundle.pageAlignment !== '4K';
}

/**
 * @param {object[]} libraries
 * @param {{pageAlignment: string}} [bundle]  from an .aab's BundleConfig.pb
 */
export function summarize(libraries, bundle) {
  const count = (status) => libraries.filter((l) => l.status === status).length;
  const failing = count('fail');
  const errors = count('error');
  const checked = count('ok') + failing;
  return {
    total: libraries.length,
    checked,
    passing: count('ok'),
    failing,
    skipped: count('skipped'),
    ignored: count('ignored'),
    errors,
    // Nothing was checked: not a failure, but not proof of 16 KB support either (see --fail-on-empty).
    empty: checked === 0 && errors === 0,
    // A library that could not be read was not checked, so it can't count as a pass.
    ok: failing === 0 && errors === 0 && bundleOk(bundle),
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

/**
 * Add `source` (text), `sourceKind` and `sourcePackages` to each library.
 * @param {object[]} libraries
 * @param {object} packageIndex  from buildPackageIndex
 * @param {{gradleHome?: string|false}} [options]  Gradle cache used to name Maven
 *   artifacts for libraries no npm package ships; false turns that lookup off.
 */
export function enrich(libraries, packageIndex, options = {}) {
  const index = { ...packageIndex };
  const describe = (l) => {
    const d = describeSource(l.file, index);
    return { ...l, source: d.source, sourceKind: d.kind, sourcePackages: d.packages, ...(d.maven ? { maven: d.maven } : {}) };
  };
  let out = libraries.map(describe);
  // The Gradle cache is only read when something is still unexplained.
  if (options.gradleHome !== false && out.some((l) => !l.source && l.status !== 'error')) {
    index.maven = buildMavenIndex(options.gradleHome || undefined);
    out = libraries.map(describe);
  }
  return out;
}

function why(l) {
  const reasons = [];
  if (l.abiMismatch) reasons.push(`32-bit library in the 64-bit ${l.abi} folder (a 64-bit app cannot load it)`);
  if (l.elfAligned === false && !l.abiMismatch) reasons.push(`ELF segments aligned to ${formatAlign(l.loadAlign)} (needs ${formatAlign(PAGE_16K)})`);
  if (l.relroAligned === false) reasons.push('GNU_RELRO ends off a 16 KB boundary with writable data after it in the same segment (crashes on 16 KB devices)');
  if (l.zipAligned === false) reasons.push(`stored uncompressed at offset ${l.zipOffset}, not on a 16 KB boundary (zip alignment)`);
  return reasons.join('; ');
}

const names = (packages) => [...new Set(packages.map(packageName))];

function hint(l) {
  if (l.abiMismatch) return `Replace it with a 64-bit build: everything under ${l.abi}/ must be 64-bit.`;
  if (l.zipAligned === false && l.elfAligned && l.relroAligned !== false) {
    return 'Rebuild the APK with Android Gradle Plugin 8.5.1+ (it zip-aligns uncompressed libraries to 16 KB), or package libraries compressed (jniLibs.useLegacyPackaging = true).';
  }
  if (l.file === 'libc++_shared.so') {
    return 'This C++ runtime comes from an older NDK (the one in NDK r27 and newer is 16 KB-aligned): upgrade React Native and the native modules that bundle it.';
  }
  if (l.sourceKind === 'core' || l.sourceKind === 'ndk') {
    return 'Comes from React Native / the NDK runtime: upgrade React Native to a 16 KB-compatible release.';
  }
  if (l.sourceKind === 'app') {
    return `Built by your own Gradle project: build with NDK r28+ (upgrading React Native brings a newer NDK), or link with ${LINKER_FLAGS}.`;
  }
  const pkgs = names(l.sourcePackages ?? (l.source ? [l.source] : []));
  if (l.sourceKind === 'maven') {
    const artifact = (l.maven ?? []).join(', ');
    if (pkgs.length) return `Upgrade ${pkgs.join(' / ')} (it pulls in ${artifact}); if its latest version still fails, ask the maintainers for a 16 KB build of that dependency.`;
    return `Upgrade the Maven dependency ${artifact} to a 16 KB-compatible version (\`./gradlew :app:dependencies\` shows what pulls it in).`;
  }
  if (pkgs.length === 1) return `Upgrade ${pkgs[0]} to its latest version; if it still fails, report it to the maintainers.`;
  if (pkgs.length > 1) return `Found in more than one package (${pkgs.join(', ')}): upgrade the one that owns it; if it still fails, report it to the maintainers.`;
  return 'Not found in node_modules — likely a Gradle/Maven dependency (an SDK pulled in by a package or by your app): ' +
    'find it with `./gradlew :app:dependencies` and upgrade that SDK. ' +
    `If it is your own native code, rebuild it with NDK r28+ (16 KB-aligned by default), or link with ${LINKER_FLAGS}.`;
}

function bundleLines(bundle) {
  if (!bundle) return [];
  const where = bundle.path ? ` ${bundle.path}` : ''; // named when it sits inside a .zip or a folder
  if (bundle.pageAlignment === '4K') {
    return [
      red(`✖ The bundle${where} asks for 4 KB zip alignment (PAGE_ALIGNMENT_4K in BundleConfig.pb), so the APKs generated from it will not be 16 KB zip-aligned.`),
      dim('  Build it with Android Gradle Plugin 8.5.1+, or package libraries compressed (jniLibs.useLegacyPackaging = true).'),
    ];
  }
  if (bundle.pageAlignment === 'unspecified') {
    return [dim(`The bundle${where} does not state a page alignment (BundleConfig.pb), so the zip alignment of the generated APKs is up to bundletool. To check it, run this on the .apks from \`bundletool build-apks\`.`)];
  }
  return [dim(`The bundle${where} asks for ${bundle.pageAlignment.replace('K', ' KB')} zip alignment in the generated APKs (BundleConfig.pb).`)];
}

function summaryLines(s, kind) {
  const lines = [];
  if (s.failing > 0) lines.push(red(`✖ ${s.failing} of ${s.checked} 64-bit ${libs(s.checked)} ${s.failing === 1 ? 'is' : 'are'} not 16 KB compatible.`));
  if (s.errors > 0) {
    lines.push(yellow(`! ${s.errors} ${s.errors === 1 ? 'file' : 'files'} could not be read, so the check is not complete (treated as a failure).`));
    lines.push(dim('  If a file named .so is not native code, skip it with --ignore <name>.'));
  }
  if (s.failing === 0 && s.errors === 0 && s.checked > 0) {
    lines.push(green(s.checked === 1 ? '✔ The 64-bit library supports 16 KB pages.' : `✔ All ${s.checked} 64-bit libraries support 16 KB pages.`));
  }
  if (s.empty) {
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

export function printReport({ input, kind, libraries, bundle }, { all = false } = {}) {
  const s = summarize(libraries, bundle);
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
  if (bundle) out.push(...bundleLines(bundle));
  else if (kind === 'aab') {
    if (s.checked > 0) out.push(dim('Zip alignment is set when APKs are generated from the bundle. To check it too, run this on the .apks from `bundletool build-apks`.'));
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
const plain = (l) => l.replace(/\x1b\[\d+m/g, '').trim();

/**
 * Markdown report, for $GITHUB_STEP_SUMMARY or a PR comment.
 * boot: a bootCheck result, or { error } / { skipped } when the runtime check did not run.
 */
export function markdownReport({ input, kind, libraries, bundle, boot }) {
  const s = summarize(libraries, bundle);
  const out = [`## 16 KB page size check`, '', `\`${mdEscape(input)}\` (${kind})`, ''];
  out.push(...summaryLines(s, kind).map((l) => `**${plain(l)}**`), '');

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
  if (bundle) out.push('', ...bundleLines(bundle).map(plain));

  if (boot) {
    out.push('', '### Runtime check (16 KB device)', '');
    if (boot.error !== undefined) out.push(`⚠ The runtime check could not run, so nothing was proven at runtime: ${boot.error}`);
    else if (boot.skipped !== undefined) out.push(`⚠ Skipped: ${boot.skipped}`);
    else {
      out.push(boot.ok
        ? `✔ Started on \`${boot.device}\` (${boot.pageSize}-byte pages) and was still running after ${boot.seconds}s.`
        : `✖ ${boot.compatMode ? 'Ran only in 4 KB page-size compatibility mode' : boot.alive ? 'Native library or crash errors in logcat' : `Not running ${boot.seconds}s after launch`} on \`${boot.device}\`.`);
      if (boot.problems.length) out.push('', '```text', ...boot.problems, '```');
    }
  }
  return out.join('\n');
}

export function jsonReport({ input, kind, libraries, bundle, boot }) {
  return JSON.stringify({ input, kind, summary: summarize(libraries, bundle), libraries, ...(bundle ? { bundle } : {}), ...(boot ? { boot } : {}) }, null, 2);
}
