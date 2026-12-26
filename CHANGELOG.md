# Changelog

## 0.4.0

### Added

- **GitHub Action:** the repository can now be used as a step, `uses: hanif-2000/rn-16kb-check@main`. It runs the same CLI from the checked-out action, so there is nothing to install. Inputs: `path`, `project`, `ignore`, `fail-on-empty` (on by default in the action), `all`, `no-gradle-cache`, `summary` (appends the Markdown report to the job summary) and `args` for any other option. The step's exit code is the CLI's. See "GitHub Action" in the README.
- `package.json` can be read through the package's `exports` (`rn-16kb-check/package.json`).

### Changed

- CI also runs the tests on Node 24.

No changes to the CLI or to `check16k()`.

## 0.3.6

### Fixed

- **False pass:** an `.aab` that asks for 4 KB zip alignment (`PAGE_ALIGNMENT_4K`) was only reported when the `.aab` itself was the input. Inside a `.zip` (a CI artifact) or a folder the check was skipped and the run could exit 0. It now fails there too, and the message names the bundle. If several bundles are found, one asking for 4 KB decides the result.
- Libraries from packages **linked** into `node_modules` (yarn / npm / pnpm workspaces, `npm link`, `link:`) were never mapped to their package and were described as a likely Gradle dependency. Linked package folders are now read.
- `CMakeLists.txt`: `add_library(foo SHARED static.cpp)` or `… src/interface.cpp` was taken for a static / interface library because of the source file name, so the package was not named for `libfoo.so`.
- Zip entries written with `\` between folders (PowerShell 5.1 `Compress-Archive`, old .NET) got the whole path as their file name, so they had no package and `--ignore libfoo.so` did not match.
- A file or sub-folder that cannot be read no longer stops a folder scan with exit 2: it is listed as an error and everything else is still checked (exit 1), as the README says.
- A damaged archive is reported as "Corrupt ZIP archive" in place of a raw Node `RangeError`, and its file handle is closed.
- An archive comment containing the bytes of an end-of-directory signature made the archive look empty (exit 0).
- An input named `constructor`, `toString` and the like was treated as an option.
- Paths in a folder scan use `/` on Windows too, so `--ignore` patterns and JSON output are the same on every OS.

### Changed

- `bundle` in the JSON output and in `check16k()` can now be present for `.zip` and folder inputs, with a `path` saying which bundle it is.
- `--help` lists the 4 KB bundle case under exit code 1.

## 0.3.5

### Docs

- README links to the step-by-step guide on lightcode.in. No code changes.

## 0.3.4

### Docs

- README links to lightcode.in and hanif-2000.github.io now carry `utm_source=npm` tags, so visits that come from the README can be counted. No code changes.

## 0.3.3

### Docs

- npm homepage now points to the package's card on [hanif-2000.github.io/open-source](https://hanif-2000.github.io/open-source/).
- More search keywords.
- README links to the other packages by the same author. No code changes.

## 0.3.2

### Added
- TypeScript types for the programmatic API (`src/index.d.ts`): `check16k` and its result (`summary`, each library's `status`, `zipAligned`, `relroAligned`, `abiMismatch`, `source` / `sourceKind` / `sourcePackages` / `maven`, `bundle`), `inspectElf`, `isAligned16k`, `isRelroAligned16k`, `PAGE_16K`, `openZip`, `readPackageName`, `readBundleConfig`, `bootCheck`, `BootSetupError`, `packageNameFromApk`, `summarize` and `markdownReport`. `package.json` points `types` and `exports` at them.

## 0.3.1

### Docs
- README links the browser version of the check, [lightcode.in/tools/16kb-check](https://lightcode.in/tools/16kb-check): the same rules, run locally in the browser with no upload.

## 0.3.0

### Fixed
- **False pass: RELRO.** A library with 16 KB `PT_LOAD` alignment passed even when its `GNU_RELRO` segment ends off a 16 KB boundary with writable data after it in the same segment, which Android's guide lists as not 16 KB compliant (it crashes on 16 KB devices). It now fails, with its own reason.
- **Package names were missing on a fresh install.** Libraries were only matched to `.so` / `.aar` files physically inside `node_modules`, so on a project without Android build output (the usual case for an EAS or CI artifact) nothing was named. Libraries are now also matched to the package whose `CMakeLists.txt` builds them, to the package's codegen name, and to Maven artifacts in the local Gradle cache together with the package whose `build.gradle` pulls them in.
- `node_modules` hoisted to a parent directory (monorepos) is now read.
- `libreact_codegen_<name>.so` and `libappmodules.so` were labelled "react-native (core)". They are now attributed to the package with that codegen name, and to your app.
- A library found in several packages named an arbitrary one in the fix hint. All are listed, in a stable order.
- A library that matches nothing was told to "rebuild it with NDK r28+". It now says it is likely a Gradle/Maven dependency and how to find it.
- **`--boot` blamed other apps' crashes on yours** when their package name merely started with yours (`com.app` vs `com.app.debug`), or when your package was mentioned anywhere in the crash buffer. Crash reports are now matched by process id and exact package name.
- **`--boot` uninstalled the app before knowing the APK could be installed.** The APK's ABIs are now compared with the device first, and nothing is changed when they don't match.
- **One unreadable archive aborted a whole directory scan** (exit 2, no file name) and hid real failures. It is now listed as an unreadable file and the rest is checked.
- **Inputs that were silently not scanned:** an `.apks` inside a `.zip`, and `.zip` files inside a directory, are now scanned.
- A 32-bit library in a 64-bit ABI folder was skipped as "not required". It now fails.
- **Piped output was cut off at 64 KB** (`--json | jq` on a large app gave invalid JSON).
- An ELF file without `PT_LOAD` segments was reported as "aligned to -", and a truncated 64-bit header leaked a raw Node error. Both are now clear read errors.
- `--json=false` and `--all=no` turned the flag on; `--wait=` was read as 0. Flags now reject values and value options reject empty ones.
- With `--markdown --boot`, a runtime check that could not run was not mentioned in the report.
- Wording: "All 1 64-bit libraries", "1 of 1 libraries are".
- Fix hints and README now give both linker flags from Android's guide (`max-page-size` and `common-page-size`), and mention `useLegacyPackaging` as the alternative to AGP 8.5.1.
- README: the badges rendered as a heading on GitHub.

### Added
- **`.aab`: reads the zip alignment the bundle asks for** (`BundleConfig.pb`, what `bundletool dump config` prints). `PAGE_ALIGNMENT_4K` fails the check.
- `--fail-on-empty`: exit 1 when no 64-bit library was checked (wrong file, only 32-bit libraries, everything ignored). `summary.empty` in `--json` and the API.
- `--boot` now runs only when the static check passed; `--boot-anyway` restores the old behaviour.
- `--no-uninstall`: keep the installed app and its data during `--boot`.
- `--no-gradle-cache`, and `gradleHome` in the API.
- `.zip` input is documented; riscv64 libraries are labelled.
- `relroAligned`, `sourceKind`, `sourcePackages` and `maven` per library, and `bundle`, in `--json` and the API.
- `CHANGELOG.md` is included in the npm package.

### Changed
- An ELF file with no `PT_LOAD` segment is now an unreadable file (`error`) instead of a failing library.
- `inspectElf` also returns `loads`, `relro` and `relroAligned`.

## 0.2.1

- npm homepage and README now link to [LightCode](https://lightcode.in). No code changes.

## 0.2.0

### Fixed
- **`.apks` files passed without checking anything.** Libraries inside bundletool's split and universal APKs are now checked, including zip alignment.
- **Unreadable libraries passed silently.** A `.so` that can't be parsed (corrupt, not ELF, unsupported compression) now fails the run (exit 1) instead of showing a green "All 0 libraries" line.
- A build with only 32-bit libraries no longer prints "All 0 64-bit libraries support 16 KB pages".
- The fix hint named a scoped package wrongly (`Upgrade  to its latest version`) when its `package.json` had no version.

### Added
- `--boot`: runtime check. Does a clean install of the APK on a connected 16 KB device or emulator, launches it, and fails on native load errors or crashes from the app's process, or when Android 16 runs it in page-size compatibility mode (`pageSizeCompat`, `PageSizeMismatchDialog`). Options: `--package`, `--device`, `--wait`.
- `--ignore <pattern>`: skip accepted libraries by name or path (`*` wildcard, repeatable).
- `--markdown`: Markdown report for `$GITHUB_STEP_SUMMARY` or PR comments.
- `summary.ok` and `summary.ignored` in `--json` and the API.
- `.aab` reports now say how to check zip alignment too (run on the `.apks`).

## 0.1.0

- First release: ELF `PT_LOAD` alignment and APK zip alignment checks, npm package attribution, fix hints, `--json`.
