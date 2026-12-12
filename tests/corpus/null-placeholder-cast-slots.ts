// A null or undefined placeholder asserted through `unknown` keeps running as
// in Node wherever its slot can hold it: a slot typed with the unit, a
// parameter that admits it, a value nothing stores. A class field declared
// with a definite assignment assertion reserves the field until a later
// assignment. A class, record or array slot cannot hold the unit, and the
// build names such a cast (SC2017, tests/diagnostics/null-placeholder-cast.ts).
class Model {
  draws = 0;
}

// The placeholder typed with its unit, read with a non-null assertion after
// the assignment.
const player = {
  model: null as Model | null,
  health: 100,
};
function init(): void {
  player.model = new Model();
}
console.log(player.model === null);
init();
console.log(player.health, player.model!.draws);

// A read before the assignment fails as in Node.
const idle = { model: null as Model | null };
try {
  console.log(idle.model!.draws);
} catch (error) {
  console.log("unassigned", error instanceof TypeError);
}

// Through `unknown` into a slot that holds the unit.
const actor = { model: null as unknown as Model | null, spare: undefined as unknown as Model | undefined };
console.log(actor.model === null, actor.spare === undefined);
actor.model = new Model();
actor.model.draws += 2;
console.log(actor.model.draws);

// Into a parameter that admits it, and as a value nothing stores.
function describe(model: Model | null): string {
  return model === null ? "none" : `draws ${model.draws}`;
}
console.log(describe(null as unknown as Model), describe(new Model()));
void (null as unknown as Model);

// A class field reserved with a definite assignment assertion.
class Scene {
  camera!: Model;
  start(): void {
    this.camera = new Model();
    this.camera.draws = 3;
  }
}
const scene = new Scene();
scene.start();
console.log(scene.camera.draws);
