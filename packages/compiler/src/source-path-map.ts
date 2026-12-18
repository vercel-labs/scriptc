/* The emitted name of a source file under a library profile's
 * `file_prefix_map`. It is a plain record rather than a callback: the
 * compiler's own build holds an LlEmitter while it lowers itself, and a
 * function-typed field on that class made the emitter a dynamic value there
 * (the self-compile budget's neverDynamicClasses). Debug info, stack frames
 * and conversion traces use the mapping; diagnostics keep the path scriptc
 * read. */

/** `file_prefix_map` entries: folders and the prefixes that replace them. */
export interface SourcePathMap {
  readonly filePrefixMap: readonly { readonly folder: string; readonly prefix: string }[];
}

/** One separator and drive-letter case for folder comparison. */
function matchPathName(path: string): string {
  const slashes = path.replaceAll("\\", "/");
  return /^[A-Za-z]:/.test(slashes) ? `${slashes[0]!.toLowerCase()}${slashes.slice(1)}` : slashes;
}

/** The name a library build emits for a source file, through the profile's
 * `file_prefix_map`; the read path when no folder holds it. Folders compare
 * with one separator and drive-letter case (matchPathName), and the emitted
 * name keeps the mapped prefix's own separator form (backslashes for a
 * Windows prefix). */
export function emittedSourcePath(map: SourcePathMap, file: string): string {
  if (map.filePrefixMap.length === 0) return file;
  const fileKey = matchPathName(file);
  for (const { folder, prefix } of map.filePrefixMap) {
    const folderKey = matchPathName(folder);
    if (fileKey === folderKey) return prefix;
    const withSep = folderKey.endsWith("/") ? folderKey : `${folderKey}/`;
    if (!fileKey.startsWith(withSep)) continue;
    const remainder = fileKey.slice(withSep.length);
    const backslash = prefix.includes("\\") && !prefix.includes("/");
    const base = prefix.endsWith("/") || prefix.endsWith("\\") ? prefix.slice(0, -1) : prefix;
    return `${base}${backslash ? "\\" : "/"}${backslash ? remainder.split("/").join("\\") : remainder}`;
  }
  return file;
}
