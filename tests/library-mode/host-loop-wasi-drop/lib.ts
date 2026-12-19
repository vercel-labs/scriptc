// Host-loop teardown fixture for the WASI lane: a callback-style rename and an
// fs/promises rename are queued, the session shuts down before the pump runs
// them, and the next session must not run either. No directory is preopened,
// so the syscalls themselves may fail; the callbacks are what must not run.
import { rename as renameCallback } from "node:fs";
import { rename } from "node:fs/promises";

let ran = 0;

export function queue(): void {
  renameCallback("/scriptc-drop/one", "/scriptc-drop/two", () => {
    ran += 1;
  });
  void rename("/scriptc-drop/three", "/scriptc-drop/four").then(
    () => {
      ran += 1;
    },
    () => {
      ran += 1;
    },
  );
}

export function ranCount(): number {
  return ran;
}
