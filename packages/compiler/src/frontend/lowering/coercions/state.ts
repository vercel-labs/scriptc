import type { IrType } from "../../../ir/ir.js";
import type * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import type { WidthLift } from "../width-lift.js";

/** Per-compilation conversion state. Recursive plans are scoped to the
 * active planning stack; only fully validated copy routes are memoized. */
export class CoercionState {
  // Re-entering a recursive pair assumes it is coercible while the outer
  // plan checks its other fields. Remove every assumption on unwind;
  // generated helpers must intern their names before building their bodies.
  readonly planning = new Set<string>();
  /** Completed widthLiftPlan answers of the outermost query in progress
   * (structural-plans.ts). Cleared at each top-level query; keyed by the
   * complete pair and the context flags that can change the answer. */
  readonly widthPlans = new Map<string, WidthLift | null>();
  /** > 0 while a widthLiftPlan query is on the stack (its own recursion). */
  widthPlanDepth = 0;
  /** How many answers were handed out optimistically because their pair was
   * already in progress. A plan computed after one is not memoized. */
  planningHits = 0;
  /** > 0 while a record width plan plans or builds its fields: method
   * fields may take checked function adapters (WidthLift funcAdaptChecked). */
  methodFieldDepth = 0;
  /** > 0 while a checked function adapter plans or builds: contravariant
   * parameters may width-lift, and union fields may retag with trapping
   * arms (WidthLift checkedRetag). */
  checkedRetags = 0;
  /** > 0 while a type assertion's operand lowers. The program claimed the
   * value's shape, so a union slot inside it may retag with trapping arms
   * (an arm the asserted target excludes throws, divergence 38's
   * lying-assertion stance) instead of refusing the conversion. */
  assertedOperand = 0;
  /** Plans with the type assertion's checked context suspended: what the
   * program's own types reach without the claim. */
  withoutAssertedClaim<T>(plan: () => T): T {
    const held = this.assertedOperand;
    this.assertedOperand = 0;
    try {
      return plan();
    } finally {
      this.assertedOperand = held;
    }
  }
  // Registry revisions invalidate only fully validated copy-only routes.
  readonly copyRetags = new Map<string, { name: string; shapes: number; unions: number }>();
  // Provenance for checked extraction; consumers must not infer it from names.
  readonly checkedNarrows = new Set<string>();
  // The re-tags that read a union-typed deferred-init field as its declared
  // union, throwing for an unassigned slot (Lowerer.deferredFieldSlot).
  readonly deferredRetags = new Set<string>();
  // The extracted arm of each checked (non-defaulting) extraction helper.
  readonly checkedNarrowArms = new Map<
    string,
    {
      unionId: string;
      tag: number;
      target: IrType;
      widens?: true;
      message?: string;
      origin?: string;
    }
  >();
  readonly retags = new Map<string, string>();
  /** The factories of the general signature adapters (funcCoerceAdapter
   * and its rest-packing form), each with the mode it was built in
   * ("checked" or ""). Provenance for function-views.ts, which builds
   * the same conversions with more parameters; it must not be inferred
   * from the helper's name. */
  readonly signatureAdapters = new Map<string, string>();
  /** The source signature of each variadic function adapter
   * (variadicBoundaryAdapter): the variadic function type its closure
   * stands for, which function-views.ts reads to look through the store
   * when a caller passes more arguments than the slot's type names. */
  readonly variadicAdapterSources = new Map<string, IrType & { kind: "func" }>();
  /** The slot types (typeKey) at which the variadic stores a program made
   * are served, by the callers function-views.ts looked the stored
   * function up for: an array method's name, or the adapter whose test
   * reaches the function. A store is not refused for a caller it names
   * (variadic-functions.ts). */
  readonly variadicWideServed = new Map<string, Set<string>>();
  /** The widening adapter factories function-views.ts gave a look-through
   * to a variadic store's view: a call of one of them passes the stored
   * function every argument. */
  readonly variadicServedAdapters = new Set<string>();
  readonly narrows = new Map<string, string>();
  readonly widthNarrows = new Map<string, string>();
  /** Unions widenReducedReturn produced: only these read through the
   * width-converting extraction (widthNarrowHelper). */
  readonly widenedReturns = new Set<string>();
  /** widenReducedReturn's results by declaration and inferred return type,
   * for the results computed without cutting a widening cycle through
   * another function. Each keeps the type-parameter bindings it was mapped
   * under and answers only under the same bindings. */
  readonly widenedReturnTypes = new Map<ts.Node, Map<ts.Type, WidenedReturn>>();
}

/** A widened inferred return type and the lowering state that mapped it
 * (Lowerer.typeParamBindings and its checker-type and implicit-any twins,
 * and whether an erased generic body is lowering). */
export interface WidenedReturn {
  type: IrType;
  bindings: Lowerer["typeParamBindings"];
  tsBindings: Lowerer["typeParamTsBindings"];
  implicit: Lowerer["implicitParamTypes"];
  erasing: boolean;
}
