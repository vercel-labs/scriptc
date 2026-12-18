// A copied dependency's declaration re-exports the value from the package it
// was copied out of, while the copy's JavaScript exports the binding it
// defines itself. Node runs the JavaScript: the value is the copy's own.
import { createSliderController } from "./deps/d13-slider.js";

console.log(typeof createSliderController, createSliderController().value);

// The same export through a dynamic import's namespace: Node reads the
// module's own binding there too.
const d13 = await import("./deps/d13-slider.js");

console.log(typeof d13.createSliderController, d13.createSliderController().value);
