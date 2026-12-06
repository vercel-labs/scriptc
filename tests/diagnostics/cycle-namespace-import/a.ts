import * as helpers from "./b.ts";
export const base = 2;
export const total: number = helpers.double(base);
// The namespace OBJECT as a value has no lowered representation, so this
// cycle keeps the fence even though plain member reads are lowered.
export const asValue = helpers;
