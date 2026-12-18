/* node:crypto DiffieHellman lowering. DiffieHellmanGroup is structural in every
 * pinned @types/node, so a value typed DiffieHellmanGroup may hold either a
 * real group handle or a DiffieHellman handle. Key setters dispatch
 * dynamically, and the runtime rejects them on a real group. A spread argument
 * is refused by name before the call's arguments are lowered one by one.
 *
 * The Hono starter fixture pins @types/node 26, where DiffieHellmanGroup is a
 * class (and the checker keeps both union arms). The node-types fixture pins
 * @types/node 24, where DiffieHellmanGroup is an Omit alias.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, type CompileRequestResult } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const node26Project = join(repoRoot, "tests/fixtures/hono-starter");
const node24Project = join(repoRoot, "tests/fixtures/node-types");
const scratch: string[] = [];

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

async function compileIn(project: string, source: string): Promise<CompileRequestResult> {
  const dir = mkdtempSync(join(project, ".dh-lowering-"));
  scratch.push(dir);
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source);
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-dh-lowering-"));
  scratch.push(outDir);
  return compile(entry, {
    backend: "llvm",
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
}

async function lowerToIr(project: string, source: string): Promise<string> {
  const result = await compileIn(project, source);
  expect(result.ok, !result.ok ? JSON.stringify(result.diagnostics, null, 2) : "").toBe(true);
  if (!result.ok) throw new Error("the program was expected to lower");
  return readFileSync(result.artifact.path, "utf8");
}

function diagnosticsOf(result: CompileRequestResult): string[] {
  if (result.ok) return [];
  return result.diagnostics.map((diag) => `${diag.code} ${diag.message}`);
}

/** A call to key setters through a receiver whose static type is
 * DiffieHellmanGroup, called with the given handle kind. */
function setterThroughGroupTypedReceiver(handle: "group" | "diffieHellman"): string {
  const argument =
    handle === "group" ? `getDiffieHellman("modp2")` : "createDiffieHellman(Buffer.from([23]), 5)";
  return `import { createDiffieHellman, getDiffieHellman, type DiffieHellmanGroup } from "node:crypto";
function use(group: DiffieHellmanGroup) {
  // @ts-expect-error DiffieHellmanGroup has no key setters
  group.setPublicKey(Buffer.from([1]));
  return group.getPublicKey("hex");
}
console.log(use(${argument}));
`;
}

test("a DiffieHellman | DiffieHellmanGroup setter dispatches dynamically", async () => {
  const ir = await lowerToIr(
    node26Project,
    `import { createDiffieHellman, type DiffieHellman, type DiffieHellmanGroup } from "node:crypto";
const dh: DiffieHellman | DiffieHellmanGroup = createDiffieHellman(16);
// @ts-expect-error DiffieHellmanGroup has no key setters
dh.setPublicKey(Buffer.from([1]));
`,
  );
  expect(ir).toContain('"kind":"dynInvoke"');
  expect(ir).toContain('"method":"setPublicKey"');
  expect(ir).not.toContain("setPublicKey is not a function");
});

for (const [label, project] of [
  ["class", node26Project],
  ["alias", node24Project],
] as const) {
  test(`a ${label} DiffieHellmanGroup receiver holding a group dispatches setters dynamically`, async () => {
    const ir = await lowerToIr(project, setterThroughGroupTypedReceiver("group"));
    expect(ir).toContain('"method":"setPublicKey"');
    expect(ir).not.toContain("setPublicKey is not a function");
  });

  test(`a ${label} DiffieHellmanGroup receiver holding a DiffieHellman dispatches setters dynamically`, async () => {
    const ir = await lowerToIr(project, setterThroughGroupTypedReceiver("diffieHellman"));
    expect(ir).toContain('"method":"setPublicKey"');
    expect(ir).not.toContain("setPublicKey is not a function");
  });
}

test("spread arguments to a non-method DiffieHellman call are refused with SC2020", async () => {
  const diagnostics = diagnosticsOf(
    await compileIn(
      node26Project,
      `import { createDiffieHellman, type DiffieHellman, type DiffieHellmanGroup } from "node:crypto";
const dh: DiffieHellman | DiffieHellmanGroup = createDiffieHellman(16);
const args: Buffer[] = [Buffer.from([1])];
// @ts-expect-error DiffieHellmanGroup has no key setters
dh.missing(...args);
`,
    ),
  );
  expect(diagnostics.join("\n")).toContain("SC2020");
  expect(diagnostics.join("\n")).toContain("DiffieHellman.missing with spread arguments");
});
