/* The sites where an instance of a class becomes a dynamic value: the
 * crossing that makes the class's property bag and dynamic dispatch
 * necessary.
 *
 * A dynamic value has no static type, so every class instance that reaches
 * one needs a second, keyed representation (class-dynamic-dispatch.ts). The
 * dynamic-tier reports name the functions that cost creates; this module
 * names the source site that caused it, so a user can find the `any`,
 * `unknown` or interface-typed boundary to type.
 *
 * The sites are the `dynFrom` expressions of the finished module
 * (dynamic-class-report.ts finds them). A crossing that is a call argument
 * also names the parameter that received the instance (`sink: Sink`). */
import { relative } from "node:path";
import type { IrFunction, SrcLoc } from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import { dynamicClassSites } from "./dynamic-class-report.js";
import type { Lowerer } from "./lowerer.js";

/** The parameter an instance was handed to at a crossing. */
export interface ClassCrossingParameter {
  name: string;
  /** The declared type, as TypeScript spells it (`any`, `unknown`, `Sink`). */
  type: string;
}

export interface ClassCrossing {
  /** The class's name in the IR. */
  className: string;
  /** The class's declared name. */
  name: string;
  loc: SrcLoc;
  /** `file:line`, relative to the entry's directory. */
  where: string;
  /** The crossing hands the class to untyped code as a function parameter
   * (a callback checked into a signature that accepts the class), rather
   * than handing it to untyped code as a value. */
  callback?: boolean;
  parameter?: ClassCrossingParameter;
}

/** Every place the finished module makes an instance of a class a dynamic
 * value, in source order (by the file's place in the module order, then
 * position). */
export function classCrossings(
  lowerer: Lowerer,
  functions: readonly IrFunction[],
  root: string,
): ClassCrossing[] {
  const sites = dynamicClassSites(functions, {
    // Every class, not only the watched ones: a crossing names the class it
    // makes dynamic. A class with no declaration in this program keeps its
    // IR name.
    watched: (className) =>
      lowerer.classes.get(className)?.decl?.name?.text ?? className.replace(/^%+/, ""),
    recordParts: (shapeId) => {
      const shape = lowerer.shapes.get(shapeId);
      if (shape === undefined) return [];
      const parts = shape.fields.map((field) => field.type);
      if (shape.indexValue !== undefined) parts.push(shape.indexValue);
      return parts;
    },
    unionArms: (unionId) => lowerer.unions.get(unionId)?.arms ?? [],
    fmt: (type) => lowerer.fmt(type),
  });
  const seen = new Set<string>();
  const crossings: ClassCrossing[] = [];
  for (const site of sites) {
    // `dynamic` is a value becoming dynamic; `argument` is an untyped
    // callback checked into a signature that accepts the class, so the
    // callback receives its instances as dynamic values. Both are crossings
    // a user can fix. `cast` is a consequence of a value already dynamic.
    if ((site.kind !== "dynamic" && site.kind !== "argument") || site.loc === undefined) continue;
    const key = `${site.class}\0${site.loc.file}\0${site.loc.start}\0${site.loc.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    crossings.push({
      className: site.class,
      name: site.name,
      loc: site.loc,
      where: whereOf(lowerer, site.loc, root),
      ...(site.kind === "argument" ? { callback: true } : parameterOf(lowerer, site.loc)),
    });
  }
  const fileOrder = new Map(lowerer.moduleOrder.map((file, index) => [file.fileName, index]));
  crossings.sort(
    (a, b) =>
      (fileOrder.get(a.loc.file) ?? lowerer.moduleOrder.length) -
        (fileOrder.get(b.loc.file) ?? lowerer.moduleOrder.length) ||
      (a.loc.file < b.loc.file ? -1 : a.loc.file > b.loc.file ? 1 : 0) ||
      a.loc.start - b.loc.start,
  );
  return crossings;
}

/** `file:line`, relative to the entry's directory. */
function whereOf(lowerer: Lowerer, loc: SrcLoc, root: string): string {
  const sf = lowerer.program.getSourceFile(loc.file);
  const line = sf === undefined ? 0 : ts.getLineAndCharacterOfPosition(sf, loc.start).line + 1;
  return `${relative(root, loc.file) || loc.file}:${line}`;
}

/** The parameter the crossing's value is passed to, when it is a call or
 * `new` argument. A crossing in an assignment or a return has none. */
function parameterOf(lowerer: Lowerer, loc: SrcLoc): { parameter?: ClassCrossingParameter } {
  const node = lowerer.nodeAtLoc(loc);
  if (node === null) return {};
  // The crossing may itself be a call (`untyped(makeBox())`) or a `new`
  // (`untyped(new Box())`) whose node is the argument. Walk outward and ask
  // each enclosing call whether the crossing is exactly one of its
  // arguments; the argument's own call is not the receiver of the instance.
  for (let current: ts.Node | undefined = node; current !== undefined;) {
    const parent: ts.Node | undefined = current.parent;
    if (parent === undefined) break;
    if (!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) {
      current = parent;
      continue;
    }
    const args = (parent as ts.CallExpression).arguments?.nodes ?? [];
    // Only the argument itself is the crossing. A conversion inside a larger
    // argument (a template literal, an operator) is not: the callee sees the
    // larger value, so naming one of the callee's parameters would be wrong.
    const index = args.findIndex(
      (arg) => ts.tokenStartOfNode(arg) === loc.start && arg.end === loc.end,
    );
    if (index < 0) {
      current = parent;
      continue;
    }
    return parameterAt(lowerer, parent as ts.CallExpression, index);
  }
  return {};
}

/** The declared parameter at `index` of `call`'s resolved signature. */
function parameterAt(
  lowerer: Lowerer,
  call: ts.CallExpression,
  index: number,
): { parameter?: ClassCrossingParameter } {
  const signature = safely(() => lowerer.checker.getResolvedSignature(call));
  const symbols = signature?.getParameters() ?? [];
  const symbol = symbols.length === 0 ? undefined : symbols[Math.min(index, symbols.length - 1)];
  if (symbol === undefined) return { parameter: { name: "", type: "any" } };
  const type = safely(() => lowerer.checker.getTypeOfSymbol(symbol));
  const spelled = type === undefined ? "any" : safely(() => lowerer.checker.typeToString(type));
  const text = spelled ?? "any";
  const decl = symbol.declarations?.[0];
  const name =
    decl !== undefined && ts.isParameter(decl) && ts.isIdentifier(decl.name) ? decl.name.text : "";
  return {
    parameter: { name, type: text.length > 48 ? `${text.slice(0, 45)}...` : text },
  };
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
