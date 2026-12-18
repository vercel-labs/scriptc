// Reading a loading member as a value evaluates the receiver exactly once,
// as Node does: a helper returning a Module runs its effects, and one that
// throws throws, before the prototype's member is answered.

let effects = 0;
function moduleView(): NodeModule {
  effects += 1;
  return module;
}
console.log(typeof moduleView().load, typeof moduleView()._compile, effects);

function throwing(): NodeModule {
  throw new Error("boom");
}
try {
  console.log(typeof throwing().require);
} catch (error) {
  console.log((error as Error).message, effects);
}
