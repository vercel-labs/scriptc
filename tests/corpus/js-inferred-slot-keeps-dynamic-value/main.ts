// A JavaScript package's unannotated binding or member holds the values the
// program stores, whatever the checker inferred: a lane variable the same
// function reassigns to a callback, copied into another binding and stored
// as a member of an untyped object; a shared record property another module
// fills in. Node answers the stored values, and the compiled program does
// the same.
import { move, pushLane, readShared, setShared } from "state-box";

const fn = () => "ran";
const sink: any = {};
move(fn, sink);
console.log("moved", typeof sink.value, sink.value());

setShared({ describe: () => "shared-x" });
console.log("shared", readShared());

const queue: any = { callbacks: null };
console.log("pushed", pushLane(fn, queue), typeof queue.callbacks[0], queue.callbacks[0]());
