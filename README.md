# rn-16kb-check

[![npm](https://img.shields.io/npm/v/rn-16kb-check)](https://www.npmjs.com/package/rn-16kb-check) [![license](https://img.shields.io/npm/l/rn-16kb-check)](LICENSE) [![node](https://img.shields.io/node/v/rn-16kb-check)](package.json)
---

> ### 💼 Built by Hanif Mohammad — React Native & full-stack developer
> **Top Rated Plus on Upwork · 100% Job Success.** Need a React Native / Expo app built, fixed, or shipped reliably?
>
> **[→ Hire me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**  ·  **[→ Portfolio](https://hanif-2000.github.io)**  ·  **[→ LightCode](https://lightcode.in)**
>
> **🛠 Fix it for me:** build failing the 16 KB check? I'll fix it for you at a fixed price (from $99), usually within 48 hours. **[Message me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**.
>
> Found this tool useful? Please **⭐ the repo** or **[sponsor on GitHub ❤](https://github.com/sponsors/hanif-2000)** — it keeps these tools maintained.

---

Check a React Native Android build for **Google Play's 16 KB page size requirement** — and find out **which npm package** ships each library that fails.

```bash
npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
```

- Reads your **AAB, APK, `.apks`, AAR** or a single **.so** — no Android SDK, NDK or `zipalign` needed
- Checks every 64-bit native library's **ELF `PT_LOAD` segment alignment** (`p_align` ≥ `0x4000`), and the **zip alignment** of uncompressed libraries in APKs
- Names the **npm package** behind each failing library (scans your `node_modules`, including prebuilt `.aar` files)
- Tells you **how to fix** each one
- **Optional runtime check** (`--boot`): installs the APK on a 16 KB emulator or device, launches it and watches logcat, because a static check can't prove the app starts
- **Zero dependencies**, works on macOS, Linux and Windows, CI-friendly exit codes, `--json` and `--markdown`

## Why

Google Play requires apps targeting Android 15+ to support devices that use 16 KB memory pages. If any 64-bit native library (`.so`) in your app is built for 4 KB pages, the upload is rejected — but Play Console doesn't tell you which React Native dependency the library came from. This tool does.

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

# Everything in a folder
npx rn-16kb-check ./native-libs
```

| Option | Description |
| --- | --- |
| `--project <dir>` | React Native project root used to name packages (default: current directory) |
| `--ignore <pattern>` | Skip a library by file name or path, `*` wildcard, repeatable (e.g. one you have accepted for now) |
| `--all` | Also list passing libraries |
| `--json` | Machine-readable output |
| `--markdown` | Markdown report, for `$GITHUB_STEP_SUMMARY` or a PR comment |
| `--boot` | Runtime check on a 16 KB device or emulator (APK only, see below) |
| `--package <id>` | With `--boot`: app id to launch (default: read from the APK) |
| `--device <serial>` | With `--boot`: which device, when several are connected |
| `--wait <seconds>` | With `--boot`: how long the app must stay up (default: 10) |
| `-v`, `--version` | Print the version |
| `-h`, `--help` | Show help |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every 64-bit library supports 16 KB pages (and, with `--boot`, the app started) |
| `1` | A library is not compatible or could not be read, or the app failed the runtime check |
| `2` | Usage error, unreadable input, or the runtime check could not run (no adb, no device, 4 KB device) |

A library that can't be read (for example a file named `.so` that isn't native code) fails the run rather than passing silently. If you know it's fine, skip it with `--ignore`.

### In CI

```yaml
- run: cd android && ./gradlew bundleRelease
- run: npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
```

The step fails when a non-compliant library is added, before it reaches Play Console.

To get a table in the GitHub Actions run summary as well:

```yaml
- run: npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab --markdown >> "$GITHUB_STEP_SUMMARY"
```

### Expo

The tool reads the build output, so it works the same for Expo apps. Run it on the `.aab` or `.apk` from `eas build` (downloaded from the build page, or from `eas build --local`), from the project root so packages can be named.

### From code

```js
import { check16k } from 'rn-16kb-check';

const { summary, libraries } = check16k('app-release.aab', { project: '.' });
console.log(summary); // { total, checked, passing, failing, skipped, ignored, errors, ok }
```

## Confirm at runtime (`--boot`)

A static check proves the libraries are aligned. It can't prove the app starts: native code can still assume 4 KB pages (for example a hard-coded `4096`). So as a last step, boot the release build once on a device that uses 16 KB pages:

```bash
npx rn-16kb-check app-release.apk --boot
```

With `--boot`, after the static check it:

1. checks the connected device really uses 16 KB pages (`getconf PAGE_SIZE` = `16384`), and stops if it doesn't
2. uninstalls any existing copy of the app on that device (**its data there is removed**), then installs the APK and launches it. The package name is read from the APK's manifest. A clean install matters, because Android keeps an app's page-size compatibility state across `adb install -r`.
3. waits (`--wait`, default 10 s), then checks that the app is still running, that logcat has no `dlopen failed`, `UnsatisfiedLinkError` or crash from the app's own process, and that Android didn't put it in **page-size compatibility mode**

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

- **ELF alignment** — every `PT_LOAD` segment of each 64-bit library (`arm64-v8a`, `x86_64`) must be aligned to at least 16 KB (`0x4000`). 32-bit libraries are listed as skipped, because the requirement applies to 64-bit code.
- **Zip alignment (APK and `.apks`)** — libraries stored uncompressed in an APK are loaded straight from the file, so their data must start on a 16 KB boundary. An AAB doesn't fix this yet (the APKs are generated from it later), so zip alignment isn't checked for `.aab`. To check it, run the tool on the `.apks` from `bundletool build-apks`.
- **Runtime (optional, `--boot`)** — the app is installed and launched on a 16 KB device and has to stay up without native load errors.

## How to fix what it finds

1. **A third-party package** — upgrade it. Many maintained React Native libraries now ship 16 KB-compatible builds; if the latest version still fails, open an issue with the maintainers and link this tool's output.
2. **React Native core libraries** (`libreactnative.so`, `libhermes.so`, `libjsi.so`, …) — upgrade React Native. For example, React Native 0.81.5's `react-android` and `hermes-android` libraries all pass this check.
3. **`libc++_shared.so`** — it comes from an older NDK. NDK r27 and newer ship a 16 KB-aligned C++ runtime; upgrading React Native and the native modules that bundle it usually fixes it.
4. **Your own native code** — build with a recent NDK, or link with `-Wl,-z,max-page-size=16384`.
5. **Zip alignment only** — build the APK with Android Gradle Plugin 8.5.1 or newer.

For the full background, see Android's guide: [Support 16 KB page sizes](https://developer.android.com/guide/practices/page-sizes).

## Sponsors

This tool is free and MIT-licensed. Sponsorship pays for keeping it up to date with new store rules and new React Native / Expo versions.

**[Become the first sponsor →](https://github.com/sponsors/hanif-2000)**

<!-- sponsors -->
<!-- Sponsor names and logos are listed here. -->
<!-- /sponsors -->

## License

MIT © [Hanif Mohammad](https://hanif-2000.github.io)
