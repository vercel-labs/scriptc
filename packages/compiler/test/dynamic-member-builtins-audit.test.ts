/* The verified own-field materializer list is a claim about runtime C: these
 * builtins may materialize a checked-dynamic class view, but they read only
 * its own fields and never run an accessor through `entry->class_view`. This
 * test holds the list to the runtime source and holds the default to open, so
 * an unclassified consumer can never lose a class's view accessors. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { LIB_FN_SYMS } from "../src/backend/llvm/lib-shared.js";
import {
  DISPATCH_LIB_FN_NAMES,
  VERIFIED_OWN_FIELD_LIB_FNS,
  classifyDynamicConsumer,
  readsAccessorView,
} from "../src/frontend/lowering/dynamic-member-reachability.js";

const runtimeSrc = fileURLToPath(new URL("../../runtime/src/", import.meta.url));

function runtimeSources(): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:c|h)$/.test(entry.name))
        out.push({ file: path.slice(runtimeSrc.length), text: readFileSync(path, "utf8") });
    }
  };
  walk(runtimeSrc);
  return out;
}

/** The body of the function defined as `name` in `text`, from its opening
 * brace to the matching close, skipping C comments and literals. A call or a
 * declaration (which ends before a brace) is skipped, so the scan finds the
 * definition even when the name first appears in a prototype. */
function bodyOf(text: string, name: string): string | null {
  const definition = new RegExp(`\\b${name}\\s*\\(`, "g");
  let match: RegExpExecArray | null;
  while ((match = definition.exec(text)) !== null) {
    const body = bodyAt(text, match.index);
    if (body !== null) return body;
  }
  return null;
}

function bodyAt(text: string, from: number): string | null {
  let braces = 0;
  let start = -1;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      if (end < 0) return null;
      i = end;
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (char === '"' || char === "'") {
      for (i++; i < text.length && text[i] !== char; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (char === "{") {
      if (start < 0) start = i;
      braces++;
    } else if (char === "}") {
      braces--;
      if (start >= 0 && braces === 0) return text.slice(start, i + 1);
    } else if (char === ";" && start < 0) return null;
  }
  return null;
}

const sources = runtimeSources();

test("every verified own-field builtin has a runtime definition that skips class views", () => {
  for (const fn of VERIFIED_OWN_FIELD_LIB_FNS) {
    const symbol = LIB_FN_SYMS[fn];
    expect(symbol, `${fn} has no runtime symbol`).toBeTypeOf("string");
    let body: string | null = null;
    let where = "";
    for (const { file, text } of sources) {
      const found = bodyOf(text, symbol);
      if (found !== null) {
        body = found;
        where = file;
        break;
      }
    }
    expect(body, `${fn} (${symbol}) has no runtime definition`).not.toBeNull();
    expect(body, `${symbol} in ${where} reads a class view`).not.toContain("class_view");
  }
});

test("dispatch entries are not also listed as own-field materializers", () => {
  for (const fn of DISPATCH_LIB_FN_NAMES) expect(VERIFIED_OWN_FIELD_LIB_FNS, fn).not.toContain(fn);
});

test("JSON.stringify is classified by its call, not its name", () => {
  // Its replacer decides: with none it copies own enumerable fields, but a
  // property list (or a replacer function) Gets keys on the value, and a
  // class's prototype getter named there runs. Only a scan that proves a
  // call has no replacer may take the own-fields path.
  expect(classifyDynamicConsumer("json.stringifyValue")).toBe("open");
  expect(classifyDynamicConsumer("json.stringifyReplacer")).toBe("open");
  expect(VERIFIED_OWN_FIELD_LIB_FNS).not.toContain("json.stringifyValue");
});

test("a consumer not in the table defaults to open", () => {
  for (const fn of VERIFIED_OWN_FIELD_LIB_FNS) {
    expect(classifyDynamicConsumer(fn)).toBe("own-fields");
    expect(readsAccessorView(fn)).toBe(false);
  }
  for (const fn of DISPATCH_LIB_FN_NAMES) {
    expect(classifyDynamicConsumer(fn)).toBe("dispatch");
    expect(readsAccessorView(fn)).toBe(false);
  }
  expect(classifyDynamicConsumer("dyn.someFutureConsumer")).toBe("open");
  expect(readsAccessorView("dyn.someFutureConsumer")).toBe(true);
  expect(classifyDynamicConsumer("%dyn.class.property:abc")).toBe("dispatch");
});
