import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageRoot, "../..");
const read = (path: string): string => readFileSync(join(repoRoot, path), "utf8");
const readJson = <T>(path: string): T => JSON.parse(read(path)) as T;

interface NodeManifest {
  nodeVersion: string;
  source: string;
  platforms: Record<
    string,
    {
      url: string;
      sha256: string;
      sizeBytes: number;
      format: string;
      member: string;
      binary: string;
      binarySize: number;
      binarySha256: string;
    }
  >;
}

const manifest = readJson<NodeManifest>("packages/cli/dev/node-manifest.json");

describe("the pinned Node.js release", () => {
  test("matches every pin in the repository", () => {
    expect(read(".node-version").trim()).toBe(manifest.nodeVersion);
    expect(
      readJson<{ nodeVersion: string }>("packages/libnode-common/libnode.json").nodeVersion,
    ).toBe(manifest.nodeVersion);
    expect(
      readJson<{ nodeVersion: string }>("packages/experimental/refusals.json").nodeVersion,
    ).toBe(manifest.nodeVersion);
    expect(readJson<{ version: string }>("internal/compatibility/node-v24.json").version).toBe(
      manifest.nodeVersion,
    );
    expect(read("Dockerfile.sandbox")).toContain(`ARG NODE_VERSION=${manifest.nodeVersion}`);
  });

  test("pins one official archive per supported host", () => {
    expect(Object.keys(manifest.platforms).sort()).toEqual(
      ["darwin-arm64", "darwin-x64", "linux-arm64-gnu", "linux-x64-gnu", "win32-x64"].sort(),
    );
    for (const [key, entry] of Object.entries(manifest.platforms)) {
      expect(entry.url.startsWith(`https://nodejs.org/dist/v${manifest.nodeVersion}/`), key).toBe(
        true,
      );
      expect(entry.sha256, key).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.sizeBytes, key).toBeGreaterThan(1_000_000);
      expect(entry.member.startsWith(`node-v${manifest.nodeVersion}-`), key).toBe(true);
      expect(entry.binarySize, key).toBeGreaterThan(1_000_000);
      expect(entry.binarySha256, key).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.member.split("/").pop(), key).toBe(entry.binary);
      if (key === "win32-x64") {
        expect(entry.format).toBe("zip");
        expect(entry.member.endsWith("/node.exe")).toBe(true);
      } else {
        expect(entry.format).toBe("tar.gz");
        expect(entry.member.endsWith("/bin/node")).toBe(true);
      }
    }
    expect(manifest.source).toBe(`https://nodejs.org/dist/v${manifest.nodeVersion}/SHASUMS256.txt`);
  });

  test("every archive digest matches the publisher's checksum list", () => {
    const lines = new Map(
      read("packages/cli/dev/node-SHASUMS256.txt")
        .split("\n")
        .map((line) => /^([0-9a-f]{64}) {2}(\S+)$/.exec(line.trim()))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => [match[2]!, match[1]!]),
    );
    for (const [key, entry] of Object.entries(manifest.platforms)) {
      const name = new URL(entry.url).pathname.split("/").pop();
      expect(lines.get(name!), key).toBe(entry.sha256);
    }
  });

  test("keeps the package free for users who never run the command", () => {
    const pkg = readJson<{
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      files?: string[];
    }>("packages/cli/package.json");
    for (const lifecycle of ["preinstall", "install", "postinstall"])
      expect(pkg.scripts?.[lifecycle], lifecycle).toBeUndefined();
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
    for (const name of Object.keys(pkg.optionalDependencies ?? {}))
      expect(name.startsWith("@scriptc/cli-"), name).toBe(true);
    expect(pkg.files).not.toContain("dev");
    expect(existsSync(join(packageRoot, "dev", "node-manifest.json"))).toBe(true);
    expect(existsSync(join(packageRoot, "dev", "register.mjs"))).toBe(true);
    // The published platform package carries the development files beside
    // the native compiler.
    const platform = readJson<{ scripts: Record<string, string> }>(
      "packages/cli-linux-x64-gnu/package.json",
    );
    expect(platform.scripts.prepack).toContain("scripts/stage-dev.mjs");
  });

  test("keeps a place in the load hook for checked casts", async () => {
    const loader = await import("../dev/loader.mjs");
    expect(typeof loader.setCheckedCastRewrite).toBe("function");
  });
});
