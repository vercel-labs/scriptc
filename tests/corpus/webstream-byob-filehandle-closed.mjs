// FileHandle byte streams: a BYOB read after EOF answers an empty view, and
// the stream releases only storage it took. Both destinations stay reachable
// to the end of the program.
import { open } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "scriptc-fs-byob-"));
const path = join(dir, "data");
const handle = await open(path, "w+");
const stream = handle.readableWebStream({ type: "bytes", autoClose: false });
const reader = stream.getReader({ mode: "byob" });
const first = new Uint8Array(8);
const second = new Uint8Array(8);
globalThis.keep = [first, second];
const result = await reader.read(first);
const reread = await reader.read(second);
console.log("file", result.done, reread.done);
await handle.close();
await rm(dir, { recursive: true, force: true });
