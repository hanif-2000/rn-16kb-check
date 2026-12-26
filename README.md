# rn-16kb-check

[![npm](https://img.shields.io/npm/v/rn-16kb-check)](https://www.npmjs.com/package/rn-16kb-check) [![license](https://img.shields.io/npm/l/rn-16kb-check)](LICENSE) [![node](https://img.shields.io/node/v/rn-16kb-check)](package.json)

---

> ### 💼 Built by Hanif Mohammad — React Native & full-stack developer
> **Top Rated Plus on Upwork · 100% Job Success.** Need a React Native / Expo app built, fixed, or shipped reliably?
>
> **[→ Hire me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**  ·  **[→ Portfolio](https://hanif-2000.github.io?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check)**  ·  **[→ LightCode](https://lightcode.in?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check)**
>
> **🛠 Fix it for me:** build failing the 16 KB check? I'll fix it for you at a fixed price (from $99), usually within 48 hours. **[Message me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**.
>
> Found this tool useful? Please **⭐ the repo** or **[sponsor on GitHub ❤](https://github.com/sponsors/hanif-2000)** — it keeps these tools maintained.

---

Check a React Native Android build for **Google Play's 16 KB page size requirement** — and find out **which npm package** ships each library that fails.

```bash
npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
```

**No terminal handy?** Drop an APK or AAB into the **[browser version at lightcode.in/tools/16kb-check](https://lightcode.in/tools/16kb-check?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check)** — the same checks, and the file never leaves your computer. (Only this CLI can tell you which npm package ships each library.)

**Want the full walkthrough?** Read the guide: [Google Play's 16 KB page size rule for React Native: find the library that fails, then fix it](https://lightcode.in/blog/react-native-16kb-page-size-fix?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check).

- Reads your **AAB, APK, `.apks`, AAR**, a **.zip** of them (a CI artifact), a folder or a single **.so** — no Android SDK, NDK or `zipalign` needed
- Checks every 64-bit native library's **ELF `PT_LOAD` segment alignment** (`p_align` ≥ `0x4000`) and **RELRO** placement, the **zip alignment** of uncompressed libraries in APKs, and the zip alignment an **AAB** asks for
- Names the **npm package** behind each failing library: prebuilt `.so` / `.aar` files in `node_modules`, libraries a package builds from source (its `CMakeLists.txt` and codegen name), and Maven artifacts a package pulls in (looked up in your local Gradle cache)
- Tells you **how to fix** each one
- **Optional runtime check** (`--boot`): installs the APK on a 16 KB emulator or device, launches it and watches logcat, because a static check can't prove the app starts
- **Zero dependencies**, works on macOS, Linux and Windows, CI-friendly exit codes, `--json` and `--markdown`

## Why

Android's guide, [Support 16 KB page sizes](https://developer.android.com/guide/practices/page-sizes), says (as read on 30 November 2026): "all apps targeting Android 15 (API level 35) and higher must support 16 KB memory page sizes on 64-bit devices on Google Play. Starting February 1, 2027, if your app updates don't support 16 KB memory page sizes, you won't be able to release these updates." Check the guide for the current wording and date.

One 64-bit native library (`.so`) built for 4 KB pages is enough to fail that, and Play Console doesn't tell you which React Native dependency the library came from. This tool does.

## Example

Real output on a sample APK:

```text
rn-16kb-check · app-release.apk (apk)

✖ FAIL  libcamerafilters.so [arm64-v8a]  4 KB
        from: react-native-legacy-camera@2.1.0
        why:  ELF segments aligned to 4 KB (needs 16 KB)
        fix:  Upgrade react-native-legacy-camera to its latest version; if it still fails, report it to the maintainers.
        lib/arm64-v8a/libcamerafilters.so

✖ FAIL  libimagepipeline.so [arm64-v8a]  16 KB
        why:  stored uncompressed at offset 69632, not on a 16 KB boundary (zip alignment)
        fix:  Rebuild the APK with Android Gradle Plugin 8.5.1+ (it zip-aligns uncompressed libraries to 16 KB).
        lib/arm64-v8a/libimagepipeline.so

✖ 2 of 4 64-bit libraries are not 16 KB compatible.
1 32-bit skipped · 2 passing hidden — use --all to list them
```

## Usage

Run it from your React Native project root, so it can map libraries to packages in `node_modules`:

```bash
# Android App Bundle (what you upload to Play)
npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab

# APK (also checks zip alignment)
npx rn-16kb-check android/app/build/outputs/apk/release/app-release.apk

# APK set from bundletool (checks every split APK, including zip alignment)
npx rn-16kb-check app.apks

# A single library or a prebuilt AAR
npx rn-16kb-check path/to/libfoo.so
npx rn-16kb-check path/to/some-sdk.aar

# A .zip of build outputs (for example a downloaded CI artifact)
npx rn-16kb-check build-artifact.zip

# Everything in a folder
npx rn-16kb-check ./native-libs
```

| Option | Description |
| --- | --- |
| `--project <dir>` | React Native project root used to name packages (default: current directory). In a monorepo, `node_modules` of parent directories are read too, up to the repository root |
| `--ignore <pattern>` | Skip a library by file name or path, `*` wildcard, repeatable (e.g. one you have accepted for now) |
| `--fail-on-empty` | Exit `1` when no 64-bit library was checked at all (wrong file, only 32-bit libraries, everything ignored). Recommended in CI |
| `--no-gradle-cache` | Don't read the local Gradle cache to name Maven artifacts |
| `--all` | Also list passing libraries |
| `--json` | Machine-readable output |
| `--markdown` | Markdown report, for `$GITHUB_STEP_SUMMARY` or a PR comment |
| `--boot` | Runtime check on a 16 KB device or emulator (APK only, see below). Runs only when the static check passed |
| `--boot-anyway` | Run the runtime check even if the static check failed |
| `--no-uninstall` | With `--boot`: keep an existing install and its data (`adb install -r`) |
| `--package <id>` | With `--boot`: app id to launch (default: read from the APK) |
| `--device <serial>` | With `--boot`: which device, when several are connected |
| `--wait <seconds>` | With `--boot`: how long the app must stay up (default: 10) |
| `-v`, `--version` | Print the version |
| `-h`, `--help` | Show help |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every 64-bit library supports 16 KB pages (and, with `--boot`, the app started) |
| `1` | A library is not compatible or could not be read, the bundle asks for 4 KB zip alignment, the app failed the runtime check, or nothing was checked and `--fail-on-empty` was given |
| `2` | Usage error, unreadable input, or the runtime check could not run (no adb, no device, 4 KB device) |

A library or archive that can't be read (for example a file named `.so` that isn't native code, or a corrupt `.aar` in a folder) fails the run rather than passing silently, and is listed by name. If you know it's fine, skip it with `--ignore`.

When no native library is found at all, the tool says so and exits `0`, because it found nothing wrong. A React Native app always has native libraries, so in CI add `--fail-on-empty` to turn a wrong path into a failed step.

### In CI

```yaml
- run: cd android && ./gradlew bundleRelease
- run: npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab --fail-on-empty
```

The step fails when a non-compliant library is added, before it reaches Play Console.

To get a table in the GitHub Actions run summary as well:

```yaml
- run: npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab --markdown >> "$GITHUB_STEP_SUMMARY"
```

### GitHub Action

The repository is also a GitHub Action. It runs the same CLI with the Node.js that is already on the runner, so there is no install step:

```yaml
name: 16 KB check
on: pull_request

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: cd android && ./gradlew bundleRelease
      - uses: hanif-2000/rn-16kb-check@main
        with:
          path: android/app/build/outputs/bundle/release/app-release.aab
          summary: true
```

`@main` follows the latest code. To pin it, use a commit SHA in its place.

| Input | Description |
| --- | --- |
| `path` | File or folder to check. Required |
| `project` | React Native project root used to name packages (`--project`). Default: the working directory |
| `ignore` | Libraries to skip (`--ignore`), one pattern per line |
| `fail-on-empty` | Fail when no 64-bit library was checked at all (`--fail-on-empty`). Default: `true`, unlike the CLI |
| `all` | Also list passing libraries (`--all`). Default: `false` |
| `no-gradle-cache` | Don't read the local Gradle cache (`--no-gradle-cache`). Default: `false` |
| `summary` | Print the report as Markdown and append it to the job summary (`--markdown`). Default: `false` |
| `args` | Any other CLI options, split on spaces and line breaks (quotes are not interpreted), e.g. `--boot --wait 20` |

The step ends with the CLI's exit code (see the table above), so it fails the job on a library that is not compatible. Packages can only be named when `node_modules` is installed in the job. On a self-hosted runner, Node.js 18 or newer has to be on the `PATH`.

### Expo

The tool reads the build output, so it works the same for Expo apps. Run it on the `.aab` or `.apk` from `eas build` (downloaded from the build page, or from `eas build --local`), from the project root so packages can be named.

### From code

```js
import { check16k } from 'rn-16kb-check';

const { summary, libraries } = check16k('app-release.aab', { project: '.' });
console.log(summary); // { total, checked, passing, failing, skipped, ignored, errors, empty, ok }
```

## Confirm at runtime (`--boot`)

A static check proves the libraries are aligned. It can't prove the app starts: native code can still assume 4 KB pages (for example a hard-coded `4096`). So as a last step, boot the release build once on a device that uses 16 KB pages:

```bash
npx rn-16kb-check app-release.apk --boot
```

`--boot` runs only when the static check passed: a build that is already known to be misaligned is not installed (pass `--boot-anyway` to do it regardless). After the static check it:

1. checks the connected device really uses 16 KB pages (`getconf PAGE_SIZE` = `16384`) and can run one of the APK's ABIs, and stops if it can't. Nothing on the device is changed before these checks pass.
2. uninstalls any existing copy of the app on that device (**its data there is removed**), then installs the APK and launches it. The package name is read from the APK's manifest. A clean install matters, because Android keeps an app's page-size compatibility state across `adb install -r`. To keep the installed app and its data anyway, pass `--no-uninstall`; the result may then reflect the previous build's state.
3. waits (`--wait`, default 10 s), then checks that the app is still running, that logcat has no `dlopen failed`, `UnsatisfiedLinkError` or crash from the app's own process (matched by process id and exact package name, so a crash in another app, or in the same app's `.debug` variant, doesn't count), and that Android didn't put it in **page-size compatibility mode**

**Why the last check matters:** on Android 16, a 4 KB-aligned app often *doesn't crash*. Android runs it in a 4 KB compatibility mode and shows the user a warning dialog instead. On an Android 16 16 KB emulator, a test app with a 4 KB-aligned library started normally, while `dumpsys package` showed `pageSizeCompat=4` and logcat showed `Showing PageSizeMismatchDialog`. `--boot` treats that as a failure, so "it starts" isn't mistaken for "it's 16 KB compatible".

Use a test device or emulator, not a phone with data you need.

It needs `adb` (from `ANDROID_HOME`, `ANDROID_SDK_ROOT` or your `PATH`) and a 16 KB device:

- **Emulator** — in Android Studio's Device Manager, create a device with a system image labelled **Page Size 16KB** (Android 15 or newer). With the SDK command line tools, these are the images whose tag ends in `_ps16k`, for example `system-images;android-36;google_apis_playstore_ps16k;arm64-v8a`. Pick the ABI that matches your machine.
- **Physical device** — some recent Pixel phones have a "Boot with 16 KB page size" developer option.

`--boot` takes an APK. For an `.aab`, build a universal APK first:

```bash
bundletool build-apks --bundle=app-release.aab --output=app.apks --mode=universal
unzip -p app.apks universal.apk > app-universal.apk
npx rn-16kb-check app-universal.apk --boot
```

## What is checked

- **ELF alignment** — every `PT_LOAD` segment of each 64-bit library (`arm64-v8a`, `x86_64`) must be aligned to at least 16 KB (`0x4000`). 32-bit libraries are listed as skipped, because the requirement applies to 64-bit code. A 32-bit file sitting in a 64-bit ABI folder is reported as a failure.
- **RELRO** — the rule from the "Check the RELRO security flag" section of Android's guide. A 16 KB-aligned library still fails when its `GNU_RELRO` segment ends off a 16 KB boundary *and* writable data follows it in the same `LOAD` segment: on a 16 KB device that data becomes read-only and the app crashes on the first write. It passes when there is no `GNU_RELRO`, when it ends on a 16 KB boundary, or when nothing writable follows it in its segment.
- **Zip alignment (APK and `.apks`)** — libraries stored uncompressed in an APK are loaded straight from the file, so their data must start on a 16 KB boundary. This matches `zipalign -c -P 16 -v 4`.
- **Zip alignment an AAB asks for** — the APKs are generated from the bundle later, so an `.aab` has no zip alignment of its own. It does record what the generated APKs should get, in `BundleConfig.pb` (what `bundletool dump config --bundle=app.aab | grep alignment` prints). `PAGE_ALIGNMENT_4K` fails the check; `PAGE_ALIGNMENT_16K` passes; when the bundle doesn't state it, the tool says so, because the result is then up to bundletool. To see the real offsets, run the tool on the `.apks` from `bundletool build-apks`.
- **Runtime (optional, `--boot`)** — the app is installed and launched on a 16 KB device and has to stay up without native load errors.

### How libraries are matched to packages

For each library the tool looks, in this order, for: React Native's own libraries and the NDK C++ runtime (by name); a prebuilt `.so` or `.aar` shipped inside a package in `node_modules`; a package whose `CMakeLists.txt` builds a library of that name, or whose `codegenConfig` name matches `libreact_codegen_<name>.so`; a copy in a package's build output; and finally a Maven artifact in your local Gradle cache (`$GRADLE_USER_HOME` or `~/.gradle`) that contains the library, together with the package whose `build.gradle` names that artifact. The Gradle cache is only read when a library is still unexplained, and `--no-gradle-cache` turns it off.

So it works on a fresh `npm install` with no Android build output, which is the usual case when you check an artifact downloaded from EAS or CI. A library that matches nothing is reported as "not found in node_modules — likely a Gradle/Maven dependency".

## How to fix what it finds

1. **A third-party package** — upgrade it. Many maintained React Native libraries now ship 16 KB-compatible builds; if the latest version still fails, open an issue with the maintainers and link this tool's output.
2. **A Maven dependency** (an SDK pulled in by a package or by your app) — upgrade the package that pulls it in, or the SDK itself. `./gradlew :app:dependencies` shows where it comes from.
3. **React Native core libraries** (`libreactnative.so`, `libhermes.so`, `libjsi.so`, …) — upgrade React Native. For example, React Native 0.81.5's `react-android` and `hermes-android` libraries all pass this check.
4. **`libc++_shared.so`** — it comes from an older NDK. The C++ runtime in NDK r27 and newer is 16 KB-aligned; upgrading React Native and the native modules that bundle it usually fixes it.
5. **Your own native code** — build with NDK r28 or newer, which aligns to 16 KB by default. With NDK r27 or older, link with both flags from Android's guide: `-Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384`. That also fixes a RELRO failure.
6. **Zip alignment only** — build with Android Gradle Plugin 8.5.1 or newer. If you can't upgrade, package the libraries compressed instead (`jniLibs { useLegacyPackaging = true }` in `packagingOptions`), at the cost of a larger install.

For the full background, see Android's guide: [Support 16 KB page sizes](https://developer.android.com/guide/practices/page-sizes).

## More packages by Hanif Mohammad

- [rn-firebase-notifications-kit](https://www.npmjs.com/package/rn-firebase-notifications-kit) — Firebase push notifications for React Native in two calls, plus a doctor command that checks your native setup.
- [rn-privacy-manifest-check](https://www.npmjs.com/package/rn-privacy-manifest-check) — Find which packages use Apple's required-reason APIs and check your PrivacyInfo.xcprivacy declares them.
- [eas-config-check](https://www.npmjs.com/package/eas-config-check) — Catch Expo / EAS config mismatches (projectId, bundle IDs, updates URL) before they break a build. Also [runs in the browser](https://lightcode.in/tools/eas-config-check?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check).
- [use-timezone-overlap](https://www.npmjs.com/package/use-timezone-overlap) — A React / React Native hook that shows your working hours in the visitor's time zone.
- [react-native-step-loader](https://www.npmjs.com/package/react-native-step-loader) — A blocking modal for multi-step async work, with progress, slow-step warnings and retry from the failed step.

All packages, with download counts: [hanif-2000.github.io/open-source](https://hanif-2000.github.io/open-source/?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check). Built by [LightCode](https://lightcode.in?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check).

## Sponsors

This tool is free and MIT-licensed. Sponsorship pays for keeping it up to date with new store rules and new React Native / Expo versions.

**[Become the first sponsor →](https://github.com/sponsors/hanif-2000)**

<!-- sponsors -->
<!-- Sponsor names and logos are listed here. -->
<!-- /sponsors -->

## License

MIT © [Hanif Mohammad](https://hanif-2000.github.io?utm_source=npm&utm_medium=readme&utm_campaign=rn-16kb-check)
