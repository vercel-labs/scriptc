import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

/** Every `${…}` written after a `;` comment marker in an LLVM backend
 * template must go through llvmCommentText (or a helper that calls it), so
 * an unchecked value cannot end the comment and add an instruction. This is
 * a source scan, not an emission: it catches a new site before any input
 * reaches it. */
function rawCommentInterpolations(source: string): string[] {
  const found: string[] = [];
  const scanExpression = (from: number): number => {
    let depth = 0;
    let index = from;
    while (index < source.length) {
      const char = source[index]!;
      if (char === "/" && source[index + 1] === "/") {
        const newline = source.indexOf("\n", index);
        index = newline < 0 ? source.length : newline;
        continue;
      }
      if (char === "/" && source[index + 1] === "*") {
        const close = source.indexOf("*/", index + 2);
        index = close < 0 ? source.length : close + 2;
        continue;
      }
      if (char === "'" || char === '"') {
        const quote = char;
        index++;
        while (index < source.length) {
          if (source[index] === "\\") index += 2;
          else if (source[index] === quote) {
            index++;
            break;
          } else index++;
        }
        continue;
      }
      if (char === "`") {
        index = scanTemplate(index);
        continue;
      }
      if (char === "{") depth++;
      else if (char === "}") {
        if (depth === 0) return index;
        depth--;
      }
      index++;
    }
    throw new Error("unterminated template expression");
  };
  const scanTemplate = (from: number): number => {
    let index = from + 1;
    let comment = false;
    while (index < source.length) {
      const char = source[index]!;
      if (char === "\\") {
        // `\n` and `\r` in the source are line breaks at run time.
        if (source[index + 1] === "n" || source[index + 1] === "r") comment = false;
        index += 2;
        continue;
      }
      if (char === "`") return index + 1;
      if (char === "\n") {
        comment = false;
        index++;
        continue;
      }
      if (char === ";") {
        comment = true;
        index++;
        continue;
      }
      if (char === "$" && source[index + 1] === "{") {
        const end = scanExpression(index + 2);
        const expression = source.slice(index + 2, end);
        if (comment && !/^\s*(llvmCommentText|commentText|llvmComment)\s*\(/.test(expression))
          found.push(expression);
        index = end + 1;
        continue;
      }
      index++;
    }
    throw new Error("unterminated template literal");
  };
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "/" && source[index + 1] === "/") {
      const newline = source.indexOf("\n", index);
      index = newline < 0 ? source.length : newline;
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      index = close < 0 ? source.length : close + 2;
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      index++;
      while (index < source.length) {
        if (source[index] === "\\") index += 2;
        else if (source[index] === quote) {
          index++;
          break;
        } else index++;
      }
      continue;
    }
    if (char === "`") {
      index = scanTemplate(index);
      continue;
    }
    index++;
  }
  return found;
}

test("every LLVM comment interpolation is escaped", () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const raw: string[] = [];
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "common.ts") continue;
    const source = readFileSync(join(directory, file), "utf8");
    for (const expression of rawCommentInterpolations(source))
      raw.push(`${file}: \${${expression}}`);
  }
  expect(raw).toEqual([]);
});
