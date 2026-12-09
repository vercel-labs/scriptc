import * as helpers from "./b.ts";
export const base = 2;
// The namespace object stored as a value is what a cycle cannot
// initialize: a member read alone resolves to the exporter's binding.
export const held = helpers;
export const total: number = helpers.double(base);
