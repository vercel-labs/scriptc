// fs.watch's typed surface: the listener receives the event type and the
// entry name (utf8, Node's default encoding), close() ends the watch, and the
// 'close' event follows it. Only the written entry is reported: a macOS
// FSEvents stream can replay the directory's own creation as a root change
// ("rename" with the directory's basename) just after the watch starts.
import { mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-watch-typed-"));
const w = watch(dir, (eventType: string, filename: string | null) => {
  if (filename !== "a.txt") return;
  console.log("change", eventType, typeof filename, filename);
  w.close();
});
w.on("close", () => {
  console.log("closed");
  rmSync(dir, { recursive: true });
});
setTimeout(() => writeFileSync(join(dir, "a.txt"), "x"), 50);
