// A Blob chain's depth is program data: nesting a file-backed Blob keeps
// reading and freeing one level deep, a Blob built from the same empty
// sub-Blob twice per level still validates in linear time, and a file that
// changed underneath the chain still turns the read into NotReadableError.
// Usage: main <file> <levels> <nest|double|double-change>
import { openAsBlob, writeFileSync } from "node:fs";

const levels = Number(process.argv[3] ?? "0");
const mode = process.argv[4] ?? "double";
let blob = await openAsBlob(process.argv[2]!);
if (mode === "nest") {
  for (let i = 0; i < levels; i++) blob = new Blob([blob, "x"]);
} else {
  for (let i = 0; i < levels; i++) blob = new Blob([blob, blob]);
}
console.log("built", blob.size);
if (mode === "double-change") {
  writeFileSync(process.argv[2]!, "grown");
  try {
    const text = await blob.text();
    console.log("changed", text.length);
  } catch (error) {
    console.log("changed", (error as Error).name);
  }
} else {
  const text = await blob.text();
  console.log("read", text.length);
}
