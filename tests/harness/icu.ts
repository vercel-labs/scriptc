import { execFileSync } from "node:child_process";

/** The ICU major every macOS runtime accepts: scr_intl_icu_system.c opens the
 * host's libicucore, reads u_getVersion, and refuses any other major at the
 * first Intl use ("… is ICU 76.0, and the runtime pack's data is ICU 78"). */
export const REQUIRED_ICU_MAJOR = 78;

/** The ICU major each macOS release ships. macOS 26 and 27 carry ICU 78.1.
 * A release outside this table has not been verified, so its ICU tests skip
 * rather than fail: an older macOS (15 and earlier, the version the CI
 * runners use today) carries an older ICU, and a newer one may carry a newer
 * major the runtime refuses. Extend the table when a release is verified. */
const MACOS_ICU_MAJOR: Readonly<Record<number, number>> = { 26: 78, 27: 78 };

/** The host's macOS major version, memoized, or null when it cannot be read
 * (a non-macOS host, or a container without sw_vers). */
let hostMacosMajor: number | null | undefined;
function macosMajorVersion(): number | null {
  if (hostMacosMajor !== undefined) return hostMacosMajor;
  try {
    const major = Number.parseInt(
      execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim(),
      10,
    );
    hostMacosMajor = Number.isInteger(major) ? major : null;
  } catch {
    hostMacosMajor = null;
  }
  return hostMacosMajor;
}

/** Why this host's runtime pack cannot answer `Intl` over ICU, or null when
 * it can. The reason is the skip note the differential and LLVM lanes print.
 * The linux-x64-gnu pack builds ICU (78.3) into the pack. A macOS pack calls
 * the ICU its release ships and installs the pack's own data over it, which
 * the runtime accepts only when the host's ICU major is 78. */
export function icuUnavailableReason(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  macosMajor: number | null | undefined = undefined,
): string | null {
  if (platform === "linux" && arch === "x64") return null;
  if (platform !== "darwin")
    return `no ${platform}-${arch} runtime pack answers Intl (only linux-x64-gnu and the macOS packs do)`;
  if (arch !== "arm64" && arch !== "x64") return `no darwin-${arch} runtime pack answers Intl`;
  const major = macosMajor === undefined ? macosMajorVersion() : macosMajor;
  if (major === null)
    return "the host's macOS version could not be read, so its ICU major is unknown";
  const icu = MACOS_ICU_MAJOR[major];
  if (icu === undefined) {
    if (major < 26)
      return `macOS ${major} predates the release that ships ICU ${REQUIRED_ICU_MAJOR} (macOS 26); the macOS runtime accepts ICU ${REQUIRED_ICU_MAJOR} only`;
    return `macOS ${major} is newer than the releases this table pins (macOS 26 and 27 ship ICU ${REQUIRED_ICU_MAJOR}); the macOS runtime accepts ICU ${REQUIRED_ICU_MAJOR} only`;
  }
  if (icu !== REQUIRED_ICU_MAJOR)
    return `macOS ${major} ships ICU ${icu}; the macOS runtime accepts ICU ${REQUIRED_ICU_MAJOR} only`;
  return null;
}

export function icuAvailable(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  macosMajor?: number | null,
): boolean {
  return icuUnavailableReason(platform, arch, macosMajor) === null;
}
