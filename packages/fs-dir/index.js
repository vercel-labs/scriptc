/* Descriptor-relative filesystem calls (index.d.ts).
 *
 * scriptc lowers every call to the runtime. Node.js has no openat, so there
 * is no second implementation here: importing the module in a Node.js process
 * fails when the import runs, before any program can call a function that
 * would answer by path and mean something else. */

function unavailable() {
  throw new Error(
    "@scriptc/fs-dir is internal to scriptc: a compiled program lowers these calls to the runtime, and Node.js has no descriptor-relative open",
  );
}

export function openDirNoFollow(path) {
  void path;
  return unavailable();
}

export function openChild(dir, name, flags, mode) {
  void dir;
  void name;
  void flags;
  void mode;
  return unavailable();
}

export function names(dir) {
  void dir;
  return unavailable();
}

export function childKind(dir, name) {
  void dir;
  void name;
  return unavailable();
}
