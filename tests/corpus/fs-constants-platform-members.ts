// fs.constants is built from the target's libc macros, so a name this
// platform lacks reads as undefined although the declarations type every
// name as a number. Presence tests and defaults observe that absence, and
// the members the platform keeps read as their numbers.
import * as fs from "node:fs";
import { constants } from "node:fs";

// Darwin has O_SYMLINK and Windows lacks O_NOFOLLOW and O_NONBLOCK.
console.log(typeof constants.O_SYMLINK, typeof constants.O_NOFOLLOW, typeof constants.O_NONBLOCK);
console.log(constants.O_SYMLINK ?? 0, constants.O_NOFOLLOW ?? 0, constants.O_NONBLOCK ?? 0);
const guarded: number = typeof constants.O_SYMLINK === "number" ? constants.O_SYMLINK : 0;
console.log(guarded);
console.log(constants.O_SYMLINK === undefined, constants.O_NOATIME === undefined);
console.log(constants.O_RDONLY ?? -1, constants.O_APPEND ?? -1, constants.UV_FS_O_FILEMAP ?? -1);

// The read through the module namespace and a binding of it.
const bound = constants.O_SYMLINK;
console.log(bound === undefined, bound ?? 0, typeof bound);
console.log(fs.constants.O_SYMLINK ?? -1, fs.constants.O_NOFOLLOW ?? -1);

// Members the platform keeps stay usable in the flag masks and numeric
// positions programs put them in.
const flags: number = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
console.log(flags, constants.O_TRUNC, constants.S_IRUSR | constants.S_IWUSR);
console.log(String(constants.O_SYMLINK), `${constants.O_NOFOLLOW ?? "absent"}`);
