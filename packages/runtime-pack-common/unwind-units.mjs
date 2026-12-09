/** Runtime units whose code is deliberately unwound through on the host.
 *
 * The exception ABI's unwinder walks the frames between a throw and its
 * handler; the Node-island diagnostic report's libc backtrace() walks the
 * island's frames, including the C units that switch to Node's stack. Their
 * release and speed objects keep .eh_frame even where the rest of the
 * runtime drops it, so a backtrace or an unwind never stops at a runtime
 * frame that has no description.
 *
 * Every other runtime unit is internal: the program object's own unwind
 * table describes the frames an Error's stack reports, and the runtime
 * frames below them are not part of a program-visible stack.
 */
export const UNWIND_TABLE_SOURCES = new Set([
  "scr_unwind.c",
  "scr_node_island.c",
  "scr_node_island_handle.c",
  "scr_node_island_export.c",
  "scr_node_island_boot.c",
  "scr_node_island_gc.c",
  "scr_node_island_events.c",
  "scr_node_island_stdio.c",
  "scr_node_island_abort.c",
  "scr_node_island_child.c",
]);

/** Whether a runtime source's object keeps its unwind table. */
export function keepsUnwindTable(source) {
  return UNWIND_TABLE_SOURCES.has(source);
}

/** Whether an installed pack object's path names a unit that keeps its
 * table: `release/runtime/<variant>/scr_unwind.o`. */
export function objectKeepsUnwindTable(relativePath) {
  const base = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return keepsUnwindTable(base.replace(/\.o$/, ".c"));
}

/** Whether a pack target drops release/speed runtime unwind tables. Only
 * x86-64 ELF does: the custom unwinder there walks past a frame without an
 * FDE, while libgcc's forced unwind on other architectures needs one on
 * every frame between a throw and its handler. Mach-O and COFF keep their
 * tables for their own unwinder formats. */
export function packStripsUnwindTables(target) {
  return (
    target !== null &&
    target !== undefined &&
    target.object_format === "elf" &&
    target.architecture === "x64"
  );
}
