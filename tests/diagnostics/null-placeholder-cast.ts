// `null as unknown as T` and its spellings reserve a slot of a class, record
// or array type for a value the program assigns later. Node erases both
// assertions and keeps null or undefined until a use fails on it; a compiled
// slot of such a type cannot hold it, so the build names the cast (SC2017)
// instead of throwing where the value is stored. The corpus program
// null-placeholder-cast-slots pins the slots that can hold the placeholder.
class Model {
  draws = 0;
}
interface Point {
  x: number;
  y: number;
}

// A property of an object literal, which the program assigns before it reads.
const player = {
  model: null as unknown as Model,
  health: 100,
};
function init(): void {
  player.model = new Model();
}
init();
console.log(player.health, player.model.draws);

// The other spellings: undefined, `any` as the inner hop, an old-style
// assertion, a variable, a class field, a record and an array slot.
const actor = { model: undefined as unknown as Model };
const other = { model: null as any as Model };
let later: Model = <Model>(<unknown>null);
class Scene {
  camera: Model = null as unknown as Model;
}
const origin = { at: null as unknown as Point };
const points: Point[] = undefined as unknown as Point[];
console.log(actor, other, later, new Scene(), origin, points);
