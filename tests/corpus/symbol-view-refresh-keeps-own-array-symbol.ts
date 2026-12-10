// A native array's refreshed view keeps an own symbol the program added
// through the view when the array's prototype carries the same symbol: the
// refresh copies the symbols only the cached view holds, and the prototype's
// inherited symbol must not read as the native field.
const SYM = Symbol.for("scriptc:own-array-symbol");
(Array.prototype as any)[SYM] = "proto";
const a: any = [1, 2];
a[SYM] = "own";
a.push(3);
console.log(a[SYM], a.length, a[0], a[2], (Array.prototype as any)[SYM]);
