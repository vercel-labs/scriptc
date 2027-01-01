// Per-connection state keyed by the socket, the shape issue #5698 reported:
// a WeakMap from the socket to its AbortController, and a WeakSet of open
// sockets. A socket is an object, so Node stores it and answers both
// collections; the native build threw at the first add instead. The dial to
// a closed port fails after these lines, where the error listener keeps it
// silent in both runtimes.
const socket = new WebSocket("ws://127.0.0.1:9");
socket.addEventListener("error", () => {});

const controller = new AbortController();
const controllers = new WeakMap();
controllers.set(socket, controller);
console.log("map", controllers.has(socket), controllers.get(socket) === controller);

const opened = new WeakSet();
opened.add(socket);
console.log("set", opened.has(socket), opened.delete(socket), opened.has(socket));
console.log("done");
