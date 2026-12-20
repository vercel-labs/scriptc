// A parameter typed node:sqlite's `SQLInputValue`. Its last arm is the
// ambient `ScriptcBufferView` supertype every typed array and DataView
// shares, so a view argument must check into the parameter as the value a
// view-typed slot holds, narrow through `ArrayBuffer.isView`, and read its
// own `byteLength` there (Fixes #5605).
import type { SQLInputValue } from "node:sqlite";

const size = (value: SQLInputValue) => (ArrayBuffer.isView(value) ? value.byteLength : 0);

console.log(size(new Uint8Array(8)));
console.log(size(new Uint8Array(0)));
console.log(size(new Int16Array(3)));
console.log(size(new Float64Array(2)));
console.log(size(new Uint8ClampedArray(4)));
console.log(size(new DataView(new ArrayBuffer(5), 1, 3)));
console.log(size(Buffer.from([1, 2, 3])));
console.log(size(5));
console.log(size(5n));
console.log(size("four"));
console.log(size(null));

const offset = (value: SQLInputValue) => (ArrayBuffer.isView(value) ? value.byteOffset : -1);
const view = new Uint8Array(new ArrayBuffer(16), 4, 8);
console.log(offset(view), view.byteLength, size(view));
