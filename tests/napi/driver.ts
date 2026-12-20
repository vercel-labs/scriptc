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
// The module's exports inherit an array: a plain object whose prototype is
// not an object-entry table. Property reflection must walk each level by its
// own kind, so the inherited indices count and nothing reinterprets the
// array's element storage as entries.
const module: any = { exports: Object.create([1, 2]) };
module.exports.own = 3;
// Key-walk fixtures the addon fills in: a plain object two empty prototypes
// deep, and an array whose prototype is a plain object, so an index reaches the
// array only through the prototype chain. Both are hidden, so the key counts
// the other cases print are unchanged.
Object.defineProperty(module.exports, "chain", {
  value: Object.create(Object.create({})),
  enumerable: false,
  configurable: true,
});
const tailed: number[] = [1];
Object.setPrototypeOf(tailed, {});
Object.defineProperty(module.exports, "tailed", {
  value: tailed,
  enumerable: false,
  configurable: true,
});
// An object whose prototype is a frozen object: writing the inherited
// read-only `ro` is a successful no-op, as is a write to a getter-only own
// accessor, and a host that throws instead fails the comparison.
// A sealed receiver whose prototype carries an accessor: the setter still
// runs for `hook`, because sealing refuses a new own property, not an
// inherited accessor's write.
let hookValue = 0;
Object.defineProperty(module.exports, "sealed", {
  value: Object.seal(
    Object.create({
      set hook(value: number) {
        hookValue = value;
      },
      get hook() {
        return hookValue;
      },
    }),
  ),
  enumerable: false,
  configurable: true,
});
// A wide fixture for the all-names walk: many own enumerable keys, one
// non-enumerable own key, and a prototype that repeats a name and adds one of
// its own, so shadowing and dedup are exercised at size as well as at depth.
const widePrototype = { k0: "shadowed", inherited: 1 };
const wide: any = Object.create(widePrototype);
for (let i = 0; i < 20000; i++) wide[`k${i}`] = i;
Object.defineProperty(wide, "hidden", { value: 1, enumerable: false, configurable: true });
Object.defineProperty(module.exports, "wide", {
  value: wide,
  enumerable: false,
  configurable: true,
});
Object.defineProperty(module.exports, "probe", {
  value: Object.create(Object.freeze({ ro: 1 })),
  enumerable: false,
  configurable: true,
});
// A getter-only own accessor: a Node-API write to it is a successful no-op
// that keeps the getter's answer, in every mode.
Object.defineProperty(module.exports, "only_get", {
  configurable: true,
  get() {
    return 9;
  },
});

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
  if (api.p7Ok && api.p7Err) {
    api.p7Ok.then((v: number) => console.log("p7 resolved", v));
    api.p7Err.catch((e: string) => console.log("p7 rejected", e));
  }
} else if (mode === "fatal") {
  process.dlopen(module, addon);
  try {
    (module.exports as any).fatal();
    console.log("driver caught");
  } catch {
    console.log("driver caught");
  }
} else if (mode === "elements") {
  // A compiled array reaches the addon as a live capsule, and the addon reads
  // it length-and-index. One element per read keeps the loop linear: a read
  // that rebuilds the array for every index makes it quadratic.
  process.dlopen(module, addon);
  const api: any = module.exports;
  // Large enough that a read rebuilding the capsule per index cannot finish in
  // the suite's timeout: the loop is only usable if each read answers from the
  // live capsule.
  const size = 40000;
  const values: number[] = [];
  for (let i = 0; i < size; i++) values.push(i % 7);
  api.sumElements(values);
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
