// @exit: 1
// An empty import clause still loads the JSON module: Node needs the
// attribute and fails the load before any body runs.
import {} from "./data.json";

console.log("never");
