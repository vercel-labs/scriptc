import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.SCRIPTC_RUNTIME_PACK_ROOT = root;
// The pack is published only from a release build, which builds it with
// build:native and verifies the artifacts before packing. A checkout that
// has not built it (a release rehearsal packing every package, or a local
// `pnpm pack` before `build:native`) has no manifest to verify; packing the
// package manifest alone is the truthful result there. The release build job
// runs this verification itself once the artifacts exist, so an unbuilt pack
// cannot reach npm through it.
if (!existsSync(join(root, "runtime-pack.json"))) {
  // The release build job passes --require: there the pack must exist.
  if (process.argv.includes("--require")) {
    process.stderr.write(
      "@scriptc/runtime-win32-arm64-msvc: no runtime-pack.json after build:native; the release build did not produce the pack\n",
    );
    process.exit(1);
  }
  process.stdout.write(
    "@scriptc/runtime-win32-arm64-msvc: no runtime-pack.json in this tree (runtime pack not built here); packing the package manifest only\n",
  );
  process.exit(0);
}
await import("../../runtime-pack-common/scripts/verify.mjs");
