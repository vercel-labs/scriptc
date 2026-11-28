// A retained own key the TypeScript type does not declare is copied by the
// spread, and every value (declared or not) is captured at the spread's
// position, so a later initializer that mutates the source cannot change it.
interface Known {
  tenant?: string;
}
const retained = JSON.parse('{"tenant":"t","extra":"x"}') as Known;
console.log(new URLSearchParams({ ...retained }).toString());

const late = JSON.parse('{"b":"2"}') as Known;
const mutated = new URLSearchParams({ ...late, a: (late.tenant = "changed", "1") });
console.log(mutated.toString());
console.log(late.tenant);
