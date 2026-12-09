/* The declared shape of every IR record and `kind` union, generated into
 * schema.generated.ts from ir.ts. The external IR validator walks an input
 * module against this table before any semantic pass reads it: every field
 * the module's types declare, every `kind` the unions declare, and every
 * value domain a literal union declares. A field or kind outside the table
 * is refused by path, so a misspelled or unimplemented field never becomes
 * a default.
 *
 * The table is generated beside the codec so a change to ir.ts updates
 * both, and the validator needs no per-node code of its own. */

/** A value a field or array element may hold. `u`/`n` record that the
 * declaration allows undefined (an optional field) or null. `e` lists the
 * literal values a string or number union declares. `r` names another
 * entry in the table. */
export type IrSchemaValue =
  | {
      readonly k: "string" | "number" | "boolean";
      readonly e?: readonly (string | number)[];
      readonly u?: true;
      readonly n?: true;
    }
  | { readonly r: string; readonly u?: true; readonly n?: true };

/** One declared field: its name, whether it is optional, and its value. */
export interface IrSchemaField {
  readonly n: string;
  readonly o?: true;
  readonly d: IrSchemaValue;
}

export type IrSchemaNode =
  /** An object record with exactly these fields. */
  | { readonly t: "object"; readonly f: readonly IrSchemaField[] }
  /** An array of the descriptor's values. */
  | { readonly t: "array"; readonly i: IrSchemaValue }
  /** A union told apart by `kind`; `m` maps each kind to its fields. */
  | {
      readonly t: "kinds";
      readonly m: readonly {
        readonly k: string;
        readonly f: readonly IrSchemaField[];
      }[];
    }
  /** An untagged union; an arm validates when its test matches the value's
   * JavaScript type, or exists and is not null. */
  | {
      readonly t: "arms";
      readonly a: readonly { readonly t: string; readonly d: IrSchemaValue }[];
    };

export type IrSchemaTable = Readonly<Record<string, IrSchemaNode>>;
