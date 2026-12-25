// process.listeners answers the listener a program registered, also for a once
// registration: Node reports the callback itself, never a compiler wrapper, so
// identity comparisons and a later off(signal, listener) work on it.
let fired = 0;
const handler = (): void => {
  fired += 1;
};

process.once("SIGUSR1", handler);
const registered = process.listeners("SIGUSR1");
console.log(registered.length, registered[0] === handler, typeof registered[0]);

process.on("SIGUSR1", handler);
console.log(process.listeners("SIGUSR1").length, process.listeners("SIGUSR1")[1] === handler);

process.removeListener("SIGUSR1", handler);
console.log(process.listeners("SIGUSR1").length, fired);
