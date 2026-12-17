import { existsSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { FunctionTexts } from "../../packages/compiler/src/backend/llvm/function-texts.js";
import { releaseTextParts } from "../../packages/compiler/src/text-parts.js";

/** A store with one text, and the directory it spilled that text into. */
function store() {
  const texts = new FunctionTexts();
  const part = texts.add("define void @f() {\nret void\n}\n");
  return { texts, part, dir: dirname(part.file) };
}

test("a released directory is deleted once", () => {
  const { part, dir } = store();
  releaseTextParts([part]);
  expect(existsSync(dir)).toBe(false);
});

test("a released path another process replaced with a directory is left alone", () => {
  const { part, dir } = store();
  releaseTextParts([part]);
  mkdirSync(dir);
  writeFileSync(join(dir, "keep"), "x");
  releaseTextParts([part]);
  expect(statSync(join(dir, "keep")).isFile()).toBe(true);
});

test("a released path replaced with a symlink is left alone", () => {
  const { part, dir } = store();
  releaseTextParts([part]);
  const target = `${dir}-target`;
  mkdirSync(target);
  writeFileSync(join(target, "keep"), "x");
  symlinkSync(target, dir);
  releaseTextParts([part]);
  expect(statSync(join(target, "keep")).isFile()).toBe(true);
  expect(existsSync(dir)).toBe(true);
});

test("a released path replaced with a file is left alone", () => {
  const { part, dir } = store();
  releaseTextParts([part]);
  writeFileSync(dir, "not ours");
  releaseTextParts([part]);
  expect(statSync(dir).isFile()).toBe(true);
});
