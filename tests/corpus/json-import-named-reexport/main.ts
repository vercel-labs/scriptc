// @exit: 1
// The same missing-export failure for a named re-export of a JSON module:
// instantiation fails before the module runs.
export { name } from "./data.json" with { type: "json" };
