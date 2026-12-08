// The runtime's special events keep their contracts when the registration
// passes through an on override: a listener typed with the emitter's wide
// `(...args: any[]) => void` listener shape registers fine, 'error' without
// a listener still throws, 'newListener' fires as the runtime adds a
// listener, and listenerCount/eventNames read the same registry.
import { EventEmitter } from "node:events";

class Wide extends EventEmitter {
  on(event: string, listener: (...args: any[]) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
}

const w = new Wide();
w.on("error", (err: Error) => console.log("caught", err.message));
w.emit("error", new Error("boom"));
w.on("newListener", (name: string) => console.log("meta", name));
const onWatched = (n: number): void => console.log("watched", n);
w.on("watched", onWatched);
w.emit("watched", 3);
console.log("count", w.listenerCount("watched"), w.eventNames().length);
w.off("watched", onWatched);
w.emit("watched", 4);
console.log("after off", w.listenerCount("watched"));

const bare = new Wide();
try {
  bare.emit("error", new Error("unhandled"));
} catch (error) {
  console.log("threw", (error as Error).message);
}
