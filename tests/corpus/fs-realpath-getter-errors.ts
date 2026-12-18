// A getter-backed encoding and a path error: Node reads the encoding in
// getOptions (once, and again to validate it unless it is 'buffer'), then
// resolves the path; the JavaScript form's result conversion reads the
// encoding again only after the path resolved. A getter that throws at one
// of those reads must therefore win or lose against ENOENT exactly where
// Node's read lands. Node is the oracle.
import { realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath as fspRealpath } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-rpge-"));
const real = join(dir, "r.txt");
writeFileSync(real, "x");
const link = join(dir, "l.txt");
symlinkSync(real, link);
const missing = join(dir, "missing");
const boom = () => Object.assign(new Error("getter"), { code: "EGET" });

function stateful(throwAt: number, value = "utf8") {
  let reads = 0;
  return {
    get encoding() {
      reads += 1;
      if (reads === throwAt) throw boom();
      return value;
    },
    get reads() {
      return reads;
    },
  };
}

for (const at of [1, 2, 3, 4]) {
  const options = stateful(at);
  try {
    realpathSync(missing, options as any);
    console.log("missing throw", at, "no-throw", options.reads);
  } catch (error: any) {
    console.log("missing throw", at, error.code, options.reads);
  }
}
for (const at of [1, 2, 3]) {
  const options = stateful(at);
  try {
    console.log("existing throw", at, "ok", realpathSync(link, options as any));
  } catch (error: any) {
    console.log("existing throw", at, error.code, options.reads);
  }
}
for (const at of [1, 2, 3, 4]) {
  const options = stateful(at);
  try {
    console.log("native missing throw", at, "ok", realpathSync.native(missing, options as any));
  } catch (error: any) {
    console.log("native missing throw", at, error.code, options.reads);
  }
}
let counted = 0;
const counting = { get encoding() { counted += 1; return "utf8"; } };
try {
  realpathSync(missing, counting as any);
} catch (error: any) {
  console.log("missing count", error.code, counted);
}
(async () => {
  for (const at of [1, 2, 3, 4]) {
    const options = stateful(at);
    try {
      console.log("promise missing throw", at, "ok", await fspRealpath(missing, options as any));
    } catch (error: any) {
      console.log("promise missing throw", at, error.code, options.reads);
    }
  }
  rmSync(dir, { recursive: true, force: true });
})();
