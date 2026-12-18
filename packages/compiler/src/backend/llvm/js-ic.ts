/* Inline-cache lowering of the dynamic tier (two-tier design stage S4;
 * runtime scr_js_object.c, sites ir/js-ic.ts).
 *
 * A property site in a dynamic-tier function owns one zeroed thread-local
 * ScrJsIc record (`@sc_js_ic_N`). The code at the site is fixed:
 *
 *   load   ordinary object whose layout matches entry 0 or 1: read an own
 *          or prototype slot, or answer undefined for a cached absent key,
 *          inline; otherwise scr_js_get_probe (more layouts, misses)
 *   store  ordinary object whose layout is entry 0's replace layout,
 *          outside an intact parse region (or storing an inert value,
 *          which leaves a region intact): replace inline; otherwise
 *          scr_js_store_probe (adds, polymorphic, misses)
 *   keyed  dense array element at an integral number key: inline;
 *          otherwise scr_js_keyed_probe (string keys of ordinary objects)
 *   method dynInvoke's method read: scr_js_load_probe
 *   call   a method dispatch helper's call: a capsule whose key is one of
 *          the helper's plain class branches calls that branch's method
 *          directly (capsuleCallSite); otherwise the helper
 *   literal an object literal's constant-key member: scr_js_store_probe,
 *          else scr_dyn_key_set
 *
 * A probe that cannot answer from plain data leaves everything untouched,
 * and the site calls its helper (or the generic runtime entry), which
 * defines the operation's semantics; nothing is ever patched.
 *
 * Layout facts (64-bit only; 32-bit targets keep the helper calls):
 *   ScrDyn       kind +8; v.obj {len +16, slots +32, region +72,
 *                layout +80}; v.arr {len +16, items +32, presence +56};
 *                v.num +16; v.str +16. Every property of an object with
 *                a layout is a writable data property (scr_dyn.h's layout
 *                mode); dictionary-mode objects have a null layout.
 *                v.typed_ref {ptr +16, type_key +40}.
 *   ScrJsIc      entries of 40 bytes {layout, target, holder,
 *                holder_layout, slot}; 168 bytes in all */
import { classCaseBranches, isClassCaseDispatch } from "../../ir/class-case.js";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type IrType,
} from "../../ir/ir.js";
import { CLASS_NORMALIZER } from "../../ir/function-references.js";
import { inertValue } from "../../ir/js-groups.js";
import { jsIcMethodSites, DYN_INDEX_FASTPATH, type JsIcSite } from "../../ir/js-ic.js";
import { jsObjectModelFact } from "../../ir/runtime-features.js";
import { mangleBorrowedFunction } from "../mangle.js";
import { emitBorrowedInput } from "./borrowed-inputs.js";
import { classFieldBase, classFieldIndex } from "./classes.js";
import { DYN_INDEX_SET } from "./common.js";
import { DYN_KIND } from "./dyn.js";
import { dispatchesCall } from "./integer-clones.js";
import type { ExprOf, LlValue, LlvmEmitterContext } from "./expr-context.js";
import { JS_BITS, JS_TAGS } from "./jsval-encoding.js";
import { emitGroupedGet, emitGroupedSet } from "./js-groups.js";
import { STRING_UTF16_LEN_DECL } from "./string-reads.js";
import { jsImmediates } from "./jsval.js";

type Host = LlvmEmitterContext;

/** Words of one ScrJsIc record. */
export const JS_IC_WORDS = 21;

/** The site's record address: the record itself, or in table mode its place
 * in the per-thread table of the site's source file (emitter.jsIcPointer). */
function sitePointer(host: Host): string {
  return host.jsIcPointer(host.jsIcSite());
}

/** The cache site a call is, when it is emitted in a dynamic-tier function
 * of a 64-bit target. */
export function jsIcSiteOf(host: Host, e: ExprOf<"call">): JsIcSite | null {
  if (!jsImmediates(host) || host.currentTier !== "dynamic") return null;
  if (host.int32Abis.has(e.callee)) return null;
  return host.jsIcSites.site(e.callee);
}

/** Whether method dispatch in the current function reads through a cache. */
export function jsIcMethods(host: Host): boolean {
  return (
    jsImmediates(host) &&
    host.currentTier === "dynamic" &&
    jsIcMethodSites(host.currentFunctionName, host.loopDepth > 0)
  );
}

export function gep(host: Host, base: string, offset: number): string {
  const p = host.B.tmp();
  host.B.line(`${p} = getelementptr inbounds i8, ptr ${base}, i64 ${offset}`);
  return p;
}

export function load(host: Host, type: string, base: string, offset: number): string {
  const v = host.B.tmp();
  host.B.line(`${v} = load ${type}, ptr ${offset === 0 ? base : gep(host, base, offset)}`);
  return v;
}

/** The offset of an array's own length in its ScrDyn payload: the
 * JavaScript object model build keeps `v.arr.length` one field past
 * `v.arr.region` (+72), because a far element write or a length assignment
 * can move it past the dense prefix `v.arr.len` (+16). A program that does
 * not link that build reads the prefix field, which is then the length. */
function arrLengthOffset(host: Host): number {
  return jsObjectModelFact(host.runtimeFeatures) ? 72 : 16;
}

/** Branches to `yes` when the dyn cell `d` has kind `kind`. */
export function kindIs(host: Host, d: string, kind: number, yes: string, no: string): void {
  const k = load(host, "i32", d, 8);
  const is = host.B.tmp();
  host.B.line(`${is} = icmp eq i32 ${k}, ${kind}`);
  host.B.condBr(is, yes, no);
}

/* How many cache entries a site tests inline, and whether those tests
 * cover prototype hits. Measured (two-tier S4): testing all four entries
 * inline made polymorphic reads 7-10% faster (the design prototype's W2/W3)
 * and monomorphic method code no faster, for 65-225 more bytes per site;
 * the prototype hit made method-heavy code 3-6% faster for 15-90 bytes.
 * Two entries cover the common two-layout site (object literals of one
 * record built in two key orders): on bench:runtime's dynamic-properties
 * they made the run 13% faster than one entry, and 26% faster without its
 * class instances; four were no faster than two. So a site tests entries
 * 0 and 1, own or prototype, and its probe does the rest. (0 makes every access probe: with a runtime
 * built with SCR_JS_VERIFY, that probes every access.)
 *
 * SCRIPTC_DEBUG_JS_IC_WAYS=0|1|2 overrides the count for an attribution run,
 * where every access should reach the probe so that the runtime entry points
 * can count it; the value is read once, so one build is one way count. */
/** The attribution way count `SCRIPTC_DEBUG_JS_IC_WAYS` asks for, or null
 * when the variable is unset. The value changes emitted code, so the build
 * cache keys on it (executable/executable-cache.ts). */
export function debugJsIcWays(env: NodeJS.ProcessEnv = process.env): 0 | 1 | 2 | null {
  const raw = env["SCRIPTC_DEBUG_JS_IC_WAYS"];
  if (raw === undefined || raw === "") return null;
  const ways = Number(raw);
  if (ways !== 0 && ways !== 1 && ways !== 2)
    throw new Error(`SCRIPTC_DEBUG_JS_IC_WAYS must be 0, 1 or 2, got ${raw}`);
  return ways;
}

const IC_WAYS_DEBUG: 0 | 1 | 2 | null = debugJsIcWays();
const INLINE_WAYS: number = IC_WAYS_DEBUG ?? 2;

/* An attribution run gives an object literal's member stores their own probe
 * entry point, so a profile can split them from other stores. With the
 * variable unset the emitted code calls scr_js_store_probe as before. */
const LITERAL_PROBE: string =
  IC_WAYS_DEBUG === null ? "scr_js_store_probe" : "scr_js_literal_probe";
const INLINE_PROTO = true;

/** The address of slot `slot` of layout-mode object `d`. The slot holds one
 * jsval word (scr_dyn.h's layout slots), not a ScrDyn pointer. */
function slotAt(host: Host, d: string, slot: string): string {
  const B = host.B;
  const slots = load(host, "ptr", d, 32);
  const address = B.tmp();
  B.line(`${address} = getelementptr inbounds ptr, ptr ${slots}, i64 ${slot}`);
  return address;
}

/** The cell pointer a cell-tagged jsval word holds. */
function cellOf(host: Host, word: string): string {
  const B = host.B;
  const bits = B.tmp();
  const address = B.tmp();
  const cell = B.tmp();
  B.line(`${bits} = ptrtoint ptr ${word} to i64`);
  B.line(`${address} = and i64 ${bits}, ${JS_BITS.payloadMask}`);
  B.line(`${cell} = inttoptr i64 ${address} to ptr`);
  return cell;
}

/** A layout slot's word as an OWNED value of `type`. The slot holds a jsval
 * (scr_dyn.h): an immediate owns nothing, a cell is retained, and a string
 * or bigint word (which no store here writes) is boxed by the generic
 * rising entry. On a 32-bit target the word is the cell pointer itself. */
export function slotValue(host: Host, word: string, type: IrType): string {
  const B = host.B;
  const jsval = type.kind === "jsval";
  if (!jsImmediates(host)) return host.retainFrame(word, type);
  host.declare(`declare ptr @scr_dyn_new_num(double)`);
  host.declare(`declare ptr @scr_dyn_slot_take(ptr)`);
  const done = B.newLabel("slv.j");
  const incoming: string[] = [];
  const bits = B.tmp();
  const isDouble = B.tmp();
  B.line(`${bits} = ptrtoint ptr ${word} to i64`);
  B.line(`${isDouble} = icmp ult i64 ${bits}, ${JS_BITS.limit}`);
  const immediate = B.newLabel("slv.i");
  const heap = B.newLabel("slv.h");
  B.condBr(isDouble, immediate, heap);
  B.startBlock(immediate);
  if (jsval) {
    // The slot's doubles are canonical, so the word is the result as is.
    incoming.push(`[ ${word}, %${B.currentLabel()} ]`);
  } else {
    const d = B.tmp();
    const cell = B.tmp();
    B.line(`${d} = bitcast i64 ${bits} to double`);
    B.line(`${cell} = call ptr @scr_dyn_new_num(double ${d})`);
    incoming.push(`[ ${cell}, %${B.currentLabel()} ]`);
  }
  B.br(done);
  B.startBlock(heap);
  const tag = B.tmp();
  const isCell = B.tmp();
  B.line(`${tag} = lshr i64 ${bits}, 48`);
  B.line(`${isCell} = icmp eq i64 ${tag}, ${JS_TAGS.cell}`);
  const cellBlock = B.newLabel("slv.c");
  const otherBlock = B.newLabel("slv.o");
  B.condBr(isCell, cellBlock, otherBlock);
  B.startBlock(cellBlock);
  {
    const held = host.retainFrame(cellOf(host, word), DYN);
    incoming.push(`[ ${jsval ? cellWord(host, held) : held}, %${B.currentLabel()} ]`);
  }
  B.br(done);
  B.startBlock(otherBlock);
  {
    // undefined, null, false and true own nothing; a string or bigint word
    // needs a box, which the rising entry retains.
    const special = B.tmp();
    B.line(`${special} = icmp ult i64 ${tag}, ${JS_TAGS.cell}`);
    const keep = B.newLabel("slv.k");
    const box = B.newLabel("slv.b");
    B.condBr(special, keep, box);
    B.startBlock(keep);
    if (jsval) {
      incoming.push(`[ ${word}, %${B.currentLabel()} ]`);
    } else {
      const cell = B.tmp();
      B.line(`${cell} = call ptr @scr_dyn_slot_take(ptr ${word})`);
      incoming.push(`[ ${cell}, %${B.currentLabel()} ]`);
    }
    B.br(done);
    B.startBlock(box);
    const boxed = B.tmp();
    B.line(`${boxed} = call ptr @scr_dyn_slot_take(ptr ${word})`);
    incoming.push(`[ ${jsval ? cellWord(host, boxed) : boxed}, %${B.currentLabel()} ]`);
    B.br(done);
  }
  B.startBlock(done);
  const out = B.tmp();
  B.line(`${out} = phi ptr ${incoming.join(", ")}`);
  return out;
}

/** Stores the jsval `word` (borrowed; the slot takes its own reference)
 * into the layout slot at `address`, releasing the word it replaced. A
 * double or primitive immediate is written directly — the common store
 * allocates and calls nothing — and the rare heap word goes through
 * scr_js_slot_put, which retains a cell or boxes a string or bigint. */
export function slotStore(host: Host, address: string, word: string): void {
  const B = host.B;
  if (!jsImmediates(host)) {
    // The word is a cell pointer: the runtime takes the reference.
    host.declare(`declare void @scr_js_slot_put(ptr, ptr)`);
    B.line(`call void @scr_js_slot_put(ptr ${address}, ptr ${word})`);
    return;
  }
  const done = B.newLabel("sst.j");
  const bits = B.tmp();
  B.line(`${bits} = ptrtoint ptr ${word} to i64`);
  const immediate = B.tmp();
  B.line(`${immediate} = icmp ult i64 ${bits}, ${JS_BITS.cellTag}`);
  const write = B.newLabel("sst.w");
  const heap = B.newLabel("sst.h");
  B.condBr(immediate, write, heap);
  B.startBlock(heap);
  {
    // A cell word (a string or object the program read) is the common heap
    // store: retain it and store the word, as the runtime would, without the
    // call. Only a string or bigint *word* still needs the runtime's boxing.
    const heapTag = B.tmp();
    const heapCell = B.tmp();
    B.line(`${heapTag} = lshr i64 ${bits}, 48`);
    B.line(`${heapCell} = icmp eq i64 ${heapTag}, ${JS_TAGS.cell}`);
    const cellStore = B.newLabel("sst.c");
    const boxed = B.newLabel("sst.b");
    B.condBr(heapCell, cellStore, boxed);
    B.startBlock(cellStore);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    B.line(`call ptr @scr_dyn_retain_v(ptr ${cellOf(host, word)})`);
    const held = B.tmp();
    B.line(`${held} = load ptr, ptr ${address}`);
    B.line(`store ptr ${word}, ptr ${address}`);
    const heldBits = B.tmp();
    const heldTag = B.tmp();
    const heldCell = B.tmp();
    B.line(`${heldBits} = ptrtoint ptr ${held} to i64`);
    B.line(`${heldTag} = lshr i64 ${heldBits}, 48`);
    B.line(`${heldCell} = icmp eq i64 ${heldTag}, ${JS_TAGS.cell}`);
    const heldRelease = B.newLabel("sst.cr");
    B.condBr(heldCell, heldRelease, done);
    B.startBlock(heldRelease);
    B.line(`call void @scr_dyn_release_v(ptr ${cellOf(host, held)})`);
    B.br(done);
    B.startBlock(boxed);
    host.declare(`declare void @scr_js_slot_put(ptr, ptr)`);
    B.line(`call void @scr_js_slot_put(ptr ${address}, ptr ${word})`);
    B.br(done);
  }
  B.startBlock(write);
  // Write first and release after: a release can run a cycle collection,
  // and a slot that still referenced the value being released would be a
  // dangling edge during that pass. An immediate owns nothing, so only a
  // cell takes the release.
  const old = B.tmp();
  B.line(`${old} = load ptr, ptr ${address}`);
  B.line(`store ptr ${word}, ptr ${address}`);
  host.declare(`declare void @scr_dyn_release_v(ptr)`);
  const oldBits = B.tmp();
  const oldTag = B.tmp();
  const oldCell = B.tmp();
  B.line(`${oldBits} = ptrtoint ptr ${old} to i64`);
  B.line(`${oldTag} = lshr i64 ${oldBits}, 48`);
  B.line(`${oldCell} = icmp eq i64 ${oldTag}, ${JS_TAGS.cell}`);
  const release = B.newLabel("sst.r");
  B.condBr(oldCell, release, done);
  B.startBlock(release);
  B.line(`call void @scr_dyn_release_v(ptr ${cellOf(host, old)})`);
  B.br(done);
  B.startBlock(done);
}

/** Stores the dynamic value `cell` (borrowed) into the layout slot at
 * `address`, releasing the word it replaced. */
export function slotStoreCell(host: Host, address: string, cell: string): void {
  const B = host.B;
  host.declare(`declare void @scr_js_slot_put_dyn(ptr, ptr)`);
  B.line(`call void @scr_js_slot_put_dyn(ptr ${address}, ptr ${cell})`);
}

/** The inline part of a load site, entered for an ordinary object `d`:
 * tests the first `ways` cache entries (own properties, prototype hits when
 * `proto`, and absent keys when `absent` is given); each hit converts the
 * (borrowed) value with `result`, or makes undefined with `absent`, and
 * branches to `join`, recording its phi input. An entry whose layout matches
 * but whose prototype test fails falls through to the next entry, since
 * receivers of one layout with different prototypes each keep an entry
 * (scr_js_load_fill). Anything else branches to `miss`.
 *
 * An absent entry (target @scr_js_absent_layout) is tested as
 * scr_js_absent_hit tests it: the layout proves the receiver lacks the key
 * as an own property, and the entry holds only while the receiver's
 * prototype is the one the probe walked past (slot; null for none), that
 * prototype still has the layout it had then (so still lacks the key: an
 * added property, a delete, or dictionary mode changes or clears it) and
 * its own prototype is still null. Only get sites cache absent keys. */
function inlineLoad(
  host: Host,
  d: string,
  ic: string,
  ways: number,
  proto: boolean,
  absent: (() => string) | null,
  result: (word: string) => string,
  incoming: string[],
  join: string,
  miss: string,
): void {
  const B = host.B;
  if (ways === 0) {
    B.br(miss);
    return;
  }
  const shape = load(host, "ptr", d, 80); // v.obj.layout
  const present = B.tmp();
  B.line(`${present} = icmp ne ptr ${shape}, null`);
  let next = B.newLabel("ic.w");
  B.condBr(present, next, miss);
  for (let way = 0; way < ways; way++) {
    const base = way * 40;
    B.startBlock(next);
    next = way + 1 < ways ? B.newLabel("ic.w") : miss;
    const cached = load(host, "ptr", ic, base);
    const same = B.tmp();
    B.line(`${same} = icmp eq ptr ${shape}, ${cached}`);
    const matched = B.newLabel("ic.m");
    B.condBr(same, matched, next);
    B.startBlock(matched);
    const target = load(host, "ptr", ic, base + 8);
    const own = B.tmp();
    B.line(`${own} = icmp eq ptr ${target}, null`);
    const ownLabel = B.newLabel("ic.own");
    const protoLabel = proto ? B.newLabel("ic.proto") : next;
    const absentTest = absent !== null ? B.newLabel("ic.at") : protoLabel;
    B.condBr(own, ownLabel, absentTest);
    const hit = (holder: string): void => {
      const slot = load(host, "i64", ic, base + 32);
      const word = load(host, "ptr", slotAt(host, holder, slot), 0);
      const out = result(word);
      incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
      B.br(join);
    };
    B.startBlock(ownLabel);
    hit(d);
    if (absent !== null) {
      B.startBlock(absentTest);
      host.declare(`@scr_js_absent_layout = external constant i8`);
      const isAbsent = B.tmp();
      B.line(`${isAbsent} = icmp eq ptr ${target}, @scr_js_absent_layout`);
      const absentLabel = B.newLabel("ic.abs");
      B.condBr(isAbsent, absentLabel, protoLabel);
      B.startBlock(absentLabel);
      // The prototype the probe walked past (null for none) is the slot.
      const walked = load(host, "ptr", ic, base + 32);
      const parent = load(host, "ptr", d, 96);
      const walkedLinked = B.tmp();
      B.line(`${walkedLinked} = icmp eq ptr ${parent}, ${walked}`);
      const absentLinked = B.newLabel("ic.al");
      B.condBr(walkedLinked, absentLinked, next);
      B.startBlock(absentLinked);
      const none = B.tmp();
      B.line(`${none} = icmp eq ptr ${walked}, null`);
      const absentHit = B.newLabel("ic.ah");
      const absentWalk = B.newLabel("ic.aw");
      B.condBr(none, absentHit, absentWalk);
      B.startBlock(absentWalk);
      const walkedObject = B.newLabel("ic.ao");
      kindIs(host, walked, DYN_KIND.OBJ, walkedObject, next);
      B.startBlock(walkedObject);
      const walkedShape = load(host, "ptr", walked, 80);
      const recorded = load(host, "ptr", ic, base + 24);
      const unchanged = B.tmp();
      B.line(`${unchanged} = icmp eq ptr ${walkedShape}, ${recorded}`);
      const walkedSame = B.newLabel("ic.as");
      B.condBr(unchanged, walkedSame, next);
      B.startBlock(walkedSame);
      const beyond = load(host, "ptr", walked, 96);
      const ends = B.tmp();
      B.line(`${ends} = icmp eq ptr ${beyond}, null`);
      B.condBr(ends, absentHit, next);
      B.startBlock(absentHit);
      const out = absent();
      incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
      B.br(join);
    }
    if (!proto) continue;
    B.startBlock(protoLabel);
    const holder = load(host, "ptr", ic, base + 16);
    const prototype = load(host, "ptr", d, 96);
    const linked = B.tmp();
    B.line(`${linked} = icmp eq ptr ${prototype}, ${holder}`);
    const isLinked = B.newLabel("ic.pl");
    B.condBr(linked, isLinked, next);
    B.startBlock(isLinked);
    const holderObject = B.newLabel("ic.po");
    kindIs(host, holder, DYN_KIND.OBJ, holderObject, next);
    B.startBlock(holderObject);
    const holderShape = load(host, "ptr", holder, 80);
    const current = B.tmp();
    B.line(`${current} = icmp eq ptr ${holderShape}, ${target}`);
    const holderHit = B.newLabel("ic.ph");
    B.condBr(current, holderHit, next);
    B.startBlock(holderHit);
    hit(holder);
  }
}

/** undefined as an OWNED value of `type`, as slotValue gives it: its word
 * for a jsval, else the immortal undefined node, which owns nothing. */
function undefinedResult(host: Host, type: IrType): string {
  if (type.kind === "jsval") return `inttoptr (i64 ${JS_BITS.undefined} to ptr)`;
  host.declare(`declare ptr @scr_dyn_undefined()`);
  const cell = host.B.tmp();
  host.B.line(`${cell} = call ptr @scr_dyn_undefined()`);
  return cell;
}

/** The inline part of a store site that replaces an own data property,
 * entered for an ordinary object `d` outside an intact parse region:
 * tests the first `ways` cache entries; a hit calls `store` with the
 * address of the property's slot, which must end its block by
 * branching to the site's join. */
function inlineReplace(
  host: Host,
  d: string,
  ic: string,
  ways: number,
  store: (slot: string) => void,
  miss: string,
): void {
  const B = host.B;
  if (ways === 0) {
    B.br(miss);
    return;
  }
  const shape = load(host, "ptr", d, 80); // v.obj.layout
  const present = B.tmp();
  B.line(`${present} = icmp ne ptr ${shape}, null`);
  let next = B.newLabel("ic.w");
  B.condBr(present, next, miss);
  for (let way = 0; way < ways; way++) {
    const base = way * 40;
    B.startBlock(next);
    next = way + 1 < ways ? B.newLabel("ic.w") : miss;
    const cached = load(host, "ptr", ic, base);
    const target = load(host, "ptr", ic, base + 8);
    const same = B.tmp();
    const replace = B.tmp();
    const ok = B.tmp();
    B.line(`${same} = icmp eq ptr ${shape}, ${cached}`);
    B.line(`${replace} = icmp eq ptr ${target}, ${shape}`);
    B.line(`${ok} = and i1 ${same}, ${replace}`);
    const matched = B.newLabel("ic.m");
    B.condBr(ok, matched, next);
    B.startBlock(matched);
    const slot = load(host, "i64", ic, base + 32);
    store(slotAt(host, d, slot));
  }
}

/** A property value (a dyn cell, `owned` or borrowed from its entry) as
 * the site's result type, owned. A jsval result reads a number cell as an
 * immediate, so arithmetic on it takes no reference and a later store can
 * update an unshared number cell in place; any other cell is carried under
 * the cell tag. */
export function asResult(host: Host, cell: string, e: IrExpr, owned: boolean | string): string {
  const B = host.B;
  /** Retains the cell unless the caller owns it. */
  const hold = (): string => {
    if (owned === true) return cell;
    if (owned === false) return host.retainFrame(cell, DYN);
    const borrowed = B.newLabel("icr.b");
    const done = B.newLabel("icr.h");
    const from = B.currentLabel();
    B.condBr(owned, done, borrowed);
    B.startBlock(borrowed);
    const retained = host.retainFrame(cell, DYN);
    const retainedEnd = B.currentLabel();
    B.br(done);
    B.startBlock(done);
    const held = B.tmp();
    B.line(`${held} = phi ptr [ ${cell}, %${from} ], [ ${retained}, %${retainedEnd} ]`);
    return held;
  };
  if (e.type.kind !== "jsval") return hold();
  const number = B.newLabel("icr.num");
  const other = B.newLabel("icr.cell");
  const join = B.newLabel("icr.j");
  kindIs(host, cell, DYN_KIND.NUM, number, other);
  B.startBlock(number);
  const d = load(host, "double", cell, 16);
  const raw = B.tmp();
  const nan = B.tmp();
  const bits = B.tmp();
  B.line(`${raw} = bitcast double ${d} to i64`);
  B.line(`${nan} = fcmp uno double ${d}, ${d}`);
  B.line(`${bits} = select i1 ${nan}, i64 ${JS_BITS.canonicalNan}, i64 ${raw}`);
  const immediate = B.tmp();
  B.line(`${immediate} = inttoptr i64 ${bits} to ptr`);
  if (owned === true) {
    host.releaseFrame(cell, DYN);
  } else if (owned !== false) {
    const release = B.newLabel("icr.r");
    const released = B.newLabel("icr.rd");
    B.condBr(owned, release, released);
    B.startBlock(release);
    host.releaseFrame(cell, DYN);
    B.br(released);
    B.startBlock(released);
  }
  const numberEnd = B.currentLabel();
  B.br(join);
  B.startBlock(other);
  const held = hold();
  const cellBits = B.tmp();
  const word = B.tmp();
  const tagged = B.tmp();
  B.line(`${cellBits} = ptrtoint ptr ${held} to i64`);
  B.line(`${word} = or i64 ${cellBits}, ${JS_BITS.cellTag}`);
  B.line(`${tagged} = inttoptr i64 ${word} to ptr`);
  const otherEnd = B.currentLabel();
  B.br(join);
  B.startBlock(join);
  const out = B.tmp();
  B.line(`${out} = phi ptr [ ${immediate}, %${numberEnd} ], [ ${tagged}, %${otherEnd} ]`);
  return out;
}

/** The helper call of a site's slow path, with the site's evaluated
 * (borrowed) arguments. Ordinary parameters take a reference; borrowed
 * ones lend it. Returns the owned result, or "" for a void helper. */
export function helperCall(
  host: Host,
  e: ExprOf<"call">,
  callee: IrFunction,
  args: LlValue[],
): string {
  const B = host.B;
  const borrowed = host.callLifetimes.borrowed.get(e.callee);
  const argList = args
    .map((a, i) => {
      const type = callee.params[i]!.type;
      const value = borrowed?.has(i) ? a.name : host.retainFrame(a.name, a.type);
      return `${host.llType(type)} ${value}`;
    })
    .join(", ");
  const target = `@${borrowed ? mangleBorrowedFunction(e.callee) : host.callTarget(e.callee)}`;
  // The helper is the site's cold path: keep its body out of line.
  if (e.type.kind === "void") {
    B.line(`call void ${target}(${argList}) noinline cold`);
    if (host.mayThrow.has(e.callee)) host.emitPendingCheck();
    return "";
  }
  let t = B.tmp();
  B.line(`${t} = call ${host.llType(e.type)} ${target}(${argList}) noinline cold`);
  if (host.mayThrow.has(e.callee)) host.emitPendingCheck();
  if (borrowed && host.borrowedReturns.has(e.callee)) t = host.retainFrame(t, e.type);
  return t;
}

function keyString(host: Host, key: string, e: IrExpr): string {
  return host.emitExpr({ kind: "strLit", value: key, type: STRING, loc: e.loc }).name;
}

/** A class instance's answer that a read helper gives by loading one
 * declared field: the branch `if (dyn.typedRefIs(p, KEY)) { r =
 * dynCheck(p); return [js.fromDyn](fieldGet C.f(r)) }`. */
interface CapsuleRead {
  key: string;
  className: string;
  field: string;
}

/** The class branches of a read helper that a site can answer inline for
 * capsules (class instances boxed as dyn values), or none.
 *
 * The helper first normalizes its receiver (`%dyn.class.normalize`
 * reboxes a capsule keyed with a base class whose instance belongs to a
 * subclass), then tests each class branch in turn. The site loads the
 * field of a capsule whose key is a branch's key without normalizing, so
 * a branch qualifies only when every subclass the normalization can
 * rebox its key to has a branch that loads the same field from the same
 * slot of a layout that extends the class's. Every other capsule, and
 * every helper or normalization of another form, keeps the helper. */
function capsuleReads(host: Host, helper: IrFunction): CapsuleRead[] {
  const receiver = helper.params[0]?.localId;
  if (receiver === undefined || helper.params.length !== 1) return [];
  const reads = new Map<string, CapsuleRead | null>();
  for (const stmt of tableBranches(helper.body)) {
    if (normalizes(stmt, receiver)) continue;
    if (stmt.kind !== "if" || stmt.else_ !== null) break;
    if (notCapsule(stmt.cond, receiver)) continue;
    const key = brandKey(stmt.cond, receiver);
    if (key === null) return [];
    if (!reads.has(key)) reads.set(key, capsuleRead(stmt, receiver, key));
  }
  const reboxes = normalizationTargets(host);
  if (reboxes === null) return [];
  const out: CapsuleRead[] = [];
  for (const read of reads.values()) {
    if (read === null || !plainField(host, read.className, read.field)) continue;
    const targets = reboxes.get(read.key) ?? [];
    const same = targets.every((target) => {
      const other = reads.get(`object:${target}`);
      return (
        other != null &&
        other.field === read.field &&
        plainField(host, target, read.field) &&
        extendsLayout(host, target, read.className, read.field)
      );
    });
    if (same) out.push(read);
  }
  return out;
}

/** A class table's branches in the order a receiver that matches none of
 * them reaches their guards: the statements of the body, with a
 * `dyn.classHash` switch replaced by its cases' branches and a class-case
 * switch by the branches it was built from. A capsule whose
 * key is a branch's selects that case, whose guard is then true, so the
 * site can treat the branches as the chain they were lowered from. */
function tableBranches(body: readonly IrStmt[]): readonly IrStmt[] {
  if (!body.some((stmt) => isClassHashSwitch(stmt) || isClassCaseDispatch(stmt))) return body;
  const branches: IrStmt[] = [];
  for (const stmt of body) {
    // A class-case switch selects one of its branches by the receiver's
    // key with the exact test each branch was guarded by.
    if (isClassCaseDispatch(stmt)) branches.push(...classCaseBranches(stmt));
    else if (isClassHashSwitch(stmt)) {
      // A case of branches that can complete ends with a `break`.
      for (const { body: caseBody } of stmt.cases)
        for (const branch of caseBody) if (branch.kind !== "break") branches.push(branch);
    } else branches.push(stmt);
  }
  return branches;
}

/** The switch the compiler builds over a generated class table's branches
 * (frontend/lowering/class-dynamic-dispatch.ts). */
function isClassHashSwitch(stmt: IrStmt): stmt is IrStmt & { kind: "switch" } {
  return (
    stmt.kind === "switch" &&
    stmt.disc.kind === "libCall" &&
    (stmt.disc.fn === "dyn.classHash" || stmt.disc.fn === "dyn.classValueHash")
  );
}

/** `p = %dyn.class.normalize(p)`. */
function normalizes(stmt: IrStmt, receiver: string): boolean {
  return (
    stmt.kind === "assign" &&
    stmt.localId === receiver &&
    stmt.value.kind === "call" &&
    stmt.value.callee === "%dyn.class.normalize" &&
    stmt.value.args.length === 1 &&
    isLocal(stmt.value.args[0]!, receiver)
  );
}

/** `!classCapsule(p)`: false for every capsule of a compiled class, so a
 * capsule never enters the branch it guards. */
function notCapsule(cond: IrExpr, receiver: string): boolean {
  return (
    cond.kind === "dynTest" &&
    cond.test === "classCapsule" &&
    cond.negated === true &&
    isLocal(cond.value, receiver)
  );
}

function isLocal(e: IrExpr, id: string): boolean {
  return e.kind === "varRef" && e.localId === id;
}

/** The capsule key `dyn.typedRefIs(p, "object:C")` tests, or null. */
function brandKey(cond: IrExpr, receiver: string): string | null {
  if (cond.kind !== "libCall" || cond.fn !== "dyn.typedRefIs" || cond.args.length !== 2)
    return null;
  const [value, key] = cond.args;
  if (!isLocal(value!, receiver) || key?.kind !== "strLit" || !key.value.startsWith("object:"))
    return null;
  return key.value;
}

/** The field a class branch loads, or null for a branch of another form. */
function capsuleRead(
  branch: IrStmt & { kind: "if" },
  receiver: string,
  key: string,
): CapsuleRead | null {
  const [decl, ret] = branch.then;
  if (branch.then.length !== 2 || decl?.kind !== "varDecl" || ret?.kind !== "return") return null;
  if (decl.init?.kind !== "dynCheck" || !isLocal(decl.init.value, receiver)) return null;
  let value = ret.value;
  if (value?.kind === "libCall" && value.fn === "js.fromDyn" && value.args.length === 1)
    value = value.args[0]!;
  if (value?.kind !== "fieldGet" || !isLocal(value.obj, decl.localId)) return null;
  if (key !== `object:${value.className}`) return null;
  return { key, className: value.className, field: value.field };
}

/** For each capsule key `%dyn.class.normalize` reboxes, the classes it
 * may rebox to; null when the normalization has another form. */
function normalizationTargets(host: Host): Map<string, string[]> | null {
  const targets = new Map<string, string[]>();
  const normalize = host.fnByName.get(CLASS_NORMALIZER);
  if (normalize === undefined) return targets;
  const value = normalize.params[0]?.localId;
  if (value === undefined) return null;
  for (const stmt of tableBranches(normalize.body)) {
    if (stmt.kind === "return") {
      if (stmt.value !== null && isLocal(stmt.value, value)) continue;
      return null;
    }
    if (stmt.kind !== "if" || stmt.else_ !== null) return null;
    if (notCapsule(stmt.cond, value)) continue;
    const key = brandKey(stmt.cond, value);
    if (key === null) return null;
    const [decl, ...checks] = stmt.then;
    if (decl?.kind !== "varDecl" || decl.init?.kind !== "dynCheck") return null;
    const into = targets.get(key) ?? [];
    for (const check of checks) {
      if (
        check.kind !== "if" ||
        check.else_ !== null ||
        check.cond.kind !== "instanceOf" ||
        !isLocal(check.cond.value, decl.localId)
      )
        return null;
      into.push(check.cond.className);
    }
    targets.set(key, into);
  }
  return targets;
}

/** A declared field of a compiled class that holds a plain dyn cell
 * pointer or a jsval word (ir/jsval-fields.ts): not compact, compressed,
 * int32 or an inline union. */
function plainField(host: Host, className: string, field: string): boolean {
  const meta = host.classMeta.get(className);
  if (meta === undefined || meta.compact) return false;
  const decl = meta.def.fields.find((f) => f.name === field);
  if (decl === undefined || (decl.type.kind !== "dyn" && decl.type.kind !== "jsval")) return false;
  if (classFieldIndex(meta, field, "compressed").compressed) return false;
  return (
    !host.int32Slots.isField(className, field) && !host.inlineUnions.classField(className, field)
  );
}

/** Whether `sub`'s layout starts with `base`'s through `field`: the same
 * header and the same fields in the same slots, so a load through
 * `base`'s struct reads `sub`'s field. */
function extendsLayout(host: Host, sub: string, base: string, field: string): boolean {
  const a = host.classMeta.get(base);
  const b = host.classMeta.get(sub);
  if (a === undefined || b === undefined || b.compact) return false;
  if (classFieldBase(a) !== classFieldBase(b)) return false;
  const end = a.def.fields.findIndex((f) => f.name === field);
  if (end < 0 || end >= b.def.fields.length) return false;
  for (let i = 0; i <= end; i++) {
    const x = a.def.fields[i]!;
    const y = b.def.fields[i]!;
    if (x.name !== y.name || x.type.kind !== y.type.kind) return false;
  }
  return (
    classFieldIndex(a, field, "compressed").index === classFieldIndex(b, field, "compressed").index
  );
}

/** The inline part of a read site for a capsule `d`: a capsule whose key
 * is one of `reads`' keys answers with the (borrowed) field cell, branching
 * to `join` and recording its phi input; anything else, including a field
 * not yet set, branches to `miss`. A jsval field's word, which is never
 * unset, answers through `word` as a layout slot's does. */
function inlineCapsuleLoad(
  host: Host,
  d: string,
  reads: readonly CapsuleRead[],
  result: (cell: string) => string,
  word: (word: string) => string,
  incoming: string[],
  join: string,
  miss: string,
): void {
  const B = host.B;
  const capsule = B.newLabel("icc.cap");
  kindIs(host, d, DYN_KIND.TYPED_REF, capsule, miss);
  B.startBlock(capsule);
  // Capsules boxed by this program share its key constants.
  const key = load(host, "ptr", d, 40);
  let next = B.newLabel("icc.k");
  B.br(next);
  reads.forEach((read, i) => {
    B.startBlock(next);
    next = i + 1 < reads.length ? B.newLabel("icc.k") : miss;
    const same = B.tmp();
    B.line(`${same} = icmp eq ptr ${key}, ${host.cstr(read.key)}`);
    const matched = B.newLabel("icc.m");
    B.condBr(same, matched, next);
    B.startBlock(matched);
    const instance = load(host, "ptr", d, 16);
    const { ptr } = host.classFieldPtr(instance, read.className, read.field);
    const cell = B.tmp();
    B.line(`${cell} = load ptr, ptr ${ptr}`);
    if (
      host.classMeta.get(read.className)?.def.fields.find((f) => f.name === read.field)?.type
        .kind === "jsval"
    ) {
      incoming.push(`[ ${word(cell)}, %${B.currentLabel()} ]`);
      B.br(join);
      return;
    }
    const set = B.tmp();
    B.line(`${set} = icmp ne ptr ${cell}, null`);
    const hit = B.newLabel("icc.hit");
    B.condBr(set, hit, miss);
    B.startBlock(hit);
    incoming.push(`[ ${result(cell)}, %${B.currentLabel()} ]`);
    B.br(join);
  });
}

/** A class instance's answer that a method dispatch helper gives by
 * calling one compiled method: the branch `if (dyn.typedRefIs(p, KEY)) {
 * M(R, p1, ..., pn); return [js.fromDyn](p) }` of a method that returns
 * its receiver, or `{ return [js.fromDyn](M(R, p1, ..., pn)) }`, with R
 * `dynCheck(p)` or an upcast of it. */
interface CapsuleCall {
  key: string;
  className: string;
  method: string;
  /** The branch returns the receiver after the call. */
  returnsReceiver: boolean;
}

/** A call of a method dispatch helper `%dyn.class.call.N(receiver,
 * %dyn.class.callback.N(receiver), args..., calleeName)` whose class
 * branches a site can call inline. */
export interface CapsuleCallSite {
  callback: IrFunction;
  calls: CapsuleCall[];
}

/** The capsule call site a call from dynamic-tier code is, or null.
 *
 * The helper normalizes its receiver like a read helper, then tests each
 * class branch; the callback the site calls before evaluating the
 * arguments resolves own function-valued properties of bag classes. A
 * capsule whose key is a branch's key calls the branch's method directly
 * when the branch qualifies under capsuleReads' rule (every subclass the
 * normalization can rebox the key to has a branch calling the same
 * method) and the callback has no branch for the key or any of those
 * subclasses, so it answers undefined for the capsule without effects.
 * Module initializers call this way only inside loops (jsIcMethodSites). */
export function capsuleCallSite(
  host: Host,
  e: ExprOf<"call">,
  helper: IrFunction,
): CapsuleCallSite | null {
  if (!jsIcMethods(host) || !helper.name.startsWith("%dyn.class.call.")) return null;
  if (helper.async !== undefined || helper.generator !== undefined) return null;
  if (e.type.kind !== "jsval" && e.type.kind !== "dyn") return null;
  const { params } = helper;
  const arity = params.length - 3;
  if (
    arity < 0 ||
    e.args.length !== params.length ||
    params[1]!.localId !== "p.callback" ||
    params[params.length - 1]!.localId !== "p.calleeName" ||
    params.slice(2, -1).some((p, i) => p.localId !== `p.${i + 1}`)
  )
    return null;
  const [receiver, resolve] = e.args;
  if (
    receiver?.kind !== "varRef" ||
    resolve?.kind !== "call" ||
    resolve.args.length !== 1 ||
    !isLocal(resolve.args[0]!, receiver.localId)
  )
    return null;
  const callback = host.fnByName.get(resolve.callee);
  if (callback === undefined || callback.params.length !== 1) return null;
  const resolved = callbackKeys(callback);
  if (resolved === null) return null;
  const branches = new Map<string, CapsuleCall | null>();
  const self = params[0]!.localId;
  for (const stmt of tableBranches(helper.body)) {
    if (normalizes(stmt, self)) continue;
    if (stmt.kind !== "if" || stmt.else_ !== null) break;
    if (notCapsule(stmt.cond, self) || classObjectTest(stmt.cond, self)) continue;
    const key = brandKey(stmt.cond, self);
    if (key === null) return null;
    if (!branches.has(key)) branches.set(key, capsuleCall(host, stmt, self, key, arity));
  }
  const reboxes = normalizationTargets(host);
  if (reboxes === null) return null;
  const calls: CapsuleCall[] = [];
  for (const call of branches.values()) {
    if (call === null) continue;
    const targets = reboxes.get(call.key) ?? [];
    if (resolved.has(call.key) || targets.some((t) => resolved.has(`object:${t}`))) continue;
    const same = targets.every((target) => {
      const other = branches.get(`object:${target}`);
      return (
        other != null &&
        other.method === call.method &&
        other.returnsReceiver === call.returnsReceiver
      );
    });
    if (same) calls.push(call);
  }
  return calls.length > 0 ? { callback, calls } : null;
}

/** The capsule keys a dispatch callback has branches for, or null when
 * its body has another form: the normalization, branches on capsule or
 * class-object tests, and a final return of undefined. */
function callbackKeys(callback: IrFunction): Set<string> | null {
  const value = callback.params[0]!.localId;
  const keys = new Set<string>();
  const body = tableBranches(callback.body);
  for (let i = 0; i < body.length; i++) {
    const stmt = body[i]!;
    if (normalizes(stmt, value)) continue;
    if (stmt.kind === "if" && stmt.else_ === null) {
      if (notCapsule(stmt.cond, value) || classObjectTest(stmt.cond, value)) continue;
      const key = brandKey(stmt.cond, value);
      if (key === null) return null;
      keys.add(key);
      continue;
    }
    if (i === body.length - 1 && stmt.kind === "return" && returnsUndefined(stmt.value))
      return keys;
    return null;
  }
  return null;
}

/** `dyn.classIs(p, "classval:C")`: true only for a class object, never
 * for a capsule. */
function classObjectTest(cond: IrExpr, receiver: string): boolean {
  return (
    cond.kind === "libCall" &&
    cond.fn === "dyn.classIs" &&
    cond.args.length === 2 &&
    isLocal(cond.args[0]!, receiver)
  );
}

function returnsUndefined(value: IrExpr | null): boolean {
  if (value?.kind === "libCall" && value.fn === "js.fromDyn" && value.args.length === 1)
    value = value.args[0]!;
  return (
    value?.kind === "dynFrom" && value.value.kind === "unitLit" && value.value.unit === "undefined"
  );
}

/** The method a class branch calls, or null for a branch of another
 * form. */
function capsuleCall(
  host: Host,
  branch: IrStmt & { kind: "if" },
  receiver: string,
  key: string,
  arity: number,
): CapsuleCall | null {
  const [first, second] = branch.then;
  let call: IrExpr | null | undefined;
  let returnsReceiver: boolean;
  if (branch.then.length === 2 && first?.kind === "exprStmt" && second?.kind === "return") {
    call = first.expr;
    let value = second.value;
    if (value?.kind === "libCall" && value.fn === "js.fromDyn" && value.args.length === 1)
      value = value.args[0]!;
    if (value === null || !isLocal(value, receiver) || call.type.kind !== "void") return null;
    returnsReceiver = true;
  } else if (branch.then.length === 1 && first?.kind === "return") {
    call = first.value;
    if (call?.kind === "libCall" && call.fn === "js.fromDyn" && call.args.length === 1)
      call = call.args[0]!;
    returnsReceiver = false;
  } else return null;
  if (call?.kind !== "call" || call.args.length !== arity + 1) return null;
  let self = call.args[0]!;
  if (self.kind === "upcast") self = self.value;
  if (self.kind !== "dynCheck" || !isLocal(self.value, receiver) || self.type.kind !== "object")
    return null;
  if (key !== `object:${self.type.className}`) return null;
  if (!call.args.slice(1).every((a, i) => isLocal(a, `p.${i + 1}`))) return null;
  if (!plainMethod(host, call.callee, returnsReceiver)) return null;
  return { key, className: self.type.className, method: call.callee, returnsReceiver };
}

/** A method the site can call with the ordinary or borrowed ABI and a
 * dyn, jsval or void result. */
function plainMethod(host: Host, name: string, returnsReceiver: boolean): boolean {
  const fn = host.fnByName.get(name);
  if (fn === undefined || fn.async !== undefined || fn.generator !== undefined) return false;
  if (fn.captures !== undefined) return false;
  if (host.int32Abis.has(name)) return false;
  if (dispatchesCall(host.integerClones, host.currentFunctionName, name)) return false;
  const result = fn.returnType.kind;
  return returnsReceiver ? result === "void" : result === "dyn" || result === "jsval";
}

/** A call of a method dispatch helper from dynamic-tier code whose class
 * branches qualify (capsuleCallSite). A capsule with one of their keys
 * skips the callback (it answers undefined for it) and calls the
 * branch's method with the capsule's instance; anything else calls the
 * callback before the arguments and then the helper, as the plain call
 * does. The arguments are evaluated once, after the callback. */
export function emitCapsuleCall(
  host: Host,
  e: ExprOf<"call">,
  helper: IrFunction,
  site: CapsuleCallSite,
): LlValue {
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  const capsule = B.newLabel("iccall.cap");
  const resolve = B.newLabel("iccall.cb");
  const evaluate = B.newLabel("iccall.args");
  const matched = site.calls.map(() => B.newLabel("iccall.k"));
  kindIs(host, receiver.name, DYN_KIND.TYPED_REF, capsule, resolve);
  B.startBlock(capsule);
  // Capsules boxed by this program share its key constants.
  const key = load(host, "ptr", receiver.name, 40);
  site.calls.forEach((call, i) => {
    const same = B.tmp();
    B.line(`${same} = icmp eq ptr ${key}, ${host.cstr(call.key)}`);
    const next = i + 1 < site.calls.length ? B.newLabel("iccall.t") : resolve;
    B.condBr(same, matched[i]!, next);
    if (next !== resolve) B.startBlock(next);
  });
  for (const label of matched) {
    B.startBlock(label);
    B.br(evaluate);
  }
  B.startBlock(resolve);
  const resolved = helperCall(host, e.args[1] as ExprOf<"call">, site.callback, [receiver]);
  const resolveEnd = B.currentLabel();
  B.br(evaluate);
  B.startBlock(evaluate);
  // The branch a capsule takes, or -1 for the helper.
  const branch = B.tmp();
  const branches = matched.map((label, i) => `[ ${i}, %${label} ]`);
  B.line(`${branch} = phi i32 ${[...branches, `[ -1, %${resolveEnd} ]`].join(", ")}`);
  // The callback's result for an inline capsule is never read: undefined
  // for a jsval result, null for a dyn one.
  const unread =
    site.callback.returnType.kind === "jsval"
      ? `inttoptr (i64 ${JS_BITS.undefined} to ptr)`
      : "null";
  const cb = B.tmp();
  const cbIn = matched.map((label) => `[ ${unread}, %${label} ]`);
  B.line(`${cb} = phi ptr ${[...cbIn, `[ ${resolved}, %${resolveEnd} ]`].join(", ")}`);
  host.own({ name: cb, type: site.callback.returnType });
  const rest = e.args.slice(2).map((a) => emitBorrowedInput(host, a));
  const slow = B.newLabel("iccall.slow");
  const join = B.newLabel("iccall.j");
  const calls = site.calls.map(() => B.newLabel("iccall.m"));
  const cases = calls.map((label, i) => `i32 ${i}, label %${label}`).join(" ");
  B.terminate(`switch i32 ${branch}, label %${slow} [ ${cases} ]`);
  const incoming: string[] = [];
  site.calls.forEach((call, i) => {
    B.startBlock(calls[i]!);
    const instance = load(host, "ptr", receiver.name, 16);
    const self: LlValue = { name: instance, type: { kind: "object", className: call.className } };
    const result = methodCall(host, call.method, [self, ...rest.slice(0, -1)]);
    let out: string;
    if (call.returnsReceiver) {
      const held = host.retainFrame(receiver.name, DYN);
      out = e.type.kind === "jsval" ? cellWord(host, held) : held;
    } else {
      const returned = host.fnByName.get(call.method)!.returnType;
      out = returned.kind === e.type.kind ? result : asResult(host, result, e, true);
    }
    incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
    B.br(join);
  });
  B.startBlock(slow);
  const result = helperCall(host, e, helper, [
    receiver,
    { name: cb, type: site.callback.returnType },
    ...rest,
  ]);
  incoming.push(`[ ${result}, %${B.currentLabel()} ]`);
  B.br(join);
  B.startBlock(join);
  const out = B.tmp();
  B.line(`${out} = phi ptr ${incoming.join(", ")}`);
  return host.own({ name: out, type: e.type });
}

/** A held cell as a jsval word. */
function cellWord(host: Host, cell: string): string {
  const B = host.B;
  const bits = B.tmp();
  const word = B.tmp();
  const tagged = B.tmp();
  B.line(`${bits} = ptrtoint ptr ${cell} to i64`);
  B.line(`${word} = or i64 ${bits}, ${JS_BITS.cellTag}`);
  B.line(`${tagged} = inttoptr i64 ${word} to ptr`);
  return tagged;
}

/** A direct call of a compiled method with the site's evaluated
 * (borrowed) arguments, as helperCall passes them. Returns the owned
 * result, or "" for a void method. */
function methodCall(host: Host, name: string, args: LlValue[]): string {
  const B = host.B;
  const method = host.fnByName.get(name)!;
  const borrowed = host.callLifetimes.borrowed.get(name);
  const argList = args
    .map((a, i) => {
      const type = method.params[i]!.type;
      const value = borrowed?.has(i) ? a.name : host.retainFrame(a.name, type);
      return `${host.llType(type)} ${value}`;
    })
    .join(", ");
  const target = `@${borrowed ? mangleBorrowedFunction(name) : host.callTarget(name)}`;
  if (method.returnType.kind === "void") {
    const invoked = host.emitDirectCall(`call void ${target}(${argList})`, name);
    if (!invoked && host.mayThrow.has(name)) host.emitPendingCheck();
    return "";
  }
  let t = B.tmp();
  const invoked = host.emitDirectCall(
    `${t} = call ${host.llType(method.returnType)} ${target}(${argList})`,
    name,
  );
  if (!invoked && host.mayThrow.has(name)) host.emitPendingCheck();
  if (borrowed && host.borrowedReturns.has(name)) t = host.retainFrame(t, method.returnType);
  return t;
}

/** Emits a call to a classified helper as a cache site. */
export function emitJsIcCall(
  host: Host,
  e: ExprOf<"call">,
  callee: IrFunction,
  site: JsIcSite,
): LlValue {
  switch (site.kind) {
    case "get":
      return emitGet(host, e, callee, site.key);
    case "set":
      return emitSet(host, e, callee, site.key);
    case "keyed":
      return emitKeyed(host, e, callee);
    case "keyedSet":
      return emitKeyedSet(host, e, callee);
    case "namedSet":
      return emitNamedSet(host, e, callee, site.write);
  }
}

function emitGet(host: Host, e: ExprOf<"call">, callee: IrFunction, key: string): LlValue {
  // A member of a guard group reads through the group's entry (js-groups.ts)
  // unless its guard is not in effect here.
  const grouped = emitGroupedGet(host, e, callee);
  if (grouped !== null) return grouped;
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  const name = keyString(host, key, e);
  const ic = sitePointer(host);
  const object = B.newLabel("icg.obj");
  const probe = B.newLabel("icg.probe");
  const slow = B.newLabel("icg.slow");
  const join = B.newLabel("icg.j");
  const incoming: string[] = [];
  if (key === "length") {
    // An array's length is its element count (the generic read answers
    // it before any property table).
    const array = B.newLabel("icg.arr");
    const other = B.newLabel("icg.other");
    kindIs(host, receiver.name, DYN_KIND.ARR, array, other);
    B.startBlock(array);
    const len = load(host, "i64", receiver.name, arrLengthOffset(host));
    const count = B.tmp();
    B.line(`${count} = uitofp i64 ${len} to double`);
    incoming.push(`[ ${numberResult(host, count, e)}, %${B.currentLabel()} ]`);
    B.br(join);
    B.startBlock(other);
    // So is the length of a native array passed in from typed code.
    const rest = B.newLabel("icg.rest");
    const arr = nativeArray(host, receiver.name, rest);
    const native = load(host, "i32", arr, 8);
    const nativeCount = B.tmp();
    B.line(`${nativeCount} = uitofp i32 ${native} to double`);
    incoming.push(`[ ${numberResult(host, nativeCount, e)}, %${B.currentLabel()} ]`);
    B.br(join);
    B.startBlock(rest);
    // A string's length is its UTF-16 unit count, which sc_str_utf16_len
    // (string-reads.ts) answers inline for proven-ASCII strings; the helper
    // would reach the same count through the property lookup.
    const text = B.newLabel("icg.str");
    const notText = B.newLabel("icg.nstr");
    kindIs(host, receiver.name, DYN_KIND.STR, text, notText);
    B.startBlock(text);
    const str = load(host, "ptr", receiver.name, 16);
    host.declare(STRING_UTF16_LEN_DECL);
    const units = B.tmp();
    B.line(`${units} = call double @sc_str_utf16_len(ptr ${str})`);
    incoming.push(`[ ${numberResult(host, units, e)}, %${B.currentLabel()} ]`);
    B.br(join);
    B.startBlock(notText);
  }
  // Inline hits (borrowed values) and probe hits (owned ones) share one
  // conversion to the result type.
  const hit = B.newLabel("icg.hit");
  const hits: string[] = [];
  const reads = capsuleReads(host, callee);
  const other = reads.length > 0 ? B.newLabel("icg.other") : probe;
  kindIs(host, receiver.name, DYN_KIND.OBJ, object, other);
  B.startBlock(object);
  inlineLoad(
    host,
    receiver.name,
    ic,
    INLINE_WAYS,
    INLINE_PROTO,
    () => undefinedResult(host, e.type),
    (word) => slotValue(host, word, e.type),
    hits,
    hit,
    probe,
  );
  if (reads.length > 0) {
    B.startBlock(other);
    inlineCapsuleLoad(
      host,
      receiver.name,
      reads,
      (cell) => asResult(host, cell, e, false),
      (word) => slotValue(host, word, e.type),
      hits,
      hit,
      probe,
    );
  }
  B.startBlock(probe);
  // The read's probe also answers keys the receiver's plain chain lacks.
  // Only `length` and `next` reads can be answered for a native array or
  // iterator, so only those sites take the probe that tests them.
  const probeFn =
    key === "length" || key === "next" ? "scr_js_get_probe_native" : "scr_js_get_probe";
  host.declare(`declare ptr @${probeFn}(ptr, ptr, ptr)`);
  const probed = B.tmp();
  B.line(`${probed} = call ptr @${probeFn}(ptr ${receiver.name}, ptr ${name}, ptr ${ic})`);
  const found = B.tmp();
  B.line(`${found} = icmp ne ptr ${probed}, null`);
  // Every inline hit and the probe's answer is converted to an owned value
  // of the site's type here, so the hit's phi needs no ownership bit. The
  // conversion reads the probe's cell, so it runs only once `found` holds.
  const probeHit = B.newLabel("icg.h");
  B.condBr(found, probeHit, slow);
  B.startBlock(probeHit);
  {
    const out = asResult(host, probed, e, true);
    hits.push(`[ ${out}, %${B.currentLabel()} ]`);
  }
  B.br(hit);
  B.startBlock(hit);
  const cell = B.tmp();
  B.line(`${cell} = phi ptr ${hits.join(", ")}`);
  incoming.push(`[ ${cell}, %${B.currentLabel()} ]`);
  B.br(join);
  B.startBlock(slow);
  const result = helperCall(host, e, callee, [receiver]);
  incoming.push(`[ ${result}, %${B.currentLabel()} ]`);
  B.br(join);
  B.startBlock(join);
  const out = B.tmp();
  B.line(`${out} = phi ptr ${incoming.join(", ")}`);
  return host.own({ name: out, type: e.type });
}

/** A number as the site's result type: an immediate for a jsval result,
 * a fresh cell (as the generic read makes) for a dyn one. */
function numberResult(host: Host, d: string, e: IrExpr): string {
  const B = host.B;
  if (e.type.kind === "jsval") {
    // Counts are never NaN: the bits are the word.
    const bits = B.tmp();
    const word = B.tmp();
    B.line(`${bits} = bitcast double ${d} to i64`);
    B.line(`${word} = inttoptr i64 ${bits} to ptr`);
    return word;
  }
  host.declare(`declare ptr @scr_dyn_new_num(double)`);
  const cell = B.tmp();
  B.line(`${cell} = call ptr @scr_dyn_new_num(double ${d})`);
  return cell;
}

/** The jsval word of a store's value when the jsval pass left one: the
 * operand of `js.toDyn`. The word of a double is its bits with NaN
 * canonicalized, the same word the pass carries for it. */
function storeWord(host: Host, value: IrExpr): string | null {
  const B = host.B;
  if (value.kind === "libCall" && value.fn === "js.toDyn")
    return host.emitExpr(value.args[0]!).name;
  // A static number or boolean boxed for the store (ir/jsval.ts's
  // STATIC_SOURCES): its jsval word is built here, so the slot takes the
  // immediate and nothing is boxed on the fast path.
  if (value.kind !== "dynFrom" || value.liveRef !== undefined || value.fnName !== undefined)
    return null;
  const source = value.value;
  if (source.type.kind === "f64") {
    const d = host.emitExpr(source).name;
    const bits = B.tmp();
    const nan = B.tmp();
    const canonical = B.tmp();
    const word = B.tmp();
    B.line(`${bits} = bitcast double ${d} to i64`);
    B.line(`${nan} = fcmp uno double ${d}, ${d}`);
    B.line(`${canonical} = select i1 ${nan}, i64 ${JS_BITS.canonicalNan}, i64 ${bits}`);
    B.line(`${word} = inttoptr i64 ${canonical} to ptr`);
    return word;
  }
  if (source.type.kind === "bool") {
    const b = host.emitExpr(source).name;
    const bits = B.tmp();
    const word = B.tmp();
    B.line(`${bits} = select i1 ${b}, i64 ${JS_BITS.true}, i64 ${JS_BITS.false}`);
    B.line(`${word} = inttoptr i64 ${bits} to ptr`);
    return word;
  }
  return null;
}

function emitSet(host: Host, e: ExprOf<"call">, callee: IrFunction, key: string): LlValue {
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  // A value the jsval pass left as `js.toDyn(x)`, or a static number or
  // boolean, is stored from its jsval word (storeWord): the slot takes the
  // immediate instead of a box, and the sites that need a cell (the probe,
  // the helper) box it there.
  const stored = e.args[1]!;
  const word = storeWord(host, stored);
  const value = word === null ? emitBorrowedInput(host, stored) : null;
  // A member of a guard group stores through the group's entry
  // (js-groups.ts) unless its guard is not in effect here. Its operands are
  // already evaluated: a member read inside the stored value comes first in
  // the group's order.
  const grouped = emitGroupedSet(host, e, callee, receiver, word, value);
  if (grouped !== null) return grouped;
  const name = keyString(host, key, e);
  const ic = sitePointer(host);
  const object = B.newLabel("ics.obj");
  const probe = B.newLabel("ics.probe");
  const slow = B.newLabel("ics.slow");
  const join = B.newLabel("ics.j");
  // The cell the probe and the helper store when the value is a jsval;
  // the statement's frame releases it.
  let boxedSlot: string | null = null;
  if (word !== null) {
    boxedSlot = B.slot();
    B.entryAllocas.push(`${boxedSlot} = alloca ptr`);
    B.line(`store ptr null, ptr ${boxedSlot}`);
    host.ownSlot(boxedSlot, DYN);
  }
  kindIs(host, receiver.name, DYN_KIND.OBJ, object, probe);
  B.startBlock(object);
  const unshared = B.newLabel("ics.r");
  if (inertValue(stored)) {
    // An inert value leaves a parse region intact, so the barrier the probe
    // applies behind the region test cannot fire: the replace stays inline.
    B.br(unshared);
  } else {
    const region = load(host, "ptr", receiver.name, 72);
    const outside = B.tmp();
    B.line(`${outside} = icmp eq ptr ${region}, null`);
    B.condBr(outside, unshared, probe);
  }
  B.startBlock(unshared);
  host.declare(`declare ptr @scr_dyn_slot_take(ptr)`);
  inlineReplace(
    host,
    receiver.name,
    ic,
    INLINE_WAYS,
    (slot) => {
      if (word === null) slotStoreCell(host, slot, value!.name);
      else slotStore(host, slot, word);
      B.br(join);
    },
    probe,
  );
  B.startBlock(probe);
  let cell: string;
  if (word !== null) {
    cell = B.tmp();
    host.declare(`declare ptr @scr_dyn_slot_take(ptr)`);
    B.line(`${cell} = call ptr @scr_dyn_slot_take(ptr ${word})`);
    B.line(`store ptr ${cell}, ptr ${boxedSlot}`);
  } else {
    cell = value!.name;
  }
  host.declare(`declare zeroext i1 @scr_js_store_probe(ptr, ptr, ptr, ptr)`);
  const done = B.tmp();
  B.line(
    `${done} = call zeroext i1 @scr_js_store_probe(ptr ${receiver.name}, ptr ${name}, ptr ${cell}, ptr ${ic})`,
  );
  B.condBr(done, join, slow);
  B.startBlock(slow);
  helperCall(host, e, callee, [receiver, { name: cell, type: DYN }]);
  B.br(join);
  B.startBlock(join);
  return { name: "", type: e.type };
}

/** A keyed site's key when it is a static number boxed for the helper
 * (`dynFrom(n)`, or `dynFrom(u)` of a local union with a number arm): the
 * site indexes with the double and boxes the key only on a miss. */
interface NumberKey {
  /** i1: whether `value` holds the key (always for a static number). */
  present: string;
  value: string;
  /** Emits the key's cell (+1), exactly as the helper argument boxes it. */
  box: () => string;
}

function numberKey(host: Host, key: IrExpr): NumberKey | null {
  if (key.kind !== "dynFrom" || key.liveRef !== undefined || key.fnName !== undefined) return null;
  const source = key.value;
  if (source.type.kind === "f64") {
    const value = host.emitExpr(source).name;
    // Request the converter where the boxing it replaces did: converters
    // are numbered in request order.
    const conv = host.dyn.toDynHelper(source.type);
    return {
      present: "true",
      value,
      box: () => {
        const cell = host.B.tmp();
        host.B.line(`${cell} = call ptr @${conv}(double ${value})`);
        return cell;
      },
    };
  }
  if (source.type.kind !== "union" || source.kind !== "varRef") return null;
  const unionId = source.type.unionId;
  const tag = host.unionsById.get(unionId)?.arms.findIndex((arm) => arm.kind === "f64") ?? -1;
  if (tag < 0) return null;
  const B = host.B;
  const present = host.emitExpr({
    kind: "unionIsTag",
    unionId,
    tag,
    negated: false,
    value: source,
    type: BOOL,
    loc: key.loc,
  }).name;
  const slot = B.slot();
  B.entryAllocas.push(`${slot} = alloca double`);
  B.line(`store double 0.0, ptr ${slot}`);
  const number = B.newLabel("ick.k");
  const done = B.newLabel("ick.kd");
  B.condBr(present, number, done);
  B.startBlock(number);
  // Temps of a conditional block are released in it.
  host.frames.push([]);
  const d = host.emitExpr({
    kind: "unionNarrow",
    unionId,
    tag,
    value: source,
    type: F64,
    loc: key.loc,
  });
  B.line(`store double ${d.name}, ptr ${slot}`);
  host.releaseTemps(host.frames.pop()!);
  B.br(done);
  B.startBlock(done);
  const value = B.tmp();
  B.line(`${value} = load double, ptr ${slot}`);
  return {
    present,
    value,
    box: () => {
      // The local is a plain read: boxing it again evaluates nothing else.
      host.frames.push([]);
      const boxed = host.emitExpr(key);
      host.toFrame(boxed);
      host.releaseTemps(host.frames.pop()!);
      return boxed.name;
    },
  };
}

/** Branches to `yes` when `d` is a capsule of a native array passed in
 * from typed code (a TYPED_REF bound to live array ops, not a record or
 * class instance), with the ScrArr in `yes`; else to `no`. */
function nativeArray(host: Host, d: string, no: string): string {
  const B = host.B;
  const capsule = B.newLabel("ica.cap");
  const bound = B.newLabel("ica.ops");
  const yes = B.newLabel("ica.arr");
  kindIs(host, d, DYN_KIND.TYPED_REF, capsule, no);
  B.startBlock(capsule);
  // The flag word after `casts`: record, klass and bag_class are its top
  // three bits; any of them means `array` holds other ops.
  const flags = load(host, "i32", d, 88);
  const kinds = B.tmp();
  const plain = B.tmp();
  B.line(`${kinds} = lshr i32 ${flags}, 29`);
  B.line(`${plain} = icmp eq i32 ${kinds}, 0`);
  B.condBr(plain, bound, no);
  B.startBlock(bound);
  const ops = load(host, "ptr", d, 64);
  const live = B.tmp();
  B.line(`${live} = icmp ne ptr ${ops}, null`);
  B.condBr(live, yes, no);
  B.startBlock(yes);
  return load(host, "ptr", d, 16);
}

/** `xs[i]` on a native number[] passed in from typed code: an integral
 * index below the array's hole-free prefix reads the element in place.
 * The other cases branch to `miss`, whose probe and helper answer them as
 * before. The result joins `incoming` at `join`. */
function emitNativeNumberElement(
  host: Host,
  receiver: string,
  e: IrExpr,
  indexIn: (next: string) => string,
  miss: string,
  join: string,
  incoming: string[],
): void {
  const B = host.B;
  const arr = nativeArray(host, receiver, miss);
  const numbers = B.newLabel("ica.f64");
  const elem = load(host, "i8", arr, 16);
  const f64 = B.tmp();
  B.line(`${f64} = icmp eq i8 ${elem}, 0 ; SCR_ELEM_F64`);
  B.condBr(f64, numbers, miss);
  B.startBlock(numbers);
  const index = indexIn(B.newLabel("ica.idx"));
  const filled = load(host, "i32", arr, 20);
  const filledD = B.tmp();
  const nonNegative = B.tmp();
  const below = B.tmp();
  const ok = B.tmp();
  B.line(`${filledD} = uitofp i32 ${filled} to double`);
  B.line(`${nonNegative} = fcmp oge double ${index}, 0.0`);
  B.line(`${below} = fcmp olt double ${index}, ${filledD}`);
  B.line(`${ok} = and i1 ${nonNegative}, ${below}`);
  const ranged = B.newLabel("ica.rng");
  B.condBr(ok, ranged, miss);
  B.startBlock(ranged);
  const i = B.tmp();
  const back = B.tmp();
  const integral = B.tmp();
  B.line(`${i} = fptoui double ${index} to i64`);
  B.line(`${back} = uitofp i64 ${i} to double`);
  B.line(`${integral} = fcmp oeq double ${back}, ${index}`);
  const hit = B.newLabel("ica.hit");
  B.condBr(integral, hit, miss);
  B.startBlock(hit);
  const data = load(host, "ptr", arr, 24);
  const slot = B.tmp();
  const value = B.tmp();
  B.line(`${slot} = getelementptr inbounds double, ptr ${data}, i64 ${i}`);
  B.line(`${value} = load double, ptr ${slot}`);
  let out: string;
  if (e.type.kind === "jsval") {
    const raw = B.tmp();
    const nan = B.tmp();
    const bits = B.tmp();
    out = B.tmp();
    B.line(`${raw} = bitcast double ${value} to i64`);
    B.line(`${nan} = fcmp uno double ${value}, ${value}`);
    B.line(`${bits} = select i1 ${nan}, i64 ${JS_BITS.canonicalNan}, i64 ${raw}`);
    B.line(`${out} = inttoptr i64 ${bits} to ptr`);
  } else {
    out = numberResult(host, value, e);
  }
  incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
  B.br(join);
}

/** `xs[i]` on a receiver whose runtime keeps its own indexes (a typed array
 * or a string): the helper answers the element at an integral index below
 * the length (+1) and NULL for every other key or index, which the probe
 * and the helper answer as before. The result joins `incoming` at `join`. */
function emitIndexRead(
  host: Host,
  receiver: string,
  helper: "scr_dyn_bytes_index_get" | "scr_dyn_string_index_get",
  e: IrExpr,
  indexIn: (next: string) => string,
  miss: string,
  join: string,
  incoming: string[],
): void {
  const B = host.B;
  const index = indexIn(B.newLabel("ick.idx"));
  host.declare(`declare ptr @${helper}(ptr, double)`);
  const cell = B.tmp();
  B.line(`${cell} = call ptr @${helper}(ptr ${receiver}, double ${index})`);
  const found = B.tmp();
  B.line(`${found} = icmp ne ptr ${cell}, null`);
  const hit = B.newLabel("ick.hit");
  B.condBr(found, hit, miss);
  B.startBlock(hit);
  const out = asResult(host, cell, e, true);
  incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
  B.br(join);
}

function emitKeyed(host: Host, e: ExprOf<"call">, callee: IrFunction): LlValue {
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  const keyExpr = e.args[1]!;
  const numeric = numberKey(host, keyExpr);
  const key = numeric === null ? emitBorrowedInput(host, keyExpr) : null;
  const ic = sitePointer(host);
  const array = B.newLabel("ick.arr");
  const number = B.newLabel("ick.num");
  const probe = B.newLabel("ick.probe");
  const slow = B.newLabel("ick.slow");
  const join = B.newLabel("ick.j");
  const incoming: string[] = [];
  // The boxed key of the miss paths when the site indexes with a double;
  // the statement's frame releases it.
  let keySlot: string | null = null;
  if (numeric !== null) {
    keySlot = B.slot();
    B.entryAllocas.push(`${keySlot} = alloca ptr`);
    B.line(`store ptr null, ptr ${keySlot}`);
    host.ownSlot(keySlot, DYN);
  }
  /** The key as a double in block `next`; other keys go to the probe. */
  const indexIn = (next: string): string => {
    if (numeric === null) {
      kindIs(host, key!.name, DYN_KIND.NUM, next, probe);
      B.startBlock(next);
      return load(host, "double", key!.name, 16);
    }
    B.condBr(numeric.present, next, probe);
    B.startBlock(next);
    return numeric.value;
  };
  const other = B.newLabel("ick.other");
  kindIs(host, receiver.name, DYN_KIND.ARR, array, other);
  B.startBlock(other);
  if (DYN_INDEX_FASTPATH) {
    // A typed array and a string keep their own indexes, so an integral
    // number below their length reads the element without forming the key
    // string. Everything else keeps the keyed path.
    const bytes = B.newLabel("ick.bytes");
    const notBytes = B.newLabel("ick.nbytes");
    kindIs(host, receiver.name, DYN_KIND.BYTES, bytes, notBytes);
    B.startBlock(bytes);
    emitIndexRead(
      host,
      receiver.name,
      "scr_dyn_bytes_index_get",
      e,
      indexIn,
      probe,
      join,
      incoming,
    );
    B.startBlock(notBytes);
    const text = B.newLabel("ick.str");
    const notText = B.newLabel("ick.nstr");
    kindIs(host, receiver.name, DYN_KIND.STR, text, notText);
    B.startBlock(text);
    emitIndexRead(
      host,
      receiver.name,
      "scr_dyn_string_index_get",
      e,
      indexIn,
      probe,
      join,
      incoming,
    );
    B.startBlock(notText);
  }
  emitNativeNumberElement(host, receiver.name, e, indexIn, probe, join, incoming);
  B.startBlock(array);
  const index = indexIn(number);
  const len = load(host, "i64", receiver.name, 16);
  const i = B.tmp();
  const back = B.tmp();
  const integral = B.tmp();
  const inRange = B.tmp();
  const nonNegative = B.tmp();
  const ok1 = B.tmp();
  const ok2 = B.tmp();
  // fptoui of a negative or out-of-range double is poison: test the
  // double's range before trusting the integer.
  B.line(`${nonNegative} = fcmp oge double ${index}, 0.0`);
  const lenD = B.tmp();
  B.line(`${lenD} = uitofp i64 ${len} to double`);
  B.line(`${inRange} = fcmp olt double ${index}, ${lenD}`);
  B.line(`${ok1} = and i1 ${nonNegative}, ${inRange}`);
  const ranged = B.newLabel("ick.rng");
  B.condBr(ok1, ranged, probe);
  B.startBlock(ranged);
  B.line(`${i} = fptoui double ${index} to i64`);
  B.line(`${back} = uitofp i64 ${i} to double`);
  B.line(`${integral} = fcmp oeq double ${back}, ${index}`);
  const presence = load(host, "ptr", receiver.name, 56);
  const dense = B.tmp();
  B.line(`${dense} = icmp eq ptr ${presence}, null`);
  B.line(`${ok2} = and i1 ${integral}, ${dense}`);
  const hit = B.newLabel("ick.hit");
  B.condBr(ok2, hit, probe);
  B.startBlock(hit);
  const items = load(host, "ptr", receiver.name, 32);
  const itemPtr = B.tmp();
  B.line(`${itemPtr} = getelementptr inbounds ptr, ptr ${items}, i64 ${i}`);
  const item = B.tmp();
  B.line(`${item} = load ptr, ptr ${itemPtr}`);
  const itemEnd = B.currentLabel();
  const shared = B.newLabel("ick.shared");
  B.br(shared);
  B.startBlock(probe);
  let keyCell: string;
  if (numeric === null) {
    keyCell = key!.name;
  } else {
    keyCell = numeric.box();
    B.line(`store ptr ${keyCell}, ptr ${keySlot}`);
  }
  host.declare(`declare ptr @scr_js_keyed_probe(ptr, ptr, ptr)`);
  const probed = B.tmp();
  B.line(
    `${probed} = call ptr @scr_js_keyed_probe(ptr ${receiver.name}, ptr ${keyCell}, ptr ${ic})`,
  );
  const found = B.tmp();
  B.line(`${found} = icmp ne ptr ${probed}, null`);
  const probeEnd = B.currentLabel();
  B.condBr(found, shared, slow);
  B.startBlock(shared);
  {
    const cell = B.tmp();
    const owned = B.tmp();
    B.line(`${cell} = phi ptr [ ${item}, %${itemEnd} ], [ ${probed}, %${probeEnd} ]`);
    B.line(`${owned} = phi i1 [ false, %${itemEnd} ], [ true, %${probeEnd} ]`);
    const out = asResult(host, cell, e, owned);
    incoming.push(`[ ${out}, %${B.currentLabel()} ]`);
  }
  B.br(join);
  B.startBlock(slow);
  const result = helperCall(host, e, callee, [receiver, { name: keyCell, type: DYN }]);
  incoming.push(`[ ${result}, %${B.currentLabel()} ]`);
  B.br(join);
  B.startBlock(join);
  const out = B.tmp();
  B.line(`${out} = phi ptr ${incoming.join(", ")}`);
  return host.own({ name: out, type: e.type });
}

/** A computed write whose receiver and key the shortcut stores an element
 * of: a Number key on a dense array or a typed array. The runtime helper
 * borrows both operands and answers whether it stored the element,
 * raised while coercing the value or fencing the receiver, or left the
 * write to the site's own helper, which every other receiver, key and
 * rejected store reaches unchanged (so its mode decides assignment
 * failures). */
function emitKeyedSet(host: Host, e: ExprOf<"call">, callee: IrFunction): LlValue {
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  const keyExpr = e.args[1]!;
  const numeric = numberKey(host, keyExpr);
  const key = numeric === null ? emitBorrowedInput(host, keyExpr) : null;
  const value = emitBorrowedInput(host, e.args[2]!);
  const array = B.newLabel("iks.arr");
  const bytes = B.newLabel("iks.bytes");
  const slow = B.newLabel("iks.slow");
  const join = B.newLabel("iks.j");
  // The boxed key of the slow path when the site stores through a double;
  // the statement's frame releases it.
  let keySlot: string | null = null;
  if (numeric !== null) {
    keySlot = B.slot();
    B.entryAllocas.push(`${keySlot} = alloca ptr`);
    B.line(`store ptr null, ptr ${keySlot}`);
    host.ownSlot(keySlot, DYN);
  }
  /** The key as a double in block `next`; other keys are the helper's. */
  const indexIn = (next: string): string => {
    if (numeric === null) {
      kindIs(host, key!.name, DYN_KIND.NUM, next, slow);
      B.startBlock(next);
      return load(host, "double", key!.name, 16);
    }
    B.condBr(numeric.present, next, slow);
    B.startBlock(next);
    return numeric.value;
  };
  /** One arm of the receiver's kind: the element store, or the helper. */
  const store = (): void => {
    const index = indexIn(B.newLabel("iks.idx"));
    host.declare(`declare i32 @scr_dyn_index_set(ptr, double, ptr)`);
    const status = B.tmp();
    B.line(
      `${status} = call i32 @scr_dyn_index_set(ptr ${receiver.name}, double ${index}, ptr ${value.name})`,
    );
    const unhandled = B.tmp();
    const failed = B.tmp();
    B.line(`${unhandled} = icmp eq i32 ${status}, ${DYN_INDEX_SET.NOT_HANDLED}`);
    B.line(`${failed} = icmp eq i32 ${status}, ${DYN_INDEX_SET.THREW}`);
    const done = B.newLabel("iks.done");
    B.condBr(unhandled, slow, done);
    B.startBlock(done);
    host.emitPendingCheck(undefined, false, failed);
    B.br(join);
  };
  const other = B.newLabel("iks.other");
  kindIs(host, receiver.name, DYN_KIND.ARR, array, other);
  B.startBlock(other);
  kindIs(host, receiver.name, DYN_KIND.BYTES, bytes, slow);
  B.startBlock(bytes);
  store();
  B.startBlock(array);
  store();
  B.startBlock(slow);
  let keyCell: string;
  if (numeric === null) {
    keyCell = key!.name;
  } else {
    keyCell = numeric.box();
    B.line(`store ptr ${keyCell}, ptr ${keySlot}`);
  }
  helperCall(host, e, callee, [receiver, { name: keyCell, type: DYN }, value]);
  B.br(join);
  B.startBlock(join);
  return { name: "", type: e.type };
}

/** A write under a run-time name (`receiver[name] = value`, the name a
 * string): an ordinary object takes the helper's generic write here, with
 * the site's borrowed operands, and every other receiver (a class
 * instance, a class object, an array, a proxy, a primitive) calls the
 * helper. A plain record's member is assigned through its layout by the
 * site's own runtime entry (scr_json.c scr_dyn_key_set_record), which only
 * these sites call, so a program without one links none of it; it throws
 * nothing. Every other ordinary object takes the runtime entry the
 * helper's own tail calls, the sloppy-mode one for a sloppy helper, so the
 * assignment is the one the helper defines. */
function emitNamedSet(
  host: Host,
  e: ExprOf<"call">,
  callee: IrFunction,
  write: IrExpr & { kind: "libCall" },
): LlValue {
  const B = host.B;
  const receiver = emitBorrowedInput(host, e.args[0]!);
  const key = emitBorrowedInput(host, e.args[1]!);
  const value = emitBorrowedInput(host, e.args[2]!);
  const object = B.newLabel("ins.obj");
  const general = B.newLabel("ins.gen");
  const slow = B.newLabel("ins.slow");
  const join = B.newLabel("ins.j");
  const operands = `ptr ${receiver.name}, ptr ${key.name}, ptr ${value.name}`;
  kindIs(host, receiver.name, DYN_KIND.OBJ, object, slow);
  B.startBlock(object);
  host.declare(`declare zeroext i1 @scr_dyn_key_set_record(ptr, ptr, ptr)`);
  const assigned = B.tmp();
  B.line(`${assigned} = call zeroext i1 @scr_dyn_key_set_record(${operands})`);
  B.condBr(assigned, join, general);
  B.startBlock(general);
  const sloppy = host.sloppyDynWrites.has(
    `${write.loc.file}\0${write.loc.start}\0${write.loc.end}`,
  );
  const entry = sloppy ? "scr_dyn_key_set_sloppy" : "scr_dyn_key_set";
  host.declare(`declare void @${entry}(ptr, ptr, ptr)`);
  B.line(`call void @${entry}(${operands})`);
  host.emitPendingCheck();
  B.br(join);
  B.startBlock(slow);
  helperCall(host, e, callee, [receiver, key, value]);
  B.br(join);
  B.startBlock(join);
  return { name: "", type: e.type };
}

/** One member of an object literal (ir/js-ic.ts jsIcLiteralKey) added to
 * the fresh object `obj` through the site's store cache, else with
 * scr_dyn_key_set. The key and value are borrowed. */
export function emitJsIcLiteralMember(host: Host, obj: string, key: string, value: string): void {
  const B = host.B;
  const ic = sitePointer(host);
  host.declare(`declare zeroext i1 @${LITERAL_PROBE}(ptr, ptr, ptr, ptr)`);
  const done = B.tmp();
  B.line(
    `${done} = call zeroext i1 @${LITERAL_PROBE}(ptr ${obj}, ptr ${key}, ptr ${value}, ptr ${ic})`,
  );
  const slow = B.newLabel("icl.slow");
  const join = B.newLabel("icl.j");
  B.condBr(done, join, slow);
  B.startBlock(slow);
  B.line(`call void @scr_dyn_key_set(ptr ${obj}, ptr ${key}, ptr ${value})`);
  host.emitPendingCheck();
  B.br(join);
  B.startBlock(join);
}

/** dynInvoke's method read on an ordinary object through the site's
 * cache, else scr_dyn_prepare_method. Returns the owned method (or NULL,
 * which scr_dyn_invoke_prepared_id answers with the full dispatch). */
export function emitJsIcMethod(host: Host, e: ExprOf<"dynInvoke">, receiver: string): string {
  const B = host.B;
  const method = e.method;
  const ic = sitePointer(host);
  const name = keyString(host, method, e);
  host.declare(`declare ptr @scr_js_load_probe(ptr, ptr, ptr)`);
  const prepare =
    method === "isPrototypeOf" ? "scr_dyn_prepare_method_inherited" : "scr_dyn_prepare_method";
  host.declare(`declare ptr @${prepare}(ptr, ptr)`);
  const object = B.newLabel("icm.obj");
  const probe = B.newLabel("icm.probe");
  const slow = B.newLabel("icm.slow");
  const join = B.newLabel("icm.j");
  const incoming: string[] = [];
  kindIs(host, receiver, DYN_KIND.OBJ, object, probe);
  B.startBlock(object);
  inlineLoad(
    host,
    receiver,
    ic,
    INLINE_WAYS,
    INLINE_PROTO,
    null,
    (word) => slotValue(host, word, DYN),
    incoming,
    join,
    probe,
  );
  B.startBlock(probe);
  const probed = B.tmp();
  B.line(`${probed} = call ptr @scr_js_load_probe(ptr ${receiver}, ptr ${name}, ptr ${ic})`);
  const found = B.tmp();
  B.line(`${found} = icmp ne ptr ${probed}, null`);
  incoming.push(`[ ${probed}, %${B.currentLabel()} ]`);
  B.condBr(found, join, slow);
  B.startBlock(slow);
  const prepared = B.tmp();
  B.line(`${prepared} = call ptr @${prepare}(ptr ${receiver}, ptr ${host.cstr(method)}) cold`);
  incoming.push(`[ ${prepared}, %${B.currentLabel()} ]`);
  B.br(join);
  B.startBlock(join);
  const out = B.tmp();
  B.line(`${out} = phi ptr ${incoming.join(", ")}`);
  return out;
}
