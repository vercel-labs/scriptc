#!/usr/bin/env node
/* Checks that a sharded lower builds the IR the single pass builds.
 *
 * Each corpus program is lowered to IR once normally and once for every
 * shard count in --shards, with SCRIPTC_LOWER_SHARDS set (shard-retention.ts).
 * A sharded pass retains each reachable-emit unit's function in the shard
 * its unit order assigns and merges the shards in that order; the texts
 * must be identical.
 *
 *   node scripts/sharded-lowering.mjs [--shards 2,4] [--stride 1] [--offset 0]
 *     [--limit N] [--jobs 8] [--entry <file.ts>]... [--out <dir>]
 *
 * --stride and --offset sample the corpus entries in name order. An --entry
 * (repeatable) is compiled beside the corpus ones, so a checkout outside the
 * repository (a large project) runs with --entry <file.ts>. Needs a built
 * compiler (pnpm build). Without --out it writes into a private per-run
 * directory under the system temp dir; results.json is created exclusively,
 * so an existing file (or a symlink) is refused rather than written through.
 * Prints the programs whose texts differ or that build in one mode only, and
 * exits with status 1 then. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "packages/compiler/dist");

if (process.argv[2] === "--child") {
  const [, , , entry, outPath, shards] = process.argv;
  if (shards !== "1") process.env["SCRIPTC_LOWER_SHARDS"] = shards;
  const { compile } = await import(pathToFileURL(join(dist, "index.js")).href);
  const outDir = join(tmpdir(), `scriptc-sharded-lowering-${process.pid}`);
  try {
    const result = await compile(entry, {
      outDir,
      outPath,
      backend: "llvm",
      outputKind: "ir",
    });
    if (!result.ok)
      process.stderr.write(
        `${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n")}\n`,
      );
    process.exitCode = result.ok ? 0 : 3;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
} else {
  await main();
}

async function main() {
  const { values } = parseArgs({
    options: {
      shards: { type: "string", default: "2,4" },
      stride: { type: "string", default: "1" },
      offset: { type: "string", default: "0" },
      limit: { type: "string", default: "100000" },
      jobs: { type: "string", default: String(Math.max(1, Math.floor(cpus().length / 2))) },
      entry: { type: "string", multiple: true, default: [] },
      out: { type: "string" },
    },
  });
  const shardCounts = values.shards.split(",").map((text) => {
    const count = Number(text);
    if (!Number.isInteger(count) || count < 2 || count > 64)
      throw new Error(`--shards takes shard counts from 2 to 64, not ${JSON.stringify(text)}`);
    return count;
  });
  // A private directory per run when no --out is given: a fixed shared path
  // under the temp dir is something another local user can create first.
  const out =
    values.out === undefined
      ? mkdtempSync(join(tmpdir(), "scriptc-sharded-"))
      : resolve(values.out);
  mkdirSync(out, { recursive: true });
  const corpus = join(root, "tests/corpus");
  const sampled =
    values.entry.length > 0
      ? values.entry.map((entry) => resolve(entry))
      : ["ts", "js", "mjs", "cjs"]
          .flatMap((ext) => [
            ...globSync(join(corpus, `*.${ext}`)),
            ...globSync(join(corpus, `*/main.${ext}`)),
          ])
          .sort()
          .filter((_, index) => index % Number(values.stride) === Number(values.offset))
          .slice(0, Number(values.limit));

  const child = (entry, outPath, shards) =>
    new Promise((done) => {
      const env = { ...process.env, SCRIPTC_NO_CACHE: "1", SCRIPTC_TIMING: "1" };
      if (shards === "1") delete env["SCRIPTC_LOWER_SHARDS"];
      const proc = spawn(
        process.execPath,
        [
          "--max-old-space-size=8192",
          fileURLToPath(import.meta.url),
          "--child",
          entry,
          outPath,
          shards,
        ],
        { stdio: ["ignore", "ignore", "pipe"], env },
      );
      let stderr = "";
      proc.stderr.on("data", (chunk) => (stderr += chunk));
      proc.on("close", (code) => done({ ok: code === 0, stderr }));
    });

  /** The unit-shards line SCRIPTC_TIMING prints, or null. */
  const shardStats = (stderr) => {
    const line = stderr.split("\n").find((text) => text.includes('"phase":"unit-shards"'));
    return line === undefined ? null : JSON.parse(line.slice(line.indexOf("{")));
  };

  const results = [];
  let next = 0;
  const work = async () => {
    for (;;) {
      const index = next++;
      if (index >= sampled.length) return;
      const entry = sampled[index];
      // Key outputs by the full relative path, extension included, plus a
      // digest of it: stripping the extension made same-stem entries share
      // files, so concurrent jobs overwrote each other's IR.
      const relative = entry.startsWith(corpus + "/") ? entry.slice(corpus.length + 1) : entry;
      const name = `${relative.replace(/[\\/]+/g, "__").replace(/[^A-Za-z0-9._-]/g, "_")}-${createHash("sha256").update(relative).digest("hex").slice(0, 12)}`;
      const paths = new Map([["1", join(out, `${name}.plain.ir.json`)]]);
      // Unlink a path a previous run (or another user) left before the
      // compiler writes it: unlinking removes a symlink rather than
      // following it.
      rmSync(paths.get("1"), { force: true });
      const plain = await child(entry, paths.get("1"), "1");
      const runs = [];
      for (const count of shardCounts) {
        const path = join(out, `${name}.shards-${count}.ir.json`);
        paths.set(String(count), path);
        rmSync(path, { force: true });
        runs.push({ count, result: await child(entry, path, String(count)) });
      }
      const result = {
        entry,
        plain: plain.ok,
        shards: {},
        stats: {},
        same: true,
        error: undefined,
      };
      for (const { count, result: run } of runs) {
        result.shards[String(count)] = run.ok;
        result.stats[String(count)] = shardStats(run.stderr);
        if (run.ok !== plain.ok) {
          result.error = (plain.ok ? run.stderr : plain.stderr).slice(-2000);
          result.same = false;
        } else if (plain.ok) {
          const same =
            readFileSync(paths.get("1"), "utf8") === readFileSync(paths.get(String(count)), "utf8");
          if (!same) result.same = false;
        }
      }
      if (result.same) for (const path of paths.values()) rmSync(path, { force: true });
      results.push(result);
    }
  };
  await Promise.all(Array.from({ length: Number(values.jobs) }, work));
  results.sort((a, b) => (a.entry < b.entry ? -1 : a.entry > b.entry ? 1 : 0));
  const resultsPath = join(out, "results.json");
  try {
    writeFileSync(resultsPath, JSON.stringify(results, null, 2), { flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    console.error(`refusing to overwrite ${resultsPath}; pass a new --out directory`);
    process.exitCode = 1;
    return;
  }

  const built = results.filter(
    (result) => result.plain && shardCounts.every((count) => result.shards[String(count)]),
  );
  const differ = built.filter((result) => !result.same);
  const oneMode = results.filter(
    (result) =>
      !built.includes(result) &&
      (result.plain || shardCounts.some((count) => result.shards[String(count)])),
  );
  const totals = { units: 0, perShard: {}, empty: {}, fallback: {} };
  for (const { stats } of results)
    for (const count of shardCounts) {
      const entry = stats[String(count)];
      if (entry === null || entry === undefined) continue;
      totals.units += entry.units;
      const counts = (totals.perShard[String(count)] ??= Array.from({ length: count }, () => 0));
      const perShard = entry.perShard ?? [];
      perShard.forEach((size, index) => {
        counts[index] = (counts[index] ?? 0) + size;
      });
      const empty = perShard.filter((size) => size === 0).length;
      if (entry.fallback !== undefined)
        totals.fallback[entry.fallback] = (totals.fallback[entry.fallback] ?? 0) + 1;
      totals.empty[String(count)] = (totals.empty[String(count)] ?? 0) + empty;
    }
  console.log(
    `${results.length} programs, ${built.length} built, ${differ.length} differ, ${oneMode.length} build in one mode only`,
  );
  for (const count of shardCounts) {
    const sizes = totals.perShard[String(count)];
    const empty = totals.empty[String(count)] ?? 0;
    console.log(
      `shards=${count}: ${sizes === undefined ? 0 : sizes.reduce((sum, size) => sum + size, 0)} units retained, ${empty} empty shard slots`,
    );
  }
  for (const [reason, count] of Object.entries(totals.fallback))
    console.log(`fallback ${reason}: ${count}`);
  for (const result of differ) console.log(`differs: ${result.entry}`);
  for (const result of oneMode) console.log(`builds in one mode only: ${result.entry}`);
  console.log(`results: ${resultsPath}`);
  if (differ.length > 0 || oneMode.length > 0) process.exitCode = 1;
}
