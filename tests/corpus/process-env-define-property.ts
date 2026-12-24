// Object.defineProperty(process.env, …): Node's EnvDefiner trap takes only a data descriptor that spells writable, enumerable and configurable as true (the value joins the environment through ToString), and raises ERR_INVALID_OBJECT_DEFINE_PROPERTY for every other descriptor shape.
const attempt = (label: string, run: () => unknown): void => {
  try {
    run();
    console.log(label, "ok");
  } catch (error) {
    const thrown = error as Error & { code?: string };
    console.log(label, "threw", thrown.name, thrown.code ?? "(none)", thrown.message);
  }
};

Object.defineProperty(process.env, "SCRIPTC_DEFINE", { value: 42, writable: true, enumerable: true, configurable: true });
console.log("toString:", process.env.SCRIPTC_DEFINE);

const key = "SCRIPTC_" + "COMPUTED";
Object.defineProperty(process.env, key, { value: "computed", writable: true, enumerable: true, configurable: true });
console.log("computed key:", process.env[key]);

const provided = "short";
Object.defineProperty(process.env, "SCRIPTC_SHORT", { value: provided, writable: true, enumerable: true, configurable: true });
console.log("shorthand:", process.env.SCRIPTC_SHORT);

let order = "";
Object.defineProperty(process.env, (order += "k", "SCRIPTC_ORDER"), { value: (order += "v", "ordered"), writable: true, enumerable: true, configurable: true });
console.log("order:", order, process.env.SCRIPTC_ORDER);

const returned = Object.defineProperty(process.env, "SCRIPTC_RETURNED", { value: "returned", writable: true, enumerable: true, configurable: true }) as Record<string, string | undefined>;
console.log("returned:", returned["SCRIPTC_RETURNED"]);

attempt("missing flags", () => Object.defineProperty(process.env, "SCRIPTC_MISSING", { value: "x" }));
attempt("false flag", () => Object.defineProperty(process.env, "SCRIPTC_FALSE", { value: "x", writable: true, enumerable: false, configurable: true }));
attempt("accessor", () => Object.defineProperty(process.env, "SCRIPTC_ACCESSOR", { get: () => "x" }));
attempt("empty descriptor", () => Object.defineProperty(process.env, "SCRIPTC_EMPTY", {}));
attempt("symbol key", () => Object.defineProperty(process.env, Symbol.for("SCRIPTC_SYMBOL"), { value: "x", writable: true, enumerable: true, configurable: true }));
console.log("rejected wrote nothing:", process.env.SCRIPTC_MISSING ?? "(unset)", process.env.SCRIPTC_FALSE ?? "(unset)", process.env.SCRIPTC_ACCESSOR ?? "(unset)", process.env.SCRIPTC_EMPTY ?? "(unset)");

attempt("reflect", () => console.log("reflect answer:", Reflect.defineProperty(process.env, "SCRIPTC_REFLECT", { value: "reflected", writable: true, enumerable: true, configurable: true })));
console.log("reflected:", process.env.SCRIPTC_REFLECT);
attempt("reflect accessor", () => Reflect.defineProperty(process.env, "SCRIPTC_REFLECT_ACCESSOR", { set: () => {} }));
