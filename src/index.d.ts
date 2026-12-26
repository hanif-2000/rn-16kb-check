// Types for the programmatic API of rn-16kb-check.

// ---------------------------------------------------------------------------
// check16k
// ---------------------------------------------------------------------------

/**
 * "ok": 64-bit library that passes. "fail": not 16 KB compatible (see the flags).
 * "skipped": 32-bit library, not required. "ignored": matched an `ignore` pattern.
 * "error": could not be read (`error` says why); treated as a failure in the summary.
 */
export type LibraryStatus = 'ok' | 'fail' | 'skipped' | 'ignored' | 'error';

/**
 * Where a library comes from.
 * "core": React Native itself. "ndk": the NDK C++ runtime. "app": built by your own
 * Gradle project (codegen, libappmodules.so). "npm": shipped or built by an npm package.
 * "maven": a Maven artifact found in the Gradle cache. null: not found.
 */
export type SourceKind = 'core' | 'ndk' | 'app' | 'npm' | 'maven' | null;

/** The input type: the lower-cased file extension, or "directory". */
export type InputKind = 'apk' | 'aab' | 'apks' | 'aar' | 'zip' | 'so' | 'directory';

/** One native library (.so), or one file that could not be read. */
export interface Library {
  /** File name, e.g. "libhermes.so". */
  file: string;
  /** Path inside the input. Nested archives are joined with "!/", e.g. "splits/base.apk!/lib/arm64-v8a/libx.so". */
  path: string;
  /** ABI from the folder name, else from the ELF header; null when neither is known. */
  abi: string | null;
  status: LibraryStatus;
  /** Inside an archive: true when the entry is compressed (deflated). */
  compressed?: boolean;
  /**
   * Uncompressed library in an APK: whether its data starts on a 16 KB boundary
   * in the archive (zip alignment). Absent when it does not apply.
   */
  zipAligned?: boolean;
  /** Offset of the library's data in the APK, set together with `zipAligned`. */
  zipOffset?: number;
  /** 32 or 64. Absent when the ELF could not be read. */
  bits?: 32 | 64;
  /** Smallest PT_LOAD alignment, in bytes. Absent when the ELF could not be read. */
  loadAlign?: number;
  /** Every PT_LOAD segment allows 16 KB pages. Absent when the ELF could not be read. */
  elfAligned?: boolean;
  /** GNU_RELRO is safe on 16 KB pages. Set for 64-bit libraries only. */
  relroAligned?: boolean;
  /** true: a 32-bit library in a 64-bit ABI folder (status "fail"). */
  abiMismatch?: boolean;
  /** Why the library was skipped, e.g. "32-bit (not required)". */
  reason?: string;
  /** Status "error": why the file could not be read. */
  error?: string;
  /** Human-readable origin, e.g. "react-native-foo@1.2.3", or null when unknown. */
  source: string | null;
  sourceKind: SourceKind;
  /** The npm packages to upgrade, as "name@version" (or "name" when the version is unknown). For "maven", those whose build.gradle asks for the artifact. */
  sourcePackages: string[];
  /** sourceKind "maven": the artifacts that ship the library, as "group:artifact". */
  maven?: string[];
}

/** What an .aab's BundleConfig.pb asks for (what `bundletool dump config` prints). */
export interface BundleConfig {
  /** Zip alignment of the APKs generated from the bundle. "4K" fails the check. */
  pageAlignment: 'unspecified' | '4K' | '16K' | '64K';
  uncompressNativeLibraries: boolean;
  /** Where the bundle sits when it was found inside a .zip or a directory; absent for an .aab input. */
  path?: string;
}

export interface Summary {
  total: number;
  /** passing + failing: 64-bit libraries that were checked. */
  checked: number;
  passing: number;
  failing: number;
  skipped: number;
  ignored: number;
  errors: number;
  /** Nothing was checked and nothing failed to read: not a failure, but no proof of 16 KB support either. */
  empty: boolean;
  /** No failing library, no unreadable file, and the bundle does not ask for 4 KB alignment. */
  ok: boolean;
}

export interface Check16kOptions {
  /**
   * React Native project root, used to name the npm package behind each library
   * (its node_modules and those of its parent directories are read). Default: process.cwd().
   */
  project?: string;
  /** Library names or paths to skip (`*` wildcard). They get status "ignored". */
  ignore?: string[];
  /**
   * Gradle user home whose cache names the Maven artifact behind libraries that no npm
   * package ships (default: $GRADLE_USER_HOME or ~/.gradle); false to skip the lookup.
   */
  gradleHome?: string | false;
}

export interface Check16kResult {
  input: string;
  kind: InputKind;
  summary: Summary;
  libraries: Library[];
  /**
   * For an .aab with a readable BundleConfig.pb. For a .zip or a directory that holds .aab files:
   * the bundle that asks for 4 KB alignment if any does, else the first one found (with its `path`).
   */
  bundle?: BundleConfig;
}

/**
 * Check every native library in an APK, AAB, .apks, AAR, .zip, .so or directory.
 * Throws for a missing path, an unsupported file type, or an input archive that cannot be read.
 */
export function check16k(input: string, options?: Check16kOptions): Check16kResult;

// ---------------------------------------------------------------------------
// ELF
// ---------------------------------------------------------------------------

/** 16384: the page size the check requires. */
export const PAGE_16K: 16384;

/** A PT_LOAD segment. Addresses and sizes in bytes. */
export interface LoadSegment {
  vaddr: number;
  memsz: number;
  align: number;
}

/** The GNU_RELRO segment. */
export interface RelroSegment {
  vaddr: number;
  memsz: number;
}

export interface ElfInfo {
  bits: 32 | 64;
  /** ABI name from e_machine ("arm64-v8a", "x86_64", "armeabi-v7a", "x86", "riscv64"), or null. */
  machine: string | null;
  /** Alignment of each PT_LOAD segment. */
  loadAligns: number[];
  /** Smallest PT_LOAD alignment. (Typed nullable for isAligned16k; inspectElf throws when there is no PT_LOAD.) */
  minLoadAlign: number | null;
  loads: LoadSegment[];
  relro: RelroSegment | null;
  /** Result of isRelroAligned16k(loads, relro). */
  relroAligned: boolean;
}

/**
 * Inspect an ELF file.
 * @param buf  The whole file, or at least its header and program headers.
 * Throws when it is not an ELF file, is truncated, or has no PT_LOAD segment.
 */
export function inspectElf(buf: Buffer): ElfInfo;

/** True when every PT_LOAD segment allows 16 KB pages. */
export function isAligned16k(info: Pick<ElfInfo, 'minLoadAlign'>): boolean;

/**
 * The RELRO rule from Android's page-size guide: true when there is no GNU_RELRO segment,
 * when it ends on a 16 KB boundary, or when no writable data follows it in its PT_LOAD segment.
 */
export function isRelroAligned16k(
  loads: ReadonlyArray<Pick<LoadSegment, 'vaddr' | 'memsz'>>,
  relro: RelroSegment | null | undefined,
): boolean;

// ---------------------------------------------------------------------------
// ZIP, manifest, bundle
// ---------------------------------------------------------------------------

/** A central-directory entry. */
export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflated. */
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  /** @internal Cache set by dataOffset(). */
  _dataOffset?: number;
}

export interface ZipArchive {
  entries: ZipEntry[];
  /** Offset of the entry's data inside the archive (what zip alignment is about). */
  dataOffset(entry: ZipEntry): number;
  /** The uncompressed bytes of an entry (stored or deflated). */
  extract(entry: ZipEntry): Buffer;
  /** Close the file. A no-op for a Buffer source. */
  close(): void;
}

/**
 * Open a ZIP archive (APK, AAB, AAR, .apks, .zip) from a file path or an in-memory Buffer.
 * Only the central directory is read up front; call close() when done.
 */
export function openZip(source: string | Buffer): ZipArchive;

/**
 * The `package` attribute of the <manifest> element, or null.
 * @param buf  The binary AndroidManifest.xml from an APK. Throws when it is not binary XML.
 */
export function readPackageName(buf: Buffer): string | null;

/** @param buf  BundleConfig.pb from the root of an .aab. Throws on a truncated protobuf. */
export function readBundleConfig(buf: Buffer): BundleConfig;

// ---------------------------------------------------------------------------
// Runtime check (--boot)
// ---------------------------------------------------------------------------

/** Thrown when the runtime check cannot run at all (no adb, no device, wrong page size...). */
export class BootSetupError extends Error {}

/** Result of one adb call. */
export interface AdbResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface BootCheckOptions {
  /** Path to an .apk (anything else throws BootSetupError). */
  apk: string;
  /** Default: read from the APK's manifest. */
  packageName?: string;
  /** adb serial. Required when more than one device is connected. */
  device?: string;
  /** How long to watch the app after launch. Default 10. */
  seconds?: number;
  /**
   * Default true: uninstall an existing install first (its data on the device is removed).
   * false keeps it (`adb install -r`); the result may then reflect page-size compat state
   * left over from the previous build.
   */
  uninstall?: boolean;
  /** adb executable. Default: from ANDROID_HOME / ANDROID_SDK_ROOT, else "adb" on PATH. */
  adb?: string;
  /** Replaces running adb (for tests): receives the adb arguments. */
  exec?: (args: string[]) => AdbResult;
  /** Replaces the wait after launch (for tests). */
  sleep?: (ms: number) => unknown;
  /** Progress messages. */
  log?: (message: string) => void;
}

export interface BootResult {
  /** adb serial. */
  device: string;
  /** ro.product.cpu.abi, or null. */
  abi: string | null;
  /** Always 16384: other page sizes throw BootSetupError. */
  pageSize: number;
  packageName: string;
  seconds: number;
  /** The app was still running after `seconds`. */
  alive: boolean;
  /** Android ran the app in 4 KB page-size compatibility mode. */
  compatMode: boolean;
  /** `pageSizeCompat` from `dumpsys package`, or null when absent. */
  pageSizeCompat: number | null;
  /** Log lines from the app's own process that point at a load failure or crash (at most 25). */
  problems: string[];
  /** The app was installed fresh (it was uninstalled first, or was not installed). */
  cleanInstall: boolean;
  /** alive, not in compat mode, and no problems. */
  ok: boolean;
}

/**
 * Install `apk` on a 16 KB device or emulator, launch it, wait, and report whether it is still running.
 * Rejects with BootSetupError when the check cannot run.
 */
export function bootCheck(options: BootCheckOptions): Promise<BootResult>;

/** Read the package name from an APK's manifest; null when it has none. */
export function packageNameFromApk(apk: string): string | null;

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/**
 * Count libraries by status.
 * @param bundle  from an .aab's BundleConfig.pb; pageAlignment "4K" makes `ok` false.
 */
export function summarize(
  libraries: ReadonlyArray<Pick<Library, 'status'>>,
  bundle?: Pick<BundleConfig, 'pageAlignment'> | null,
): Summary;

export interface MarkdownReportInput {
  input: string;
  kind: InputKind;
  libraries: Library[];
  bundle?: BundleConfig;
  /** A bootCheck result, or { error } / { skipped } when the runtime check did not run. */
  boot?: BootResult | { error: string } | { skipped: string };
}

/** Markdown report, for $GITHUB_STEP_SUMMARY or a PR comment. Accepts a check16k result. */
export function markdownReport(report: MarkdownReportInput): string;
