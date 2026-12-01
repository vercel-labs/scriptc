// fs.watch's typed surface: the listener receives the event type and the
// entry name (utf8, Node's default encoding), close() ends the watch, and the
// 'close' event follows it.
import { mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-watch-typed-"));
const w = watch(dir, (eventType: string, filename: string | null) => {
  console.log("change", eventType, typeof filename, filename);
  w.close();
});
w.on("close", () => {
  console.log("closed");
  rmSync(dir, { recursive: true });
});
setTimeout(() => writeFileSync(join(dir, "a.txt"), "x"), 50);
