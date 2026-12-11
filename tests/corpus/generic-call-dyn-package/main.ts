// Package modules call generics another package module implements in
// JavaScript and publishes in an adjacent declaration: es-toolkit's compat
// camelCase calling string/capitalize at an untyped value (the instantiated
// result is Capitalize<any> = any) and compat/string/flatFirst calling
// array/flatten at an untyped value (its declared result is any[]). Both
// are checked-dynamic values. Before the fix the instantiations refused
// SC2011 and SC2009; the program must match Node.
import { camelCase } from "case-kit";
import { flatFirst } from "case-kit/dist/compat/string/flatFirst.mjs";

const input: any = "the HTTP-server request";
console.log(camelCase(input));
console.log(camelCase("already camelCase"));
console.log(camelCase(""));

const boxed: any = [1, [2, 3]];
console.log(flatFirst(boxed));
