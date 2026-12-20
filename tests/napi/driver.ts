/* The harness's process.dlopen driver. It is ordinary Node/TypeScript and
 * runs under the Node oracle unchanged (Node 24 strips the types), so both
 * sides execute the same program.
 *
 * NAPI_ADDON names the fixture shared object; NAPI_MODE picks the case:
 *   load   — a plain object module; the addon's init runs.
 *   twice  — two loads of the same shared object, each with its own module.
 *   fail   — the same load, with the thrown error's code and message.
 *   flags  — the RTLD flags given as 0, which the platform loader refuses.
 *   module — a module object with no exports member (Node's TypeError).
 *   filename: a module whose filename getter throws, so nothing is loaded and
 *            the getter's error is what propagates.
 */
const addon = process.env["NAPI_ADDON"]!;
const mode = process.env["NAPI_MODE"] ?? "load";
const module = { exports: {} };

if (mode === "load") {
  process.dlopen(module, addon);
  console.log("driver loaded");
  console.log("driver node", process.version);
} else if (mode === "twice") {
  process.dlopen(module, addon);
  const again = { exports: {} };
  process.dlopen(again, addon);
  console.log("driver twice same_exports", module.exports === again.exports);
} else if (mode === "fail") {
  try {
    process.dlopen(module, addon);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    console.log("driver error", err.code, err.message.split(addon).join("<addon>"));
  }
} else if (mode === "flags") {
  try {
    process.dlopen(module, addon, 0);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    console.log("driver error", err.code, err.message.split(addon).join("<addon>"));
  }
} else if (mode === "module") {
  try {
    process.dlopen({} as object, addon);
  } catch (error) {
    const err = error as TypeError;
    console.log("driver error", err.name, err.message);
  }
} else if (mode === "filename") {
  const throwing: any = { exports: {} };
  Object.defineProperty(throwing, "filename", {
    get(): string {
      throw new Error("filename getter threw");
    },
  });
  try {
    process.dlopen(throwing, addon);
    console.log("driver loaded");
  } catch (error) {
    const err = error as Error;
    console.log("driver error", err.name, err.message);
  }
  console.log("driver after");
} else {
  throw new Error(`unknown NAPI_MODE ${mode}`);
}
