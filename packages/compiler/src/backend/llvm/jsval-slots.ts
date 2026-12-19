/* jsval class slots (ir/jsval-fields.ts): the lines classes.ts emits for
 * a field that holds a jsval word instead of a dyn cell. A fresh slot
 * holds the undefined word; a traced class's trace visits only the cell
 * under a cell-tagged word, and its gcFree releases every other heap word
 * (strings and BigInts), the complement scr_rc.h's trace/teardown contract
 * asks for. On 32-bit targets a jsval is a dyn cell and the slot is traced
 * and released as one. */
import { JSVAL } from "../../ir/ir.js";
import { llvmCommentText } from "./common.js";
import { JS_BITS, JS_TAGS } from "./jsval-encoding.js";
import { releaseSym, traceFieldVisitLines, type ShapeHost } from "./shapes.js";

/** The undefined word a fresh jsval slot holds: an immediate on 64-bit
 * targets, the undefined cell (computed into `name`) on 32-bit ones. */
export function jsvalSlotUndefined(host: ShapeHost, out: string[], name: string): string {
  if (host.sizeType === "i64") return `inttoptr (i64 ${JS_BITS.undefined} to ptr)`;
  host.declare("declare ptr @scr_dyn_undefined()");
  out.push(`  ${name} = call ptr @scr_dyn_undefined()`);
  return name;
}

/** A trace's visit of a jsval slot: the cell under a cell-tagged word (a
 * 32-bit jsval is the cell itself). Immediates, strings and BigInts carry
 * no collector header. */
export function jsvalSlotTraceLines(
  host: ShapeHost,
  struct: string,
  index: number,
  i: number,
  name: string,
): string[] {
  if (host.sizeType !== "i64") return traceFieldVisitLines(struct, index, i, llvmCommentText(name));
  return [
    `  %f${i} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${index}`,
    `  %v${i} = load ptr, ptr %f${i}`,
    `  %b${i} = ptrtoint ptr %v${i} to i64`,
    `  %t${i} = lshr i64 %b${i}, 48`,
    `  %z${i} = icmp eq i64 %t${i}, ${JS_TAGS.cell}`,
    `  br i1 %z${i}, label %tv${i}.visit, label %tv${i}.next`,
    `tv${i}.visit:`,
    `  %a${i} = and i64 %b${i}, ${JS_BITS.payloadMask}`,
    `  %p${i} = inttoptr i64 %a${i} to ptr`,
    `  call void %visit(ptr %p${i}, ptr %ctx) ; ${llvmCommentText(name)} (jsval cell)`,
    `  br label %tv${i}.next`,
    `tv${i}.next:`,
  ];
}

/** gcFree's release of a traced jsval slot: every word but a cell (whose
 * reference the collector owns) through the jsval release, which skips
 * immediates. On 32-bit targets the slot is a traced cell. */
export function jsvalSlotGcFreeLines(
  host: ShapeHost,
  struct: string,
  index: number,
  i: number,
  name: string,
): string[] {
  if (host.sizeType !== "i64") return [];
  return [
    `  %jf${i} = getelementptr inbounds %${struct}, ptr %o, i64 0, i32 ${index}`,
    `  %jv${i} = load ptr, ptr %jf${i}`,
    `  %jb${i} = ptrtoint ptr %jv${i} to i64`,
    `  %jt${i} = lshr i64 %jb${i}, 48`,
    `  %jc${i} = icmp eq i64 %jt${i}, ${JS_TAGS.cell}`,
    `  br i1 %jc${i}, label %jr${i}.next, label %jr${i}.release`,
    `jr${i}.release:`,
    `  call void ${releaseSym(host, JSVAL)}(ptr %jv${i}) ; ${llvmCommentText(name)} (jsval)`,
    `  br label %jr${i}.next`,
    `jr${i}.next:`,
  ];
}
