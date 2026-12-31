// @ts-nocheck
// Reflect.defineProperty on process.env: every argument expression runs, in order, before the property is defined.
let log = "";
const result = Reflect.defineProperty(
  process.env,
  (log += "k", "SCRIPTC_SURPLUS"),
  { value: (log += "v", "surplus"), writable: true, enumerable: true, configurable: true },
  (log += "e", "ignored"),
);
console.log("surplus:", result, process.env.SCRIPTC_SURPLUS ?? "(unset)", log);
let rejected = "";
try {
  Reflect.defineProperty(process.env, "SCRIPTC_SURPLUS", { value: "x" }, (rejected += "r", "ignored"));
} catch (error) {
  console.log("rejected surplus:", error.code, rejected);
}
