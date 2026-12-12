import { F64, type IrExpr, type IrModule, type IrStmt } from "./ir.js";
import { transformStmtList } from "./traverse.js";

// `>>>` is a ToUint32 (0..2^32-1), not an int32: its result converts.
const BITWISE = new Set<string>(["|", "&", "^", "<<", ">>"]);

/** A value the Int32 slot can store without converting: an integer literal
 * inside the signed 32-bit range, or a bitwise result (already ToInt32). */
function provenInt32(value: IrExpr): boolean {
  if (value.kind === "numLit")
    return (
      Number.isSafeInteger(value.value) &&
      !Object.is(value.value, -0) &&
      value.value >= -2147483648 &&
      value.value <= 2147483647
    );
  return value.kind === "bin" && value.type.kind === "f64" && BITWISE.has(value.op);
}

/** `x | 0`: the ToInt32 conversion an Int32 member applies on store. */
function toInt32(value: IrExpr): IrExpr {
  return {
    kind: "bin",
    op: "|",
    left: value,
    right: { kind: "numLit", value: 0, type: F64, loc: value.loc },
    type: F64,
    loc: value.loc,
  };
}

/** Convert every store to an Int32-contracted object-type member with
 * ToInt32, so the member holds an int32 whatever number is stored. Keys are
 * `s:<shapeId>\0<field>` (contract-types.ts). No store needs a check: the
 * conversion is the contract. */
export function convertInt32MemberStores(mod: IrModule, members: readonly string[]): IrModule {
  if (members.length === 0) return mod;
  const keys = new Set(members);
  let changed = false;
  const wrap = (shapeId: string, field: string, value: IrExpr): IrExpr => {
    if (!keys.has(`s:${shapeId}\0${field}`) || provenInt32(value)) return value;
    changed = true;
    return toInt32(value);
  };
  const functions = mod.functions.map((fn) => {
    const body = transformStmtList(fn.body, {
      stmt: (s: IrStmt): IrStmt => {
        if (s.kind !== "recordSet") return s;
        const value = wrap(s.shapeId, s.field, s.value);
        return value === s.value ? s : { ...s, value };
      },
      expr: (e: IrExpr): IrExpr => {
        // `{ ...source, field: value }`: the overrides replace cloned slots
        // and must take the member's conversion. The cloned values come
        // from a same-shape source, whose own stores converted already.
        if (e.kind === "recordClone" && e.type.kind === "record") {
          let touched = false;
          const overrides = e.overrides.map((override) => {
            const value = wrap(
              e.type.kind === "record" ? e.type.shapeId : "",
              override.name,
              override.value,
            );
            if (value === override.value) return override;
            touched = true;
            return { ...override, value };
          });
          return touched ? { ...e, overrides } : e;
        }
        if (e.kind !== "recordLit" || e.type.kind !== "record") return e;
        let touched = false;
        const fields = e.fields.map((field) => {
          const value = wrap(
            e.type.kind === "record" ? e.type.shapeId : "",
            field.name,
            field.value,
          );
          if (value === field.value) return field;
          touched = true;
          return { ...field, value };
        });
        return touched ? { ...e, fields } : e;
      },
    });
    return body === fn.body ? fn : { ...fn, body };
  });
  return changed ? { ...mod, functions } : mod;
}
