// process.off removes the most recently added matching listener, as Node's
// removeListener does: with the same callback registered through on and once,
// the once registration goes, so the listener that stays fires every time.
let fires = 0;
const handler = (): void => {
  fires += 1;
};

process.on("SIGUSR2", handler);
process.once("SIGUSR2", handler);
process.off("SIGUSR2", handler);
process.kill(process.pid, "SIGUSR2");
setTimeout(() => {
  process.kill(process.pid, "SIGUSR2");
  setTimeout(() => {
    console.log(fires, process.listeners("SIGUSR2").length);
  }, 20);
}, 20);
