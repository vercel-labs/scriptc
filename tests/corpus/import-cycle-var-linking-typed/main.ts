// A typed var is still undefined during ES-module linking when an import
// cycle reads it before its assignment; the annotation must not narrow
// that real value away.
import "./a.ts";
