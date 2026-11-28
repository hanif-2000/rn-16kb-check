# rn-16kb-check
---

> ### 💼 Built by Hanif Mohammad — React Native & full-stack developer
> **Top Rated Plus on Upwork · 100% Job Success.** Need a React Native / Expo app built, fixed, or shipped reliably?
>
> **[→ Hire me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**  ·  **[→ Portfolio](https://hanif-2000.github.io)**
>
> **🛠 Fix it for me:** build failing the 16 KB check? I'll fix it for you at a fixed price (from $99), usually within 48 hours. **[Message me on Upwork](https://www.upwork.com/freelancers/~01b46f78c173c3ba9b)**.
>
> Found this tool useful? Please **⭐ the repo** or **[sponsor on GitHub ❤](https://github.com/sponsors/hanif-2000)** — it keeps these tools maintained.

---

Check a React Native Android build for **Google Play's 16 KB page size requirement** — and find out **which npm package** ships each library that fails.

```bash
npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
```

- Reads your **AAB, APK, AAR** or a single **.so** — no Android SDK, NDK or `zipalign` needed
- Checks every 64-bit native library's ELF segment alignment, and **zip alignment** of uncompressed libraries in APKs
- Names the **npm package** behind each failing library (scans your `node_modules`, including prebuilt `.aar` files)
- Tells you **how to fix** each one
- **Zero dependencies**, works on macOS, Linux and Windows, CI-friendly exit codes and `--json`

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

# A single library or a prebuilt AAR
npx rn-16kb-check path/to/libfoo.so
npx rn-16kb-check path/to/some-sdk.aar

# Everything in a folder
npx rn-16kb-check ./native-libs
```

| Option | Description |
| --- | --- |
| `--project <dir>` | React Native project root used to name packages (default: current directory) |
| `--all` | Also list passing libraries |
| `--json` | Machine-readable output |
| `-v`, `--version` | Print the version |
| `-h`, `--help` | Show help |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Every 64-bit library supports 16 KB pages |
| `1` | At least one library does not |
| `2` | Usage error or unreadable input |

### In CI

```yaml
- run: cd android && ./gradlew bundleRelease
- run: npx rn-16kb-check android/app/build/outputs/bundle/release/app-release.aab
```

The step fails when a non-compliant library is added, before it reaches Play Console.

### From code

```js
import { check16k } from 'rn-16kb-check';

const { summary, libraries } = check16k('app-release.aab', { project: '.' });
console.log(summary); // { total, checked, passing, failing, skipped, errors }
```

## What is checked

- **ELF alignment** — every `PT_LOAD` segment of each 64-bit library (`arm64-v8a`, `x86_64`) must be aligned to at least 16 KB (`0x4000`). 32-bit libraries are listed as skipped, because the requirement applies to 64-bit code.
- **Zip alignment (APK only)** — libraries stored uncompressed in an APK are loaded straight from the file, so their data must start on a 16 KB boundary. AABs are re-packaged by Google Play, so zip alignment isn't checked there.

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
