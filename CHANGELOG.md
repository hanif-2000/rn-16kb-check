# Changelog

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
