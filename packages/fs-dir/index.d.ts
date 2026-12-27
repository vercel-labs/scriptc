/* Descriptor-relative filesystem calls.
 *
 * A path can be swapped for a link between the check that approved it and the
 * call that uses it, which is why these calls take a descriptor: once a
 * directory is open, every entry is reached relative to it, and no component
 * of the path is resolved again.
 *
 * scriptc builds lower every call here to the runtime. A Node.js process that
 * imports this module gets an error: Node has no openat, and a second
 * implementation would be a different promise than the one a compiled program
 * keeps. This module is internal to scriptc and is not part of its public
 * API. */

/** Opens `path` as a directory without following a link at its own name, and
 *  answers the descriptor. */
export function openDirNoFollow(path: string): number;

/** Opens `name` inside the directory `dir`, relative to the descriptor and
 *  without following a link at the child's name. `flags` takes fs.constants
 *  values, `mode` the creation mode. */
export function openChild(dir: number, name: string, flags: number, mode?: number): number;

/** The names in the directory `dir`. */
export function names(dir: number): string[];

/** The kind of `name` inside `dir`: 1 for a file, 2 for a directory, 3 for a
 *  link, 0 for anything else. */
export function childKind(dir: number, name: string): number;
