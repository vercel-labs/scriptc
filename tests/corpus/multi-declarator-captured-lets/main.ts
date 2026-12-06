// One declaration list binds two names of different types, and closures
// read and assign both: the module globals and the closures share one
// storage per name.
let x = 0, running = 1;
function tick(): void {
  if (running === 0) return;
  x = (x + 1) % 10;
}
const stop = (): void => {
  running = 0;
};
tick();
stop();
tick();
console.log(x, running);
