// The preload `scriptc dev` passes to Node.js:
//   node --import <this file> app.ts
// The command sets SCRIPTC_DEV_* for it; nothing here reads project code
// before the hooks are installed.

import { registerDevHooks } from "./loader.mjs";

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`scriptc dev: ${name} is not set; run the program with scriptc dev, not node`);
  return value;
}

const shims = JSON.parse(required("SCRIPTC_DEV_SHIMS"));
if (!Array.isArray(shims) || shims.some((path) => typeof path !== "string"))
  throw new Error("scriptc dev: SCRIPTC_DEV_SHIMS must be a JSON array of directories");

registerDevHooks({
  projectRoot: required("SCRIPTC_DEV_PROJECT_ROOT"),
  configFrom: process.env["SCRIPTC_DEV_TSCONFIG_CWD"] ?? undefined,
  shimsRoots: shims,
  refusalsPath: required("SCRIPTC_DEV_REFUSALS"),
  cacheDirectory: process.env["SCRIPTC_DEV_CACHE_DIR"] ?? null,
  nodeVersion: required("SCRIPTC_DEV_NODE_VERSION"),
});
