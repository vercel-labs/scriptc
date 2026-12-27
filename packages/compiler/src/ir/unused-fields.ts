/* Whole-program class field elision for executable builds.
 *
 * A class field costs a slot in every instance and a store in every
 * constructor even when no code ever reads it:
 *
 *   class Stats { hits = 0; misses = 0; } // only `hits` is read
 *
 * The field is dropped across its hierarchy when nothing reads it, every
 * store into it evaluates only a value (so dropping the store changes no
 * observable effect), and its presence is not observable:
 *
 * - `#private` fields are never own enumerable properties, so no
 *   enumeration surface can see them;
 * - a public field's hierarchy must never escape own-field enumeration.
 *   An instance handed to untyped code, a for-in, Object.keys/assign/
 *   entries/values, JSON.stringify, Reflect.ownKeys, a Proxy, inspect or
 *   a class with a tracked property bag can enumerate it, and then the
 *   field stays.
 *
 * Records and unions that only the dropped field's type named are pruned
 * afterwards. Library builds keep their layout: an embedder reads it
 * across the boundary. */
import type { IrClassDef, IrExpr, IrFunction, IrModule, IrStmt, IrType } from "./ir.js";
import { everyModuleNode, everyStmtList, transformStmtList } from "./traverse.js";

/** Type ids named by the module's slots and contracts. */
export function dropUnusedClassFields(mod: IrModule): IrModule {
  if (mod.lib || !mod.classes?.length) return mod;
  const classes = new Map(mod.classes.map((cls) => [cls.name, cls]));
  const children = new Map<string, string[]>();
  for (const cls of mod.classes)
    if (cls.base !== undefined) {
      const list = children.get(cls.base);
      if (list === undefined) children.set(cls.base, [cls.name]);
      else list.push(cls.name);
    }

  // A class no function touches is dead layout: keeping it costs an
  // executable nothing (the linker drops it) and keeps emitter-level
  // modules (IR contracts, tests) describing the layouts they declare.
  const referenced = new Set<string>();
  for (const fn of mod.functions)
    everyStmtList(fn.body as IrStmt[], {
      stmt: (stmt) => {
        if (stmt.kind === "fieldSet") referenced.add(stmt.className);
        return true;
      },
      expr: (expr) => {
        if ("className" in expr && typeof expr.className === "string")
          referenced.add(expr.className);
        if (expr.kind === "virtualCall")
          for (const target of expr.targets ?? []) referenced.add(target);
        return true;
      },
    });

  // An instance whose own properties serialize observes every field:
  // JSON.stringify and the enumeration consumers walk them, and a toJSON -
  // own or inherited - may redact or rewrite them. Keep those layouts whole,
  // and keep a toJSON field itself (the runtime finds it by name).
  const observing = new Set<string>();
  const mark = (className: string): void => {
    for (const member of subtreeOf(className, children)) observing.add(member);
  };
  const toJson = new Set<string>();
  for (const cls of mod.classes)
    if ((cls.methods ?? []).includes("toJSON") || cls.fields.some((f) => f.name === "toJSON"))
      toJson.add(cls.name);
  for (const cls of mod.classes) {
    for (let base = cls.base; base !== undefined; base = classes.get(base)?.base)
      if (toJson.has(base)) {
        toJson.add(cls.name);
        break;
      }
  }
  for (const name of toJson) mark(name);
  const allClasses = (): void => {
    for (const cls of mod.classes ?? []) observing.add(cls.name);
  };
  // A program-lifetime hierarchy and a region module are walked by the
  // runtime's publish/visit helpers, which read every field.
  for (const name of mod.contracts?.programLifetime ?? []) if (classes.has(name)) mark(name);
  if (mod.lifetimeRegions === true) allClasses();
  const seenClasses = new Set<string>();
  const observeClass = (className: string, seen: Set<IrType>): void => {
    mark(className);
    if (seenClasses.has(className)) return;
    seenClasses.add(className);
    const cls = classes.get(className);
    for (const field of cls?.fields ?? []) observeType(field.type, seen);
    if (cls?.base !== undefined) observeClass(cls.base, seen);
  };
  const observeType = (type: IrType | undefined, seen: Set<IrType>): void => {
    if (type === undefined || seen.has(type)) return;
    seen.add(type);
    switch (type.kind) {
      case "object":
        observeClass(type.className, seen);
        break;
      case "array":
      case "set":
        observeType(type.elem, seen);
        break;
      case "map":
        observeType(type.key, seen);
        observeType(type.value, seen);
        break;
      case "record": {
        const shape = mod.records?.find((entry) => entry.id === type.shapeId);
        for (const field of shape?.fields ?? []) observeType(field.type, seen);
        break;
      }
      case "union": {
        const union = mod.unions?.find((entry) => entry.id === type.unionId);
        for (const arm of union?.arms ?? []) observeType(arm, seen);
        break;
      }
      case "func":
        for (const param of type.params) observeType(param, seen);
        observeType(type.ret, seen);
        break;
      case "classval":
        mark(type.className);
        break;
      case "dyn":
        allClasses();
        break;
      default:
        break;
    }
  };
  for (const fn of mod.functions)
    everyStmtList(fn.body as IrStmt[], {
      stmt: () => true,
      expr: (expr) => {
        if (expr.kind === "jsonStringify") observeType(expr.value.type, new Set());
        else if (isEnumerationConsumer(expr))
          for (const arg of enumerationArgs(expr)) observeType(arg.type, new Set());
        return true;
      },
    });

  const dropped = new Map<string, Set<string>>();
  const fieldSets = new Set<string>();
  const fieldGets = new Map<string, number>();
  const noteRead = (className: string, field: string): void => {
    fieldGets.set(key(className, field), (fieldGets.get(key(className, field)) ?? 0) + 1);
  };
  for (const fn of mod.functions)
    everyStmtList(fn.body as IrStmt[], {
      stmt: (stmt) => {
        if (stmt.kind === "fieldSet") {
          fieldSets.add(key(stmt.className, stmt.field));
          // The store is dropped with the field, so neither the receiver
          // nor the value may evaluate anything.
          if (!pureValue(stmt.value) || !pureValue(stmt.obj))
            fieldSets.add(key(stmt.className, `!${stmt.field}`));
        }
        return true;
      },
      expr: (expr) => {
        if (expr.kind === "fieldGet" || expr.kind === "fieldIncDec")
          noteRead(expr.className, expr.field);
        // A discriminant read over a union of classes/prototypes reads
        // each class arm's slot; the shared-field projection names the
        // field on the union, not on any one class.
        if (expr.kind === "unionDisc") {
          const union = mod.unions?.find((entry) => entry.id === expr.unionId);
          for (const arm of union?.arms ?? []) {
            if (arm.kind !== "object") continue;
            const cls = mod.classes?.find((entry) => entry.name === arm.className);
            if (cls?.fields.some((field) => field.name === expr.field))
              noteRead(arm.className, expr.field);
          }
        }
        return true;
      },
    });

  for (const cls of mod.classes) {
    // Runtime-provided classes (the built-in Error hierarchy) keep their
    // layout: the runtime allocates and reads it.
    if (runtimeProvided(cls.name, classes) || arraySubclass(cls.name, classes)) continue;
    if (observing.has(cls.name)) continue;
    const baseCount = cls.base === undefined ? 0 : (classes.get(cls.base)?.fields.length ?? 0);
    const subtree = subtreeOf(cls.name, children);
    if (!subtree.some((name) => referenced.has(name))) continue;
    const subtreeSet = new Set(subtree);
    for (let i = baseCount; i < cls.fields.length; i++) {
      const field = cls.fields[i]!;
      // The runtime finds a toJSON by name.
      if (field.name === "toJSON") continue;
      // The class environment is compiler storage: a method reads it through
      // its classCaptures list (emit-function.ts emits that GEP itself), so no
      // IR fieldGet ever names it. Dropping it leaves a local class whose
      // methods capture an environment the layout no longer has.
      if (field.name.startsWith("%classEnvironment:")) continue;
      // A symbol-keyed or error-named field is part of a runtime surface.
      if (
        cls.symbolFields?.some((entry) => entry.field === field.name) ||
        cls.errorNameAfter === field.name
      )
        continue;
      if (subtree.some((name) => fieldGets.has(key(name, field.name)))) continue;
      if (subtree.some((name) => fieldSets.has(key(name, `!${field.name}`)))) continue;
      const privateField = field.name.startsWith("#");
      if (!privateField && hierarchyEscapes(subtreeSet, subtree, mod)) continue;
      const set = dropped.get(cls.name);
      if (set === undefined) dropped.set(cls.name, new Set([field.name]));
      else set.add(field.name);
    }
  }
  if (dropped.size === 0) return mod;

  const affected = new Set<string>();
  for (const name of dropped.keys())
    for (const member of subtreeOf(name, children)) affected.add(member);

  const classesOut = mod.classes.map((cls): IrClassDef => {
    if (!affected.has(cls.name)) return cls;
    const own = new Set<string>();
    for (const [owner, fields] of dropped)
      if (owner === cls.name) for (const field of fields) own.add(field);
    // A base's dropped field also leaves every subclass layout.
    for (const [owner, fields] of dropped)
      if (owner !== cls.name && isAncestor(owner, cls.name, classes))
        for (const field of fields) own.add(field);
    if (own.size === 0) return cls;
    return { ...cls, fields: cls.fields.filter((field) => !own.has(field.name)) };
  });

  const functions = mod.functions.map((fn): IrFunction => {
    let changed = false;
    const body = transformStmtList(fn.body, {
      stmt: (stmt): IrStmt => {
        if (
          stmt.kind === "fieldSet" &&
          droppedClass(stmt.className, stmt.field, dropped, classes, affected)
        ) {
          changed = true;
          return { kind: "block", body: [], loc: stmt.loc };
        }
        return stmt;
      },
      expr: (expr) => expr,
    });
    return changed ? { ...fn, body } : fn;
  });

  const contracts = mod.contracts;
  const fieldsOut = contracts?.int32Fields?.filter((entry) => !droppedFieldNamed(entry, dropped));
  const next: IrModule = {
    ...mod,
    classes: classesOut,
    functions,
    ...(contracts === undefined
      ? {}
      : {
          contracts: fieldsOut === undefined ? contracts : { ...contracts, int32Fields: fieldsOut },
        }),
  };
  return pruneTypes(affected, dropped, next);
}

/** Whether the class or an ancestor is an Array subclass: its layout
 * begins with the runtime array header, and its own fields are part of the
 * array's reflective surface. */
function arraySubclass(name: string, classes: Map<string, IrClassDef>): boolean {
  for (
    let current = classes.get(name);
    current;
    current = current.base === undefined ? undefined : classes.get(current.base)
  )
    if (current.arrayElem !== undefined) return true;
  return false;
}

/** Whether the class or an ancestor is provided by the runtime. */
function runtimeProvided(name: string, classes: Map<string, IrClassDef>): boolean {
  for (
    let current = classes.get(name);
    current;
    current = current.base === undefined ? undefined : classes.get(current.base)
  )
    if (current.runtime === true) return true;
  return false;
}

function key(className: string, field: string): string {
  return `${className}\0${field}`;
}

function droppedClass(
  className: string,
  field: string,
  dropped: Map<string, Set<string>>,
  classes: Map<string, IrClassDef>,
  affected: Set<string>,
): boolean {
  if (!affected.has(className)) return false;
  for (const [owner, fields] of dropped)
    if (fields.has(field) && (owner === className || isAncestor(owner, className, classes)))
      return true;
  return false;
}

function droppedFieldNamed(entry: string, dropped: Map<string, Set<string>>): boolean {
  for (const [owner, fields] of dropped)
    for (const field of fields) if (entry.includes(`${owner}\0${field}`)) return true;
  return false;
}

function isAncestor(owner: string, className: string, classes: Map<string, IrClassDef>): boolean {
  for (
    let current = classes.get(className);
    current;
    current = current.base === undefined ? undefined : classes.get(current.base)
  )
    if (current.name === owner) return true;
  return false;
}

function subtreeOf(name: string, children: Map<string, string[]>): string[] {
  const out: string[] = [name];
  for (let i = 0; i < out.length; i++)
    for (const child of children.get(out[i]!) ?? []) out.push(child);
  return out;
}

/** A value whose evaluation the compiler may drop with its store. */
function pureValue(value: IrExpr): boolean {
  switch (value.kind) {
    case "numLit":
    case "strLit":
    case "boolLit":
    case "unitLit":
    case "varRef":
      return true;
    default:
      return false;
  }
}

/** Whether an instance of the hierarchy can show its own enumerable
 * properties to code that did not name them. */
function hierarchyEscapes(
  subtree: ReadonlySet<string>,
  names: readonly string[],
  mod: IrModule,
): boolean {
  for (const name of names) {
    const cls = mod.classes?.find((entry) => entry.name === name);
    if (cls === undefined) continue;
    if (
      cls.tracksOwnFields ||
      cls.prototypeDataHelper !== undefined ||
      cls.instancePrototypeHelper !== undefined
    )
      return true;
  }
  let escaped = false;
  const isHierarchy = (type: IrType | undefined): boolean =>
    type !== undefined && type.kind === "object" && subtree.has(type.className);
  for (const fn of mod.functions) {
    everyStmtList(fn.body as IrStmt[], {
      stmt: () => !escaped,
      expr: (expr) => {
        if (escaped) return false;
        if ((expr.kind === "dynFrom" || expr.kind === "dynCheck") && isHierarchy(expr.value.type))
          escaped = true;
        else if (expr.kind === "call" && String(expr.callee).includes("%dyn.class")) escaped = true;
        else if (expr.kind === "jsonStringify" && isHierarchy(expr.value.type)) escaped = true;
        else if (
          (expr.kind === "dynHasKey" || expr.kind === "dynKeyGet") &&
          isHierarchy(expr.value.type)
        )
          escaped = true;
        else if (
          enumerationArgs(expr).some((arg) => isHierarchy(arg.type)) &&
          isEnumerationConsumer(expr)
        )
          escaped = true;
        return !escaped;
      },
    });
    if (escaped) break;
  }
  return escaped;
}

/** The arguments a named boundary reads (empty for other expressions). */
function enumerationArgs(expr: IrExpr): readonly IrExpr[] {
  return expr.kind === "libCall" || expr.kind === "intrinsic" ? expr.args : [];
}

/** Named boundaries that enumerate, copy or inspect an object's own
 * properties. */
function isEnumerationConsumer(expr: IrExpr): boolean {
  if (expr.kind === "libCall") {
    const fn = expr.fn;
    return (
      fn === "json.stringify" ||
      fn === "json.stringifyValue" ||
      fn === "json.stringifyReplacer" ||
      fn === "dyn.stringify" ||
      /* A structured clone copies every own property, so an instance's
       * fields are observed even when the instance arrives inside a
       * container: a dropped function-valued field would lose Node's
       * DataCloneError, and a dropped data field would lose the copy. */
      fn === "dyn.structuredClone" ||
      fn === "object.keys" ||
      fn === "object.values" ||
      fn === "object.entries" ||
      fn === "object.assign" ||
      fn === "object.hasOwn" ||
      fn === "object.getOwnPropertyDescriptor" ||
      fn === "object.getOwnPropertyDescriptors" ||
      fn === "object.getOwnPropertyNames" ||
      fn === "object.getOwnPropertySymbols" ||
      fn === "object.freeze" ||
      fn === "object.seal" ||
      fn === "object.preventExtensions" ||
      fn === "object.isFrozen" ||
      fn === "object.isSealed" ||
      fn === "object.isExtensible" ||
      fn === "reflect.has" ||
      fn === "reflect.getOwnPropertyDescriptor" ||
      fn === "reflect.ownKeys" ||
      fn === "util.inspect" ||
      fn === "dyn.inspect" ||
      fn === "proxy.new" ||
      fn === "dyn.proxy"
    );
  }
  if (expr.kind === "intrinsic") return expr.name.startsWith("console.");
  return false;
}

/** Drops records and unions nothing names any more, including from the
 * fields this pass removed. */
function pruneTypes(
  _affected: Set<string>,
  _dropped: Map<string, Set<string>>,
  mod: IrModule,
): IrModule {
  const reachableRecords = new Set<string>();
  const reachableUnions = new Set<string>();
  const queue: IrType[] = [];
  const note = (type: IrType | undefined): void => {
    if (type !== undefined) queue.push(type);
  };
  // A type the module's metadata retains survives pruning, so its own
  // dependencies must be traversed too; seeding happens before the fixed
  // point so a metadata-retained record's fields, union arms and index
  // value keep their definitions.
  const contractText = [
    mod.contracts === undefined ? "" : JSON.stringify(mod.contracts),
    ...(mod.recordLinks ?? []).flatMap((link) => [link.from, link.to]),
    ...(mod.recordSourcesFolded ?? []),
    ...(mod.weakKeys ?? []),
    ...(mod.foreignElementKeys ?? []),
    ...(mod.freezableArrays ?? []),
  ].join("\n");
  for (const record of mod.records ?? [])
    if (contractText.includes(record.id)) note({ kind: "record", shapeId: record.id });
  for (const union of mod.unions ?? [])
    if (contractText.includes(union.id)) note({ kind: "union", unionId: union.id });
  // Every typed slot outside the record and union definitions themselves:
  // expressions (including temporaries that live only in a value position),
  // statements, locals, parameters, captures, globals and class metadata.
  // The definitions' own bodies are reached only through the fixed point
  // below, so an unused shape stays prunable.
  everyModuleNode(
    { ...mod, records: [], unions: [] },
    {
      expr: () => true,
      stmt: () => true,
      type: (type) => {
        note(type);
        return true;
      },
    },
  );
  while (queue.length > 0) {
    const type = queue.pop()!;
    switch (type.kind) {
      case "array":
      case "set":
        note(type.elem);
        break;
      case "map":
        note(type.key);
        note(type.value);
        break;
      case "func":
        for (const param of type.params) note(param);
        note(type.ret);
        break;
      case "promise":
        note(type.inner);
        break;
      case "generator":
        note(type.yieldT);
        note(type.retT);
        note(type.nextT);
        break;
      case "record":
        if (!reachableRecords.has(type.shapeId)) {
          reachableRecords.add(type.shapeId);
          const shape = mod.records?.find((entry) => entry.id === type.shapeId);
          for (const field of shape?.fields ?? []) note(field.type);
          note(shape?.indexValue);
        }
        break;
      case "union":
        if (!reachableUnions.has(type.unionId)) {
          reachableUnions.add(type.unionId);
          const union = mod.unions?.find((entry) => entry.id === type.unionId);
          for (const arm of union?.arms ?? []) note(arm);
        }
        break;
      default:
        break;
    }
  }
  const keepRecords = mod.records?.filter(
    (record) => reachableRecords.has(record.id) || contractText.includes(record.id),
  );
  const keepUnions = mod.unions?.filter(
    (union) => reachableUnions.has(union.id) || contractText.includes(union.id),
  );
  if (keepRecords === undefined || keepUnions === undefined) return mod;
  const recordsChanged = keepRecords.length !== mod.records?.length;
  const unionsChanged = keepUnions.length !== mod.unions?.length;
  if (!recordsChanged && !unionsChanged) return mod;
  return {
    ...mod,
    records: keepRecords,
    unions: keepUnions,
  };
}
