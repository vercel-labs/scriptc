/** Whether this machine's runtime pack can answer `Intl` over ICU: the
 * number, date and list formatters, the segmenter, and the locale forms the
 * corpus's `// @requires-icu` programs and the npm-static pilots exercise.
 * The linux-x64-gnu pack builds ICU (ICU 78.3) into the pack; the macOS packs
 * (arm64 and x64) call the ICU 78 macOS ships and install the pack's own data
 * file over it, so their output matches Node's. Every other pack keeps
 * the compiler's SC3002 refusal — Windows' system ICU is an older release than
 * Node's — and the tests that need it skip where it is absent instead of
 * failing on the documented limitation. */
export function icuAvailable(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): boolean {
  return (
    (platform === "linux" && arch === "x64") ||
    (platform === "darwin" && (arch === "arm64" || arch === "x64"))
  );
}
