/* Fold function definitions whose bodies are equivalent into thin wrappers.
 *
 * Monomorphized generics commonly lift the same body once per instantiation:
 * the body only carries the environment pointer, so the *machine code* is
 * identical while the IR texts differ in the names of the per-instance record
 * types and RC helpers they name. The instances' symbols, names, addresses
 * and source text must stay distinct, so a duplicate keeps its own definition
 * (same header, attributes, symbol and name) and its body becomes a call
 * of the canonical one. Identity (function values, `.name`, `toString`,
 * closure pointer comparisons) is untouched, and the fold is pure LLVM IR, so
 * it applies to ELF and Mach-O alike.
 *
 * Equivalence is a bisimulation over the call graph: two definitions are in
 * the same class when their masked headers and bodies are equal after every
 * named type is replaced by its canonical name and their internal callees are
 * replaced by the callees' own classes. The partition only refines, so it
 * settles on cycles. A fold also requires the raw headers to match, so a
 * wrapper's call uses exactly the canonical function's parameter types.
 * %init and %main carry the module's evaluation and entry and stay as they
 * are. Definitions that name themselves (recursion) and bodies that use an
 * internal function as a value rather than calling it stay out of the
 * partition: their addresses are observable, and the canonical body would
 * otherwise see a different function. When the refinement does not settle,
 * nothing folds. */
import { createHash } from "node:crypto";
import { bytesOfText, textOfPart, type TextPart } from "../../text-parts.js";

const DEFINE = "define internal ";
const TYPE = /^%([.$A-Za-z0-9_-]+) = type /;
const SYMBOL = /@([.$A-Za-z0-9_-]+)/g;
const TYPE_REF = /%([.$A-Za-z0-9_-]+)/g;

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The symbol and header of a define text. */
function headerOf(text: string): { header: string; symbol: string; open: number } | null {
  if (!text.startsWith(DEFINE)) return null;
  const nl = text.indexOf("\n");
  if (nl < 0) return null;
  const header = text.slice(0, nl);
  const at = header.indexOf(" @");
  if (at < 0) return null;
  const open = header.indexOf("(", at);
  if (open < 0) return null;
  return { header, symbol: header.slice(at + 2, open), open };
}

/** The end of the definition's braces, so a part's trailing lines (declares,
 * attribute groups, metadata) stay outside the folded body. */
function defineEnd(text: string): number {
  // The parameter list's own braces (a struct return type) come first; the
  // body starts at the first brace after it.
  const open = text.indexOf("(", text.indexOf(" @"));
  let parens = 0;
  let close = -1;
  for (let i = Math.max(open, 0); i < text.length; i++) {
    if (text[i] === "(") parens++;
    else if (text[i] === ")") {
      parens--;
      if (parens === 0) {
        close = i;
        break;
      }
    }
  }
  const start = close < 0 ? text.indexOf("{") : text.indexOf("{", close);
  if (start < 0) return text.length;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/** `header` with the symbol and the trailing name comment masked. */
function maskedHeader(header: string): string {
  const at = header.indexOf(" @");
  const open = header.indexOf("(", at);
  let masked = header.slice(0, at + 2) + "#" + header.slice(open);
  const comment = masked.indexOf("; ");
  if (comment >= 0) masked = masked.slice(0, comment) + "; #";
  return masked;
}

/** `text` with named types replaced by their canonical name. */
function canonicalTypes(text: string, canonical: ReadonlyMap<string, string>): string {
  return text.replace(TYPE_REF, (whole, name: string) => {
    const target = canonical.get(name);
    return target === undefined ? whole : `%${target}`;
  });
}

/** The parameter names of a define header, in order. */
function parameters(header: string, open: number): string[] {
  let depth = 0;
  let end = open;
  for (let i = open; i < header.length; i++) {
    const c = header[i];
    if (c === "(" || c === "[" || c === "{" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === "}" || c === ">") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const list = header.slice(open + 1, end).trim();
  if (list === "") return [];
  const names: string[] = [];
  let start = 0;
  depth = 0;
  for (let i = 0; i <= list.length; i++) {
    const c = list[i];
    if (i < list.length) {
      if (c === "(" || c === "[" || c === "{" || c === "<") depth++;
      else if (c === ")" || c === "]" || c === "}" || c === ">") depth--;
    }
    if (i === list.length || (c === "," && depth === 0)) {
      const piece = list.slice(start, i).trim();
      start = i + 1;
      if (piece === "") continue;
      names.push(piece);
    }
  }
  return names;
}

/** The return type of a define header, without its return attributes
 * (`define internal zeroext i1 @f` names the type `i1`). */
const RETURN_ATTRIBUTE =
  /^(?:zeroext|signext|inreg|noalias|nonnull|noundef|swiftself|swifterror|dereferenceable\([^)]*\)|dereferenceable_or_null\([^)]*\)|align \d+)\s+/;
function returnTypeOf(text: string): string {
  let rest = text.trim();
  for (;;) {
    const match = RETURN_ATTRIBUTE.exec(rest);
    if (match === null) return rest;
    rest = rest.slice(match[0].length).trim();
  }
}

/** A duplicate's wrapper text. The call carries the header's return as
 * written (attributes included); only `ret` takes the bare type. */
function wrapper(header: string, ret: string, canonical: string): string {
  const open = header.indexOf("(", header.indexOf(" @") + 2);
  const args = parameters(header, open).join(", ");
  const type = returnTypeOf(ret);
  const call =
    type === "void"
      ? `  call void @${canonical}(${args})\n  ret void`
      : `  %dedupe = call ${ret} @${canonical}(${args})\n  ret ${type} %dedupe`;
  return `${header}\nentry:\n${call}\n}\n`;
}

/** One retain per distinct body, and one struct type per lowered layout:
 * monomorphized instances that differ only in shape names then share the same
 * text, which lets the wrapper fold see them as equal. A retain is shared only
 * when its definition is textually identical apart from its own name, so a
 * shape with a different header path keeps its own helper. Runs over the
 * module's text; definitions are found by their braces, so the helper sections
 * may be in any part. */
export function canonicalizeShapeText(parts: readonly TextPart[]): TextPart[] {
  let text = parts.map((part) => textOfPart(part)).join("\n");
  // Anchored at a line start: a string constant may hold any number of
  // header-shaped spans on one line, and an unanchored scan would brace-match
  // every one of them against the rest of the text.
  const retain = /^define internal ptr @(sc_rretain_[.$A-Za-z0-9_-]+)\(ptr %o\)/gm;
  const found: { symbol: string; start: number; end: number; text: string }[] = [];
  for (const match of text.matchAll(retain)) {
    const lineEnd = text.indexOf("\n", match.index);
    const bodyStart = text.indexOf("{", match.index);
    // A definition's body opens on its own header line; anything else is data.
    if (bodyStart < 0 || (lineEnd >= 0 && bodyStart > lineEnd)) continue;
    let depth = 0;
    let bodyEnd = -1;
    for (let i = bodyStart; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth === 0) {
          bodyEnd = i + 1;
          break;
        }
      }
    }
    if (bodyEnd < 0) continue;
    found.push({
      symbol: match[1]!,
      start: match.index,
      end: bodyEnd,
      text: text.slice(match.index, bodyEnd),
    });
  }
  const kept = new Map<string, string>();
  const renamed = new Map<string, string>();
  let removed = "";
  let last = 0;
  for (const def of found) {
    const shape = def.text.replace(def.symbol, "#");
    const first = kept.get(shape);
    if (first === undefined) {
      kept.set(shape, def.symbol);
      continue;
    }
    renamed.set(def.symbol, first);
    removed += text.slice(last, def.start);
    last = def.end;
  }
  if (renamed.size !== 0) {
    text = removed + text.slice(last);
    text = text.replace(/@(sc_rretain_[.$A-Za-z0-9_-]+)/g, (whole, name: string) => {
      const target = renamed.get(name);
      return target === undefined ? whole : `@${target}`;
    });
  }
  // One struct type per lowered layout.
  const canonical = new Map<string, string>();
  for (let round = 0; round < 4; round++) {
    let changed = false;
    const keyOf = new Map<string, string>();
    text = text.replace(
      /^%sc_rs_([.$A-Za-z0-9_-]+) = type ([^\n]*)$/gm,
      (line, id: string, rest: string) => {
        const rhs = rest
          .split(" ; ")[0]!
          .replace(/%sc_rs_([.$A-Za-z0-9_-]+)/g, (whole, name: string) => {
            const target = canonical.get(name);
            return target === undefined ? whole : `%sc_rs_${target}`;
          });
        const first = keyOf.get(rhs);
        if (first === undefined) {
          keyOf.set(rhs, id);
          return line;
        }
        if (first !== id && canonical.get(id) !== first) {
          canonical.set(id, first);
          changed = true;
        }
        return first === id ? line : "";
      },
    );
    if (!changed) break;
  }
  if (canonical.size !== 0)
    text = text.replace(/%sc_rs_([.$A-Za-z0-9_-]+)/g, (whole, id: string) => {
      const target = canonical.get(id);
      return target === undefined ? whole : `%sc_rs_${target}`;
    });
  text = text.replace(/\n{3,}/g, "\n\n");
  // The wrapper fold reads one function per part.
  return text.split(/\n(?=define )/);
}

/** The parts with duplicate function bodies replaced by wrappers. */
export function foldIdenticalBodies(rawParts: readonly TextPart[]): TextPart[] {
  // One shared retain and one struct type per lowered layout first, so the
  // bodies of monomorphized instances become textually equal.
  const parts = canonicalizeShapeText(rawParts);
  // Named types next: structurally identical definitions are interchangeable.
  const typeTexts = new Map<string, string>();
  for (const part of parts) {
    const text = textOfPart(part);
    const match = TYPE.exec(text);
    if (match === null) continue;
    const name = match[1]!;
    if (!typeTexts.has(name)) typeTexts.set(name, text);
  }
  const canonicalType = new Map<string, string>();
  for (let round = 0; round < 4; round++) {
    let changed = false;
    const groups = new Map<string, string>();
    for (const [name, text] of typeTexts) {
      const key = canonicalTypes(text, canonicalType);
      const first = groups.get(key);
      if (first === undefined) groups.set(key, name);
      else if (name !== first && canonicalType.get(name) !== first) {
        canonicalType.set(name, first);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Function definitions, in part order.
  const defs: {
    index: number;
    text: string;
    end: number;
    header: string;
    symbol: string;
    masked: string;
  }[] = [];
  for (let index = 0; index < parts.length; index++) {
    const text = textOfPart(parts[index]!);
    const named = headerOf(text);
    if (named === null) continue;
    // The entry module's initializer and the program's entry stay as they are.
    if (named.header.includes("; %init.") || named.header.includes("; %main")) continue;
    defs.push({
      index,
      text,
      end: defineEnd(text),
      header: named.header,
      symbol: named.symbol,
      masked: maskedHeader(named.header),
    });
  }
  const bySymbol = new Map(defs.map((def) => [def.symbol, def]));
  // The step of a body before function references are substituted.
  const steps = new Map<string, string>();
  for (const def of defs) {
    const nl = def.text.indexOf("\n");
    steps.set(
      def.symbol,
      canonicalTypes(def.masked, canonicalType) +
        "\n" +
        canonicalTypes(def.text.slice(nl + 1, def.end), canonicalType),
    );
  }
  // A definition that names itself, or whose body uses any internal function
  // as a value instead of calling it, has an address it can observe: it stays
  // out of the partition, and references to it stay by name in other keys.
  const opaque = (symbol: string): boolean => {
    const step = steps.get(symbol)!;
    for (const match of step.matchAll(SYMBOL)) {
      const name = match[1]!;
      if (!bySymbol.has(name)) continue;
      const called = step[match.index + match[0].length] === "(";
      if (name === symbol || !called) return true;
    }
    return false;
  };
  const partition = defs.filter((def) => !opaque(def.symbol));
  const inPartition = new Set(partition.map((def) => def.symbol));
  // The partition refinements: a body's key names its callees' classes.
  const classOf = new Map<string, string>();
  const callers = new Map<string, string[]>();
  for (const def of partition) {
    const step = steps.get(def.symbol)!;
    const seen = new Set<string>();
    for (const match of step.matchAll(SYMBOL)) {
      const name = match[1]!;
      if (!inPartition.has(name) || seen.has(name)) continue;
      seen.add(name);
      const list = callers.get(name);
      if (list === undefined) callers.set(name, [def.symbol]);
      else list.push(def.symbol);
    }
  }
  const keyOf = (symbol: string): string =>
    steps
      .get(symbol)!
      .replace(SYMBOL, (whole, name: string) =>
        inPartition.has(name) ? `@#${classOf.get(name) ?? "?"}` : whole,
      );
  const queue = partition.map((def) => def.symbol);
  const queued = new Set(queue);
  let refinements = 0;
  const limit = 8 * partition.length + 64;
  while (queue.length !== 0) {
    const symbol = queue.shift()!;
    queued.delete(symbol);
    if (++refinements > limit) return [...parts];
    const next = digest(keyOf(symbol));
    if (classOf.get(symbol) === next) continue;
    classOf.set(symbol, next);
    for (const caller of callers.get(symbol) ?? []) {
      if (queued.has(caller)) continue;
      queued.add(caller);
      queue.push(caller);
    }
  }

  // Fold each equivalence class into its first member.
  const canonical = new Map<string, string>();
  const out = [...parts];
  const targets = new Set<string>();
  let folded = false;
  for (const def of partition) {
    const key = classOf.get(def.symbol)!;
    const first = canonical.get(key);
    if (first === undefined) {
      canonical.set(key, def.symbol);
      continue;
    }
    const firstDef = bySymbol.get(first)!;
    // The wrapper calls the canonical definition with exactly its own
    // parameter types, so the raw headers must agree apart from the symbol.
    if (maskedHeader(firstDef.header) !== def.masked) continue;
    const ret = def.header.slice(DEFINE.length, def.header.indexOf(" @")).trim();
    // The wrapper replaces the definition only; the part's trailing declares,
    // attribute groups and metadata stay.
    out[def.index] = bytesOfText(wrapper(def.header, ret, first) + def.text.slice(def.end));
    folded = true;
    targets.add(first);
  }
  if (!folded) return [...parts];
  // The canonical body must stay one copy: an alwaysinline header would force
  // the inliner to put it back into each wrapper. Dropping the attribute (not
  // pinning noinline) leaves the inliner free to inline it where profitable.
  // Wrappers keep their attributes, so identity stays per instance.
  for (const symbol of targets) {
    const def = bySymbol.get(symbol)!;
    const text = textOfPart(out[def.index]!);
    const nl = text.indexOf("\n");
    out[def.index] = bytesOfText(text.slice(0, nl).replace(" alwaysinline", "") + text.slice(nl));
  }
  return out;
}
