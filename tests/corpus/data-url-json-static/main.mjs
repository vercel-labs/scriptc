// A static JSON data: URL import loads with its type attribute, and the
// attribute survives a static re-export.
import json from "data:application/json,%7B%22a%22%3A1%7D" with { type: "json" };
import reexported from "./reexport.mjs";

console.log("json", json.a, reexported.b);
