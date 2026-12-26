/* fs.writeFile reads options.encoding exactly as often as Node: the
 * 'buffer' comparison in getOptions, assertEncoding's second read, and
 * Buffer.from's third. A stateful getter therefore answers those three
 * reads, and the third answer — a number, not an encoding name — still
 * writes the string as UTF-8 because only the first read picks a decoder. */
import { readFileSync, unlinkSync, writeFile, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const path = join(tmpdir(), "scriptc-write-encoding-getter.txt");
writeFileSync(path, "original");

const steps: Array<string | number> = ["utf8", "utf8", 42];
let reads = 0;
const options: Record<string, unknown> = {};
Object.defineProperty(options, "encoding", {
  enumerable: true,
  get() {
    reads += 1;
    return steps[reads - 1 < steps.length ? reads - 1 : steps.length - 1];
  },
});

writeFile(path, "replacement", options, (error: unknown) => {
  console.log("reads:", reads);
  console.log("error:", error === null || error === undefined ? "none" : "failed");
  console.log("content:", readFileSync(path, "utf8"));
  unlinkSync(path);
});
