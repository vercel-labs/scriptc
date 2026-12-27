/** Whether this host's runtime pack can answer `Intl` over ICU: the number,
 * date and list formatters, the segmenter, and the locale forms the corpus's
 * `// @requires-icu` programs and the npm-static pilots exercise. The
 * linux-x64-gnu and macOS packs build the pinned ICU 78.3 release into the
 * pack, so the host's own ICU — its version or its major — does not matter:
 * the macOS packs run on every macOS release, including ones whose system ICU
 * is older. Every other pack keeps the compiler's SC3002 refusal, and the
 * tests that need ICU skip there with the reason. */
export function icuUnavailableReason(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform === "linux" && arch === "x64") return null;
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) return null;
  return `no ${platform}-${arch} runtime pack answers Intl (only linux-x64-gnu and the macOS packs do)`;
}

export function icuAvailable(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  return icuUnavailableReason(platform, arch) === null;
}
