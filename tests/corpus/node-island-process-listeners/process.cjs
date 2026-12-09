// Process events from island code, with the listener function kept by label
// so the program can register and remove the same value.
const listeners = new Map();

function listener(label) {
  let fn = listeners.get(label);
  if (fn === undefined) {
    fn = (name, number) => console.log(`island ${label} ${name} ${typeof number}`);
    listeners.set(label, fn);
  }
  return fn;
}

exports.listen = (signal, label) => {
  process.on(signal, listener(label));
};

exports.unlisten = (signal, label) => {
  process.removeListener(signal, listener(label));
};

exports.listener = (label) => listener(label);

exports.listenExit = (label) => {
  process.on("exit", () => console.log(`island exit ${label}`));
};
