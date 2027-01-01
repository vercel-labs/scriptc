/* What a dynamic value consumer does with a class instance it is given.
 *
 * A checked-dynamic class value can reach the runtime through two kinds of
 * call: the class dispatch helpers (`%dyn.class.*`), which answer a named
 * member without building a view, and runtime builtins that take a DYN. The
 * latter split in two. A builtin that only reads an object's own fields never
 * runs an accessor declared on the class, so it can skip the class's
 * checked-view accessors (`IrClassDef.viewAccessors`). A builtin that may read
 * a named property off the materialized view (an options reader, a console
 * dump, a deep comparison, a Node island) needs every accessor the class can
 * be observed through, so the class's `viewRead` reachability is `"all"`.
 *
 * The default is the open classification: a new `IrLibFn` that takes a DYN
 * has to be added here deliberately, and the audit test next to the compiler
 * tests checks each verified entry against the runtime C it names. */
import type { IrLibFn } from "../../ir/builtin-signatures.js";

/** What a consumer does with an instance's accessor-backed members. */
export type DynamicConsumerKind =
  /** Answered by class dispatch without materializing a view. */
  | "dispatch"
  /** Materializes a view, but reads only own fields: accessors never run. */
  | "own-fields"
  /** Materializes a view and may read any named property (conservative). */
  | "open";

/** Helpers whose bodies hand a named member to the class's own accessor table
 * rather than to a materialized view. */
const DISPATCH_HELPER = /^%dyn\.class\.(?:property|call|keys|properties|readProperties)/;

/** Library calls ClassDynamicDispatch answers itself, or that only test the
 * value's kind: none reads an accessor off a materialized view. */
const DISPATCH_LIB_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "dyn.typedRefIs",
  "dyn.typeof",
  "dyn.instanceof",
  // Conversions call Symbol.toPrimitive / toString / valueOf, never an
  // accessor, and a property-bag read answers the expando bag, not a view.
  "dyn.stringConstructor",
  "dyn.toString",
  "dyn.valueOf",
  "dyn.bagGet",
  // `this` for a dynamic method value is passed, not read.
  "dyn.this",
  // The runtime Error subclasses' own toString reads the message fields.
  "error.toString",
]);

/** Runtime builtins verified to inspect own properties only. Their C
 * implementations never read `entry->class_view`; the audit test in
 * `packages/compiler/test/dynamic-member-builtins-audit.test.ts` checks each
 * name against its runtime definition. */
const OWN_FIELD_LIB_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "dyn.objKeys",
  "dyn.objValues",
  "dyn.objEntries",
  "dyn.assign",
  "dyn.forInKeys",
  "dyn.forInKeyStrings",
  "dyn.getOwnPropertyNames",
  "dyn.getOwnPropertyDescriptor",
  "dyn.hasOwn",
]);

/* `JSON.stringify` is not classified by name: with no replacer it copies own
 * enumerable fields, but an array replacer names keys it Gets on the value —
 * including a class's prototype getters — so a JSON.stringify consumer stays
 * open unless a scan proves the call has no replacer. */

/** The library calls whose runtime bodies must not read a class view, for the
 * audit test. */
export const VERIFIED_OWN_FIELD_LIB_FNS: readonly IrLibFn[] = [...OWN_FIELD_LIB_FNS];

/** The dispatch entries, for the audit test. */
export const DISPATCH_LIB_FN_NAMES: readonly IrLibFn[] = [...DISPATCH_LIB_FNS];

/** Classifies a dynamic value consumer by name: a `%dyn.class.*` helper, an
 * `IrLibFn`, or anything else (a user function, a runtime shim). Anything not
 * named here is open, so an unrecognized consumer never loses a view. */
export function classifyDynamicConsumer(name: IrLibFn): DynamicConsumerKind {
  if (DISPATCH_HELPER.test(name) || DISPATCH_LIB_FNS.has(name)) return "dispatch";
  if (OWN_FIELD_LIB_FNS.has(name)) return "own-fields";
  return "open";
}

/** True when a consumer may read an accessor off a materialized view, so the
 * class it is given needs the full `viewRead` member set. */
export function readsAccessorView(name: IrLibFn): boolean {
  return classifyDynamicConsumer(name) === "open";
}

/** A class name set the analysis proved, or `"all"` when it could not. */
export type ReachableClassSet = ReadonlySet<string> | "all";

/** One operation a dynamic site performs on a class's members. */
export type DynamicMemberOperation = "viewRead" | "read" | "write" | "probe" | "reflect";

/** The reachable members of `(class, operation)`, or `"all"`. */
export type ReachableMemberSet = ReadonlySet<string> | "all";

/** Demand-driven reachability of classes and members from dynamic sites.
 *
 * PR 1 only establishes the consumer classification and the conservative
 * defaults: every query answers `"all"`. The passes that fill the maps land
 * with the table-emission changes, which can then prune only what this
 * analysis proves. Keeping the defaults conservative here means an unfinished
 * analysis can never drop a member a program can observe. */
export class DynamicMemberReachability {
  private readonly classSets = new Map<string, ReachableClassSet>();
  private readonly memberSets = new Map<string, ReachableMemberSet>();
  /** Every consumer kind the program uses, for `SCRIPTC_CHECK_VIEW_ACCESSORS`. */
  readonly consumers = new Set<DynamicConsumerKind>();

  /** Records that `name` consumes a dynamic value and returns its kind. */
  noteConsumer(name: IrLibFn): DynamicConsumerKind {
    const kind = classifyDynamicConsumer(name);
    this.consumers.add(kind);
    return kind;
  }

  /** The classes a dispatch site can receive. `"all"` until a pass records a
   * closed set. */
  reachableClasses(site: string): ReachableClassSet {
    return this.classSets.get(site) ?? "all";
  }

  /** The members of `className` an `operation` can observe. `"all"` until a
   * pass records a closed set. */
  reachableMembers(className: string, operation: DynamicMemberOperation): ReachableMemberSet {
    return this.memberSets.get(`${operation}\0${className}`) ?? "all";
  }

  /** A pass's finding, narrowed monotonically: once a set is `"all"` it stays
   * `"all"`, and once a member is unreachable it stays unreachable. */
  recordMembers(
    className: string,
    operation: DynamicMemberOperation,
    members: ReadonlySet<string> | "all",
  ): void {
    const key = `${operation}\0${className}`;
    const previous = this.memberSets.get(key);
    if (previous === "all") return;
    if (members === "all" || previous === undefined) {
      this.memberSets.set(key, members);
      return;
    }
    this.memberSets.set(key, new Set([...previous].filter((member) => members.has(member))));
  }

  /** A pass's finding for a dispatch site's class set. */
  recordClasses(site: string, classes: ReadonlySet<string> | "all"): void {
    const previous = this.classSets.get(site);
    if (previous === "all") return;
    if (classes === "all" || previous === undefined) {
      this.classSets.set(site, classes);
      return;
    }
    this.classSets.set(site, new Set([...previous].filter((name) => classes.has(name))));
  }

  /** True when every class is dynamically reachable, so emission keeps its
   * full tables. */
  get isFullyOpen(): boolean {
    return this.consumers.has("open");
  }
}
