// A static Symbol.hasInstance hook reading a private static field reads the
// declaring class's private slot (with brand check), never a public property
// named "#flag".
class Base {
  static #flag = "secret";
  static [Symbol.hasInstance](v: any) {
    return v !== null && typeof v === "object" && v.k === this.#flag;
  }
}
class Sub extends Base {}

const baseCtor: any = Base;
const subCtor: any = Sub;
const spoof: any = {
  "#flag": "spoof",
  [Symbol.hasInstance]: baseCtor[Symbol.hasInstance],
};

console.log("base match:", { k: "secret" } instanceof Base);
console.log("base miss:", { k: "spoof" } instanceof Base);

baseCtor["#flag"] = "spoof";
console.log(
  "base public shadow ignored:",
  { k: "spoof" } instanceof Base,
  { k: "secret" } instanceof Base,
);

try {
  console.log("sub:", { k: "secret" } instanceof subCtor);
} catch (e: any) {
  console.log("sub threw:", e.name);
}
try {
  console.log("spoof:", { k: "spoof" } instanceof spoof);
} catch (e: any) {
  console.log("spoof threw:", e.name);
}
