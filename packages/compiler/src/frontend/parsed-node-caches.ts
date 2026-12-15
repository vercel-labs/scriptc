/** Strong caches keyed by immutable parsed nodes.
 *
 * A statement or source file never changes after parsing, so one answer per
 * node serves every caller; the maps are emptied when the owning program
 * snapshot is disposed (ProgramAnalysis.clear), which bounds them to one
 * program's lifetime. Strong maps keep the compiled compiler free of weak
 * keys (compiler-weak-collections.test.ts). */
export const parsedNodeCaches = {
  /** CommonJS export-statement classification (program.ts). */
  cjsExportAssignments: new Map<object, unknown>(),
  /** Per-file export-table positions (program.ts). */
  cjsExportTableFacts: new Map<object, unknown>(),
  /** Per-file runtime export tables by exported name (tsc-codes.ts). */
  runtimeExportTables: new Map<object, unknown>(),
  /** Per-file identifier uses for built-in member reachability
   * (lowering/builtin-member-readers.ts). */
  builtinIdentifierUses: new Map<object, unknown>(),
};

export function clearParsedNodeCaches(): void {
  parsedNodeCaches.cjsExportAssignments.clear();
  parsedNodeCaches.cjsExportTableFacts.clear();
  parsedNodeCaches.runtimeExportTables.clear();
  parsedNodeCaches.builtinIdentifierUses.clear();
}
