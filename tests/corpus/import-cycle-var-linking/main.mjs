// Module var bindings are initialized to undefined during linking, before
// either side of an import cycle can evaluate and read them.
import "./a.mjs";
