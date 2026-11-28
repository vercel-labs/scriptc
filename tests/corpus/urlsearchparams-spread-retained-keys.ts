interface T {
  tenant?: string;
}
const t = JSON.parse('{"tenant":"t","extra":"x"}') as T;
const sp = new URLSearchParams({ ...t });
console.log("u2", sp.toString());
