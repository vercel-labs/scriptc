// A captured process.emit restored on the property still dispatches a signal
// registration: Node routes every emit through the property a program may
// replace, so restoring the original must not turn a manual signal emission
// into a false with no listener run.
let fired = 0;

const saved = process.emit;
process.emit = () => false;
process.emit = saved;

const listener = (): void => {
  fired += 1;
};
process.on("SIGUSR1", listener);
console.log(process.emit("SIGUSR1"), fired);

process.removeListener("SIGUSR1", listener);
console.log(process.listeners("SIGUSR1").length, fired);
