// An empty, open stream body: the read starts, then the controller closes
// in the same turn. Node settles the body read a job later, so a
// Content-Type written by a microtask queued before the close still reaches
// blob(); settling inside the close call captures the headers too early.
let controller;
const stream = new ReadableStream({ start(c) { controller = c; } });
const response = new Response(stream);
const blob = response.blob();
queueMicrotask(() => response.headers.set("content-type", "text/plain"));
controller.close();
console.log("blob", JSON.stringify((await blob).type));
