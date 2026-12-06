/** Partitioning a sanitized program's LLVM with the native helper. The
 * in-process splitter repeats each shard's declarations, which a large debug
 * module can turn into several times its own text; the helper's text
 * partitioner emits only the declarations each partition references, and its
 * placement is stable across edits, so a shard's object cache entry survives
 * an unrelated source change. */
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { nativeProgramPartitions } from "../native-codegen-core.js";
import { partitionNativeProgram } from "../native-codegen.js";
import type { LlvmProgramShard, LlvmProgramSplit } from "./split.js";

/** Modules smaller than this stay one translation unit: dividing them starts
 * more compiler processes than it saves. */
const SANITIZED_PARTITION_MINIMUM_BYTES = 32 * 1024 * 1024;

/** A split whose shard sources read files the caller must keep until the
 * build has compiled every shard. */
export interface PartitionedProgramSplit extends LlvmProgramSplit {
  directory: string;
}

/** Divides the sanitized LLVM text at `path` into helper partitions. Returns
 * null when the module is small enough for one translation unit, the
 * installed helper has no `partition` command, or the module is outside the
 * text partitioner's grammar; the caller then keeps its single TU or its
 * in-process split. */
export async function splitSanitizedProgramFile(
  path: string,
  options: { minimumBytes?: number } = {},
): Promise<PartitionedProgramSplit | null> {
  const bytes = statSync(path).size;
  if (bytes < (options.minimumBytes ?? SANITIZED_PARTITION_MINIMUM_BYTES)) return null;
  const count = nativeProgramPartitions(bytes, /*unoptimized=*/ true);
  if (count < 2) return null;
  // Beside the module: the same filesystem, and the build removes it.
  const directory = `${path}.partitions-${process.pid}-${Math.random().toString(36).slice(2)}`;
  mkdirSync(directory, { recursive: true });
  const outputs = Array.from({ length: count }, (_, index) =>
    join(directory, `program-${index.toString().padStart(3, "0")}.ll`),
  );
  const symbolsPath = join(directory, "public-symbols.txt");
  let partition;
  try {
    partition = await partitionNativeProgram({
      inputPath: path,
      outputPaths: outputs,
      symbolsPath,
    });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  if (partition === null) {
    rmSync(directory, { recursive: true, force: true });
    return null;
  }
  const publicSymbols = readFileSync(symbolsPath, "utf8")
    .split("\n")
    .filter((name) => name !== "");
  const shards: LlvmProgramShard[] = outputs.map((file, index) => ({
    name: `program-${index.toString().padStart(3, "0")}.ll`,
    source: () => readFileSync(file, "utf8"),
  }));
  return {
    // The partitioner already promoted the definitions another partition
    // references to hidden visibility; the relocatable merge demotes every
    // symbol the original module did not export.
    promotedSymbols: [],
    publicSymbols,
    shards,
    directory,
  };
}
