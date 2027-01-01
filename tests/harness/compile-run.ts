import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
export const sanitize = process.env["SCRIPTC_SAN"] === "1";

function stripAsanFiberWarning(s: string): string {
  return s.replace(
    /^==\d+==WARNING: ASan doesn't fully support makecontext\/swapcontext.*\n/gm,
    "",
  );
}

export async function compileAndRun(
  source: string,
  options: { name: string; ext?: string },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const ext = options.ext ?? "cjs";
  const key = createHash("sha256")
    .update(source)
    .update(`${ext}${sanitize ? "san" : "plain"}`)
    .digest("hex")
    .slice(0, 16);
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests", `case-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${options.name}.${ext}`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, options.name),
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "edge program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], {
      encoding: "utf8",
      timeout: 60_000,
    });
    return { stdout, stderr: stripAsanFiberWarning(stderr), exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: unknown; signal?: unknown };
    if (typeof failure.code !== "number" && typeof failure.signal !== "string") throw error;
    return {
      stdout: failure.stdout ?? "",
      stderr: stripAsanFiberWarning(failure.stderr ?? ""),
      exitCode: typeof failure.code === "number" ? failure.code : -1,
    };
  }
}
