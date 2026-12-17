// A page passes listeners typed with the browser's event interfaces to a
// framework whose declarations name the DOM library
// (/// <reference lib="dom" />), as Preact's and React's do. The framework's
// JavaScript hands each callback the event object it was given: the event
// belongs to the runtime, so its type is a checked-dynamic value, and the
// fields the DOM declares (data, inputType, isComposing and the UIEvent
// base's detail, plus the specialised key and mouse fields) read through the
// checked-dynamic tier. Node erases the annotations and reads the same
// objects.
import { onInput, onKey, onMouse, onTarget, onUi } from "./fw.js";

onInput((event: InputEvent) => {
  console.log(event.data ?? "null", event.inputType, event.isComposing, event.detail);
});

onKey((event: KeyboardEvent) => {
  console.log(event.key, event.code, event.repeat, event.detail);
});

onMouse((event: MouseEvent) => {
  console.log(event.button, event.clientX, event.clientY, event.detail);
});

onUi((event: UIEvent) => {
  console.log(event.detail);
});

// The fixture shape: an inline arrow casts the event's target to the
// element interface and reads it.
console.log(onTarget((event: InputEvent) => (event.target as HTMLInputElement).value));
