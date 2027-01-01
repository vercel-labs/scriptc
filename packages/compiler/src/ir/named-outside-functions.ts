/* The bindings a module names outside its function bodies.
 *
 * An analysis that looks for a binding's uses in the function bodies alone
 * misses the class metadata (`baseValueGlobal`, `symbolFields`) and the
 * verified contract tables, which name bindings the walk never visits. The
 * passes that drop a binding ask this question once per candidate, and
 * answering it from the module's metadata made each of them rescan every
 * class and every contract entry for every candidate: a program with many
 * module constants of the same shape read its whole class metadata for each
 * of them. This reads that metadata once, for the ids the caller asks about.
 */
import type { IrModule } from "./ir.js";

/** Those of `ids` that `mod`'s class metadata or verified contracts name.
 * `mod` is read once, so a caller can ask about every candidate binding at
 * the same cost as one. */
export function namedOutsideFunctions(mod: IrModule, ids: ReadonlySet<string>): Set<string> {
  const named = new Set<string>();
  if (ids.size === 0) return named;
  for (const cls of mod.classes ?? []) {
    if (cls.baseValueGlobal !== undefined && ids.has(cls.baseValueGlobal))
      named.add(cls.baseValueGlobal);
    for (const field of cls.symbolFields ?? [])
      if ("globalId" in field && ids.has(field.globalId)) named.add(field.globalId);
  }
  const contracts = mod.contracts;
  for (const id of contracts?.immortalGlobals ?? []) if (ids.has(id)) named.add(id);
  // The int32 tables name a binding after a NUL separator: int32Locals holds
  // `${function}\0${localId}` for a local and `\0${globalId}` for a module
  // global, and int32Elements holds those two as `l:${function}\0${localId}`
  // and `g:${globalId}`, beside its `f:`, `s:` and `r:` entries (int32-arrays.ts
  // int32ArraySlot; the shapes are documented on IrContracts in ir.ts). An id
  // is named when those characters follow a NUL, which is the substring test
  // the passes made before this file existed. The walk below follows the
  // entry through the candidate ids' trie and adds each id that ends on the
  // way, so a character no candidate continues ends the entry's walk rather
  // than paying for every prefix of it.
  let trie: IdTrie | undefined;
  for (const table of [contracts?.int32Locals, contracts?.int32Elements])
    if (table !== undefined) {
      trie ??= idTrie(ids);
      for (const entry of table) namedAfterNul(entry, trie, named);
    }
  return named;
}

/** The candidate ids by character code, so a walk stops at the first
 * character no candidate continues. */
interface IdTrie {
  next: Map<number, IdTrie>;
  /** The id that ends here. */
  id: string | null;
}

function idTrie(ids: ReadonlySet<string>): IdTrie {
  const root: IdTrie = { next: new Map(), id: null };
  for (const id of ids) {
    if (id.length === 0) continue;
    let node = root;
    for (let at = 0; at < id.length; at++) {
      const code = id.charCodeAt(at);
      let child = node.next.get(code);
      if (child === undefined) {
        child = { next: new Map(), id: null };
        node.next.set(code, child);
      }
      node = child;
    }
    node.id = id;
  }
  return root;
}

/** Adds to `named` the ids one table entry names after its NUL separators. */
function namedAfterNul(entry: string, trie: IdTrie, named: Set<string>): void {
  for (let at = entry.indexOf("\0"); at >= 0; at = entry.indexOf("\0", at + 1)) {
    let node = trie;
    for (let cursor = at + 1; cursor < entry.length; cursor++) {
      const child = node.next.get(entry.charCodeAt(cursor));
      if (child === undefined) break;
      node = child;
      if (node.id !== null) named.add(node.id);
    }
  }
}
