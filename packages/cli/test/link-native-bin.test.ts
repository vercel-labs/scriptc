import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { linkNativeBin } from "../scripts/link-native-bin.mjs";

const temporary: string[] = [];

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function packageTree(): { root: string; bin: string; project: string } {
  const base = mkdtempSync(join(tmpdir(), "scriptc-link-"));
  temporary.push(base);
  const root = join(base, "pkg");
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(base, ".bin"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "scriptc", bin: { scriptc: "launcher.mjs" } }),
  );
  writeFileSync(
    join(root, "launcher.mjs"),
    'console.log("launcher " + process.argv.slice(2).join(" "));\n',
  );
  const native = join(root, "bin", "scriptc");
  writeFileSync(native, '#!/bin/sh\nprintf "native %s\\n" "$*"\n');
  chmodSync(native, 0o755);
  return { root, bin: join(base, ".bin", "scriptc"), project: base };
}

function output(entry: string, ...args: string[]): string {
  return execFileSync(entry, args, { encoding: "utf8" }).trim();
}

describe("relinking the native compiler", () => {
  test("a symlinked bin entry keeps dev routed to the launcher", () => {
    const { root, bin, project } = packageTree();
    symlinkSync("../pkg/launcher.mjs", bin);
    expect(linkNativeBin(root, join(root, "bin", "scriptc"))).toBe(true);
    expect(lstatSync(bin).isFile()).toBe(true);

    expect(output(bin, "build", "app.ts")).toBe("native build app.ts");
    expect(output(bin, "dev", "app.ts")).toBe("launcher dev app.ts");
    // The native command runs in between, exactly the reported sequence.
    expect(output(bin, "--version")).toBe("native --version");
    expect(output(bin, "dev", "--compare", "app.ts")).toBe("launcher dev --compare app.ts");
    expect(output(bin, "dev", "app.ts")).toBe("launcher dev app.ts");
    expect(output(bin, "cache", "warm", "node")).toBe("launcher cache warm node");
    expect(output(bin, "cache", "warm", "runtime")).toBe("native cache warm runtime");
    expect(project).toContain("scriptc-link-");
  });

  test("a pnpm shim keeps its marker and routes dev", () => {
    const { root, bin } = packageTree();
    const marker = "../pkg/launcher.mjs";
    writeFileSync(
      bin,
      `#!/bin/sh\n# cmd-shim-target=${marker}\nexec node ${marker} "$@"\n# cmd-shim-target=${marker}\n`,
    );
    chmodSync(bin, 0o755);
    expect(linkNativeBin(root, join(root, "bin", "scriptc"))).toBe(true);
    const text = execFileSync("cat", [bin], { encoding: "utf8" });
    expect(text).toContain(`# cmd-shim-target=${marker}`);

    expect(output(bin, "run", "app.ts")).toBe("native run app.ts");
    expect(output(bin, "dev", "--watch")).toBe("launcher dev --watch");
    expect(output(bin, "cache", "warm", "node")).toBe("launcher cache warm node");
  });
});
