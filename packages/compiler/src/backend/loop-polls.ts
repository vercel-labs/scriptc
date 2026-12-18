/* Which worker-program loops can skip their termination poll. */
import type { IrExpr, IrStmt } from "../ir/ir.js";
import { everyExprChild, everyStmtChild } from "../ir/traverse.js";

type Loop = Extract<IrStmt, { kind: "while" | "doWhile" | "for" | "forOf" }>;

/** Expression kinds whose operands all evaluate whenever the expression does
 * (no short-circuit, deferred or conditional operand). */
const EAGER_EXPRS: ReadonlySet<string> = new Set([
  "call",
  "new",
  "virtualCall",
  "callValue",
  "bin",
  "unary",
  "toBool",
  "strConcat",
  "strEq",
  "strCmp",
  "assignExpr",
  "fieldGet",
  "fieldIncDec",
  "arrayGet",
  "recordGet",
  "upcast",
  "downcast",
  "unionWrap",
  "unionRetype",
  "dynFrom",
]);

/** Statement kinds whose expressions all evaluate whenever the statement
 * does. */
const EAGER_STMTS: ReadonlySet<string> = new Set([
  "varDecl",
  "assign",
  "exprStmt",
  "arraySet",
  "bytesSet",
  "fieldSet",
  "recordSet",
  "return",
  "throw",
]);

/** True when every iteration of `loop` evaluates a call that the emitter
 * follows with a pending test (`tested`). Worker loops poll for termination
 * every 64 iterations (emitWorkerLoopCheck) so that a loop whose body calls
 * nothing that tests still observes a terminate request; a pending test reads
 * the same alert word, so a loop that always runs one needs no extra poll.
 * The tested call must be unconditional: in the condition (while, for), in
 * the update or the do-while condition (both run after `continue` too), or
 * in the body before any statement that can `continue` this loop or `break`
 * out of the statement list around the call. */
export function loopTestsEveryIteration(loop: Loop, tested: (call: IrExpr) => boolean): boolean {
  const evaluates = (e: IrExpr): boolean => {
    if (tested(e)) return true;
    if (!EAGER_EXPRS.has(e.kind)) return false;
    let found = false;
    everyExprChild(
      e,
      (child) => !(found = evaluates(child)),
      () => true,
    );
    return found;
  };
  // Nesting depth of each labeled block inside the loop around the statement
  // being walked: the loop body is depth 0 and a block's body is one deeper.
  // A labeled `break` to such a block leaves every statement list from its
  // own up to the block's body while staying in the loop, so a tested call
  // after it in those lists does not run on that iteration. An unlabeled
  // `break` binds to a loop or switch, and the lists walked here are either
  // that construct's own body or a block outside it.
  const blockDepths = new Map<string, number>();
  const NO_BREAK = Number.POSITIVE_INFINITY;
  // The depth of the shallowest block a labeled break in `s` leaves.
  const breakDepth = (s: IrStmt): number => {
    if (s.kind === "break") {
      const depth = s.label === undefined ? undefined : blockDepths.get(s.label);
      return depth ?? NO_BREAK;
    }
    let depth = NO_BREAK;
    everyStmtChild(
      s,
      () => true,
      (child) => {
        depth = Math.min(depth, breakDepth(child));
        return true;
      },
    );
    return depth;
  };
  // Whether `s`, in a statement list at `depth`, evaluates a tested call
  // before any labeled break can skip it and, when it does not, the depth of
  // the shallowest block a labeled break in it leaves. One walk computes
  // both, so each statement is visited once.
  const walk = (s: IrStmt, depth: number): { evaluates: boolean; breakDepth: number } => {
    if (s.kind === "block") {
      const own = depth + 1;
      const shadowed = (s.labels ?? []).map((label) => blockDepths.get(label));
      for (const label of s.labels ?? []) blockDepths.set(label, own);
      let evaluated = false;
      let skipped = false;
      let shallowest = NO_BREAK;
      for (const stmt of s.body) {
        // A break that leaves this list skips every later call in it; the
        // later statements only matter for breaks out of enclosing blocks.
        if (skipped) {
          shallowest = Math.min(shallowest, breakDepth(stmt));
          continue;
        }
        // A child that runs the call unconditionally cannot be skipped by a
        // break before it: only an `if` condition counts for an `if`, and a
        // block child accounts for the breaks inside itself. Check that
        // guarantee first, so a call before the break still counts.
        const child = walk(stmt, own);
        if (child.evaluates) {
          evaluated = true;
          break;
        }
        shallowest = Math.min(shallowest, child.breakDepth);
        skipped = shallowest <= own;
      }
      (s.labels ?? []).forEach((label, k) => {
        const outer = shadowed[k];
        if (outer === undefined) blockDepths.delete(label);
        else blockDepths.set(label, outer);
      });
      return { evaluates: evaluated, breakDepth: shallowest };
    }
    let found = false;
    if (s.kind === "if") found = evaluates(s.cond);
    else if (EAGER_STMTS.has(s.kind))
      everyStmtChild(
        s,
        (child) => !(found = evaluates(child)),
        () => true,
      );
    return found
      ? { evaluates: true, breakDepth: NO_BREAK }
      : { evaluates: false, breakDepth: breakDepth(s) };
  };
  const statementEvaluates = (s: IrStmt): boolean => walk(s, 0).evaluates;
  const labels = new Set(loop.labels ?? []);
  // Can `s` jump to this loop's next iteration? Unlabeled continues bind to
  // the innermost enclosing loop; labeled ones may skip out of nested loops.
  const continues = (s: IrStmt, nested: boolean): boolean => {
    if (s.kind === "continue") return s.label === undefined ? !nested : labels.has(s.label);
    const inner =
      nested ||
      s.kind === "while" ||
      s.kind === "doWhile" ||
      s.kind === "for" ||
      s.kind === "forOf";
    let found = false;
    everyStmtChild(
      s,
      () => true,
      (child) => !(found = continues(child, inner)),
    );
    return found;
  };
  if (loop.kind === "while" && evaluates(loop.cond)) return true;
  if (loop.kind === "doWhile" && evaluates(loop.cond)) return true;
  if (loop.kind === "for") {
    if (loop.cond !== null && evaluates(loop.cond)) return true;
    if (loop.update !== null && statementEvaluates(loop.update)) return true;
  }
  for (const s of loop.body) {
    if (continues(s, false)) return false;
    if (statementEvaluates(s)) return true;
  }
  return false;
}

/** True when the body of `loop`, outside its nested loops and closures,
 * reads or writes a typed-array element: the loops whose cancellation poll
 * the emitter moves between blocks of iterations, so that LLVM can
 * vectorize them. Outside another loop, other loops keep the budget in
 * their body, which costs less in a loop of a few iterations. */
export function loopAccessesTypedArrays(loop: Loop): boolean {
  const inExpr = (e: IrExpr): boolean => {
    if (e.kind === "bytesIntrinsic" && e.method === "get") return true;
    let found = false;
    everyExprChild(
      e,
      (child) => !(found = inExpr(child)),
      (child) => !(found = inStmt(child)),
    );
    return found;
  };
  const inStmt = (s: IrStmt): boolean => {
    if (s.kind === "bytesSet") return true;
    if (s.kind === "while" || s.kind === "doWhile" || s.kind === "for" || s.kind === "forOf")
      return false;
    let found = false;
    everyStmtChild(
      s,
      (child) => !(found = inExpr(child)),
      (child) => !(found = inStmt(child)),
    );
    return found;
  };
  return loop.body.some(inStmt);
}

/** Whether `body` holds a loop outside its closures. */
export function containsLoop(body: readonly IrStmt[]): boolean {
  const inStmt = (s: IrStmt): boolean =>
    s.kind === "while" ||
    s.kind === "doWhile" ||
    s.kind === "for" ||
    s.kind === "forOf" ||
    !everyStmtChild(
      s,
      () => true,
      (child) => !inStmt(child),
    );
  return body.some(inStmt);
}
