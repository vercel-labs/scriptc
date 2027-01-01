import { dynUndefinedExpr, varRef } from "../../ir/build.js";
import * as ts from "../ts7/adapter.js";
import { BOOL, DYN, STRING, type IrExpr, type IrLocal, type IrStmt } from "../../ir/ir.js";
import { locOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";
import { classMemberNameOf, classValueRef, type ClassInfo } from "./lower-classes.js";
import { classPrototypeData } from "./class-prototypes.js";

export function hasRuntimeStatics(info: ClassInfo): boolean {
  for (let current: ClassInfo | null = info; current; current = current.base) {
    if (current.runtimeStatics !== undefined) return true;
  }
  return false;
}

/** Whether the class value's property table defines the static `name`: the
 * members a class that keeps its statics in the table declares there. A
 * class whose table holds only a `Symbol.hasInstance` hook keeps its other
 * statics in module storage, so those keep their own lowering. A computed
 * name defines the key it folds to (`static ['m']` defines `m`, overriding
 * an inherited static); a name keyed at run time defines no key a source
 * name reads. */
export function runtimeStaticDefines(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  for (let current: ClassInfo | null = info; current; current = current.base) {
    for (const member of current.runtimeStatics ?? []) {
      const memberName = (member as { name?: ts.PropertyName }).name;
      if (memberName === undefined) continue;
      if (classMemberNameOf(lowerer, memberName) === name) return true;
    }
  }
  return false;
}

/** Constructor descriptors preserve inherited getter receivers and static
 * initialization order. Factory evaluations additionally own independent
 * fields and closures when the same factory is called repeatedly.
 *
 * `binding` is the local that holds the class under its own name (a
 * function-local class declaration's binding, or the inner name of a
 * function-local class expression whose body names itself), declared
 * without a value. It is assigned before any static member is defined, so
 * static initializers and methods read the class through it. */
export function initializeRuntimeStatics(
  lowerer: Lowerer,
  info: ClassInfo,
  value: IrExpr,
  binding?: IrLocal,
): IrExpr {
  if (!info.runtimeStatics && !info.runtimePrototypeMembers) {
    if (!binding) return value;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "assign", localId: binding.id, value, loc: value.loc }],
      result: varRef(binding.id, binding.type, value.loc),
      type: binding.type,
      loc: value.loc,
    };
  }
  const loc = value.loc;
  const local = lowerer.declareHiddenLocal("%staticClass", value.type);
  const receiver = varRef(local.id, value.type, loc);
  const boxed = lowerer.coerceToExpected(receiver, DYN);
  const base =
    !info.localClass && info.base && !info.def.baseValueGlobal
      ? lowerer.coerceToExpected(classValueRef(lowerer, info.base, info.decl!), DYN)
      : dynUndefinedExpr(loc);
  const statements: IrStmt[] = [
    { kind: "varDecl", localId: local.id, init: value, loc },
    ...(binding
      ? [
          {
            kind: "assign" as const,
            localId: binding.id,
            value: lowerer.coerceToExpected(receiver, binding.type),
            loc,
          },
        ]
      : []),
    {
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "dyn.classInherit", args: [boxed, base], type: DYN, loc },
      loc,
    },
  ];
  const previousThis = lowerer.ctx.thisLocal;
  try {
    const members = [...(info.runtimeStatics ?? []), ...(info.runtimePrototypeMembers ?? [])];
    const computedKeys = new Map<ts.ClassElement, IrExpr>();
    for (const member of members) {
      if (!member.name || !ts.isComputedPropertyName(member.name)) continue;
      const key = lowerer.declareHiddenLocal("%staticKey", DYN);
      statements.push({
        kind: "varDecl",
        localId: key.id,
        init: {
          kind: "libCall",
          fn: "dyn.propertyKey",
          args: [lowerer.lowerExprExpecting(member.name.expression, DYN)],
          type: DYN,
          loc: locOf(member.name),
        },
        loc: locOf(member.name),
      });
      computedKeys.set(member, varRef(key.id, DYN, locOf(member.name)));
    }
    // Methods and accessors exist before any static initializer executes.
    const definitions = members.filter(
      (member) => ts.isMethodDeclaration(member) || ts.isAccessor(member),
    );
    const initializers = members.filter(
      (member) => !ts.isMethodDeclaration(member) && !ts.isAccessor(member),
    );
    const defineMember = (member: (typeof members)[number]): void => {
      if (ts.isClassStaticBlockDeclaration(member)) {
        statements.push(...lowerer.lowerStmts(member.body.statements.nodes));
        return;
      }
      if (!member.name) return;
      const memberLoc = locOf(member);
      // A private static field: its native global, assigned in order.
      if (ts.isPrivateIdentifier(member.name)) {
        const name = member.name.text;
        const field = info.staticFields.find((candidate) => candidate.name === name);
        if (!ts.isPropertyDeclaration(member) || !field) {
          lowerer.unsupported("SC1090", member, "private static fields without an initializer");
        }
        statements.push({
          kind: "assign",
          localId: field.globalId,
          value: lowerer.lowerExprExpecting(member.initializer!, field.type),
          loc: memberLoc,
        });
        return;
      }
      const key: IrExpr = ts.isComputedPropertyName(member.name)
        ? computedKeys.get(member)!
        : lowerer.coerceToExpected(
            {
              kind: "strLit",
              value: ts.isNumericLiteral(member.name)
                ? String(Number(member.name.text))
                : member.name.text!,
              type: STRING,
              loc: memberLoc,
            },
            DYN,
          );
      const fields: { key: string; value: IrExpr }[] = [
        {
          key: "configurable",
          value: lowerer.coerceToExpected(
            { kind: "boolLit", value: true, type: BOOL, loc: memberLoc },
            DYN,
          ),
        },
        {
          key: "enumerable",
          value: lowerer.coerceToExpected(
            {
              kind: "boolLit",
              value: ts.isPropertyDeclaration(member),
              type: BOOL,
              loc: memberLoc,
            },
            DYN,
          ),
        },
      ];
      if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
        fields.push({
          key: ts.isGetAccessorDeclaration(member) ? "get" : "set",
          value: lowerer.coerceToExpected(lowerer.lowerLambda(member, true), DYN),
        });
      } else if (ts.isMethodDeclaration(member) || ts.isPropertyDeclaration(member)) {
        fields.push({
          key: "writable",
          value: lowerer.coerceToExpected(
            { kind: "boolLit", value: true, type: BOOL, loc: memberLoc },
            DYN,
          ),
        });
        fields.push({
          key: "value",
          value: ts.isMethodDeclaration(member)
            ? lowerer.coerceToExpected(lowerer.lowerLambda(member, true), DYN)
            : member.initializer
              ? lowerer.lowerExprExpecting(member.initializer, DYN)
              : dynUndefinedExpr(memberLoc),
        });
      }
      const target = info.runtimePrototypeMembers?.includes(member)
        ? classPrototypeData(lowerer, info, memberLoc, receiver)!
        : boxed;
      statements.push({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.defineProperty",
          args: [
            target,
            key,
            {
              kind: "dynObjLit",
              fields: fields.map((field) => ({
                key: { kind: "strLit", value: field.key, type: STRING, loc: memberLoc },
                value: field.value,
              })),
              type: DYN,
              loc: memberLoc,
            },
          ],
          type: DYN,
          loc: memberLoc,
        },
        loc: memberLoc,
      });
    };
    // A method or accessor reads `this` from its call, not from this class:
    // an inherited static method then answers for the class it was called on,
    // as Node's does, so a subclass's own static field is what the body reads.
    // No lexical receiver is handed in at all (`null`): a class made inside a
    // function is lowered there, and the enclosing method's `this` is the
    // factory instance, never a receiver of the static method. A field
    // initializer, an arrow field's included, runs in the class's own context
    // and keeps the class value as its `this`.
    for (const member of definitions) {
      lowerer.ctx.thisLocal = null;
      defineMember(member);
    }
    lowerer.ctx.thisLocal = local;
    for (const member of initializers) defineMember(member);
  } finally {
    lowerer.ctx.thisLocal = previousThis;
  }
  return { kind: "seqExpr", stmts: statements, result: receiver, type: receiver.type, loc };
}

/** Whether reflection can replace or add the static `name` on the class
 * object `info` reads through: some class from `info` up to the collected
 * declarer (inclusive) keeps a live table because reflection mutates it
 * (`reflectiveStatics`, lower-classes definedThroughReflection). A call or
 * read must then ask the class value's table, which resolves the name
 * through the same chain Node does. */
export function reflectiveStaticPath(info: ClassInfo, declarer: ClassInfo | null): boolean {
  for (let current: ClassInfo | null = info; current; current = current.base) {
    if (current.reflectiveStatics) return true;
    if (current === declarer) break;
  }
  return false;
}

/** The classes that hold a reflective class in their subtree: the reflective
 * class itself, every base above it, and every generic family those belong
 * to — exactly the classes `isSubclassOf` would answer yes for. Built once per
 * lowering pass by walking up from each reflective class, so a read or call
 * answers with one set lookup instead of a walk of the whole class graph per
 * question, which made a program of N reflective subclasses and N reads cost
 * N² walks. Empty in a program that reflects on no class's statics. */
function reflectiveSubclassOwners(lowerer: Lowerer): ReadonlySet<string> {
  if (lowerer.reflectiveStaticSubtree !== null) return lowerer.reflectiveStaticSubtree;
  const names = new Set<string>();
  for (const [name, info] of lowerer.classes) {
    if (!info.reflectiveStatics) continue;
    for (
      let current: ClassInfo | undefined = lowerer.classes.get(name);
      current;
      current = current.base ?? undefined
    ) {
      names.add(current.def.name);
      for (let family = current.genericInstance?.family; family; family = family.base ?? undefined)
        names.add(family.def.name);
    }
  }
  lowerer.reflectiveStaticSubtree = names;
  return names;
}

/** Whether a read (or call) of a static on a class value the checker types
 * `info` answers from a table rather than the field's storage: the class, a
 * class between it and the field's declarer, or a subclass of `info` keeps a
 * table because reflection mutates it. The slot holds any subclass, so the
 * subclass's table, which Node's prototype chain reads first, decides. */
export function classValueStaticReadsLiveTable(
  lowerer: Lowerer,
  info: ClassInfo,
  declarer: ClassInfo | null,
): boolean {
  if (reflectiveStaticPath(info, declarer)) return true;
  return reflectiveSubclassOwners(lowerer).has(info.def.name);
}
