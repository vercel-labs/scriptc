import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.SCRIPTC_RUNTIME_PACK_ROOT = root;
// The pack is published only from a release build, which builds it with
// build:native and verifies the artifacts before packing. A tree without the
// pack fails here, as every other runtime pack's prepack does: a rehearsal
// that packs a manifest with no payload would hide the missing pack.
await import("../../runtime-pack-common/scripts/verify.mjs");
