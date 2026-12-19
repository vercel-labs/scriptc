// Host-loop teardown fixture for the WASI lane: a callback-style rename and an
// fs/promises rename are queued, the session shuts down before the pump runs
// them, and the next session must not run either. The completion goes through
// the host's report callback, which survives the module's own reset, so a
// callback the old session left behind is visible from the host. No directory
// is preopened: the syscalls themselves may fail, but their callbacks are what
// must not run.
import { rename as renameCallback } from "node:fs";
import { rename } from "node:fs/promises";

declare function report(code: number): void;

export function queue(): void {
  renameCallback("/scriptc-drop/one", "/scriptc-drop/two", () => {
    report(1);
  });
  void rename("/scriptc-drop/three", "/scriptc-drop/four").then(
    () => {
      report(2);
    },
    () => {
      report(3);
    },
  );
}
