/* Compiled on Windows: a Node-island program's modules are named by paths that
 * exist there. The collector walks each module's real path one component at a
 * time; starting that walk at the separator built the rooted "\C:\…" spelling,
 * which is not the file and failed the read. Linux and macOS keep their own
 * spelling and are covered by the rest of the suite. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../index.js";
import { NODE_BRIDGE_ABI } from "./libnode.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test.skipIf(process.platform !== "win32")("a Node-island program compiles on Windows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-island-win-"));
  dirs.push(dir);
  const pack = join(dir, "pack");
  mkdirSync(pack);
  writeFileSync(join(pack, "libnode.dll"), "lib");
  writeFileSync(join(pack, "libscr_node_bridge.dll"), "bridge");
  writeFileSync(
    join(pack, "manifest.json"),
    JSON.stringify({
      nodeVersion: "24.22.0",
      bridgeAbi: NODE_BRIDGE_ABI,
      files: { "libnode.dll": {}, "libscr_node_bridge.dll": {} },
    }),
  );
  writeFileSync(join(dir, "helper.cjs"), "exports.answer = () => 42;\n");
  writeFileSync(
    join(dir, "main.ts"),
    'import { callSync } from "@scriptc/node";\nconsole.log(callSync<number>("./helper.cjs", "answer"));\n',
  );
  const previous = process.env["SCRIPTC_LIBNODE"];
  process.env["SCRIPTC_LIBNODE"] = pack;
  try {
    const outPath = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env["SCRIPTC_LIBNODE"];
    else process.env["SCRIPTC_LIBNODE"] = previous;
  }
});
