// Reading a loading member as a value evaluates the receiver exactly once,
// as Node does: a helper returning a Module runs its effects, and one that
// throws throws, before the prototype's member is answered.

let effects = 0;
function view(): ScriptcModule {
  effects += 1;
  return module;
}

const first = view().require;
console.log(typeof first, effects);

const second = view().require;
console.log(typeof second, effects);

function throwing(): ScriptcModule {
  throw new Error("boom");
}
try {
  const unreachable = throwing().require;
  console.log(typeof unreachable, effects);
} catch (error) {
  console.log((error as Error).message, effects);
}
