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
 */
const addon = process.env["NAPI_ADDON"]!;
const mode = process.env["NAPI_MODE"] ?? "load";
// The module's exports inherit an array: a plain object whose prototype is
// not an object-entry table. Property reflection must walk each level by its
// own kind, so the inherited indices count and nothing reinterprets the
// array's element storage as entries.
const module: any = { exports: Object.create([1, 2]) };
module.exports.own = 3;

if (mode === "load") {
  // The addon writes exports.acc during its init; the setter counts the
  // call, and a host that frees the setter before calling it crashes here.
  let accessorSets = 0;
  Object.defineProperty(module.exports, "acc", {
    configurable: true,
    set(_value: unknown) {
      accessorSets += 1;
    },
  });
  process.dlopen(module, addon);
  console.log("driver loaded");
  console.log("driver accessor", accessorSets);
  console.log("driver node", process.version);
  const api: any = module.exports;
  if (typeof api.add === "function") {
    console.log("p4 add", api.add(2, 3));
    console.log("p4 mul", api.mul(6, 7));
    const receiver = { tag: "r" };
    console.log("p4 this", api.self.call(receiver) === receiver);
    try {
      api.boom();
    } catch (error: any) {
      console.log("p4 throw", error.code, error.message, error instanceof Error, error.name);
    }
    console.log(
      "p4 catch",
      String(
        api.catchIt(() => {
          throw new Error("kaboom");
        }),
      ),
    );
  }
  if (typeof api.pad === "function") {
    api.pad(1, 2);
    console.log(
      "p4 thiskind",
      api.thisKind.call(5),
      api.thisKind.call(null),
      api.thisKind.call(undefined),
      api.thisKind.call("s"),
    );
    console.log("p4 nest", api.nest(18, api.nest));
  }
} else if (mode === "fatal") {
  process.dlopen(module, addon);
  try {
    (module.exports as any).fatal();
    console.log("driver caught");
  } catch {
    console.log("driver caught");
  }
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
} else {
  throw new Error(`unknown NAPI_MODE ${mode}`);
}
