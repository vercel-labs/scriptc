// Inspecting process's default 'warning' listener creates its function value
// (Node installs one at startup). The runtime must release that value at
// exit: the sanitized lane's reference-count audit fails on a leak, so this
// program only inspects and exits.
const listeners = process.listeners("warning");
console.log(process.listenerCount("warning"), listeners.length, typeof listeners[0]);
