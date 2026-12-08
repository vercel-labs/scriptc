/* UnorderedMap (@scriptc/experimental): a Map<K extends number, V> whose
 * entries scriptc keeps in scr_umap's flat open-addressing table (16-byte
 * { integer key, value } slots) instead of ScrMap's insertion-ordered dict.
 * The type maps to the IR map kind with `unordered: true` (type-mapper.ts),
 * so the ordinary Map method lowering serves `get`/`set`/`has`/`delete`/
 * `clear` and the `size` property; anything that would observe insertion
 * order — forEach, keys/values/entries, for-of, spread, iterator adapters,
 * clone/valueSet/union — and any escape into a checked-dynamic value is
 * refused with SC1090. Keys are lowered as int64 by the backend and every
 * key expression must be provably an exact integer (SC7011, contracts).
 *
 * Only the empty constructor is supported: the flat table has no seed pass. */
import * as ts from "../ts7/adapter.js";
import { experimentalImportOf } from "../experimental-import.js";
import { InternalCompilerError } from "../../errors.js";
import type { IrExpr, IrType } from "../../ir/ir.js";
import { locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";

/** The members the flat table serves. `size` is a property, lowered by the
 * Map property path. */
export const UNORDERED_MAP_METHODS: ReadonlySet<string> = new Set([
  "get",
  "set",
  "has",
  "delete",
  "clear",
]);

/** `new UnorderedMap<K, V>()`. */
export function lowerUnorderedMapNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  if (!ts.isIdentifier(expr.expression)) return null;
  if (experimentalImportOf(lowerer.program, expr.expression) !== "UnorderedMap") return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.length !== 0)
    lowerer.noLowering(
      `new UnorderedMap with ${args.length} arguments`,
      expr,
      "construct an empty map with new UnorderedMap<K, V>()",
    );
  lowerer.usesUnorderedMaps = true;
  const type = lowerer.mapTypeOf(lowerer.typeOf(expr));
  if (type?.kind !== "map" || type.unordered !== true)
    lowerer.noLowering(
      "new UnorderedMap without a mapped type",
      expr,
      "write the type arguments: new UnorderedMap<number, V>()",
    );
  return { kind: "mapNew", type: type as IrType, loc: locOf(expr) };
}

/** Refuse a member that would observe insertion order or expose the
 * entries (SC1090). The caller has already decided the receiver is an
 * UnorderedMap. */
export function refuseUnorderedMapMember(lowerer: Lowerer, node: ts.Node, member: string): never {
  lowerer.unsupported(
    "SC1090",
    node,
    `'${member}' on an UnorderedMap`,
    "only get, set, has, delete, clear and size are supported: the table is unordered",
  );
  throw new InternalCompilerError("unreachable: unsupported() throws");
}
