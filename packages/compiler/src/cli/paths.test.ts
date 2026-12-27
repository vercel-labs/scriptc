import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { selectOutputPaths } from "./paths.js";

test("TSX and JSX entries leave their extension out of default output names", () => {
  expect(selectOutputPaths(resolve("work/app.tsx"), "llvm", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/app.ll"),
  );
  expect(selectOutputPaths(resolve("work/app.tsx"), "exe", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/app"),
  );
  expect(selectOutputPaths(resolve("work/view.jsx"), "ir", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/view.ir.json"),
  );
  expect(selectOutputPaths(resolve("work/view.jsx"), "exe", undefined, "win32").outPath).toBe(
    resolve("work/.scriptc/view.exe"),
  );
});

test("an entry named only by its extension keeps its name as the stem", () => {
  expect(selectOutputPaths(resolve("work/.tsx"), "exe", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/.tsx"),
  );
  expect(selectOutputPaths(resolve("work/.tsx"), "llvm", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/.tsx.ll"),
  );
  expect(selectOutputPaths(resolve("work/.jsx"), "exe", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/.jsx"),
  );
  expect(selectOutputPaths(resolve("work/.jsx"), "llvm", undefined, "linux").outPath).toBe(
    resolve("work/.scriptc/.jsx.ll"),
  );
});

test("every source extension is removed from the default stem", () => {
  const extensions = ["tsx", "jsx", "ts", "mts", "cts", "js", "mjs", "cjs", "c", "ll"];
  for (const extension of extensions) {
    expect(
      selectOutputPaths(resolve(`work/main.${extension}`), "llvm", undefined, "linux").outPath,
    ).toBe(resolve("work/.scriptc/main.ll"));
  }
});

test("explicit output paths stay exact for TSX entries", () => {
  const explicit = resolve("artifacts/custom.anything");
  expect(selectOutputPaths(resolve("work/app.tsx"), "ir", explicit, "win32")).toEqual({
    outDir: join(explicit, ".."),
    outPath: explicit,
  });
});
