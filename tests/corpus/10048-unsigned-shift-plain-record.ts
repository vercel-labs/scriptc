// A plain record keeps the ToUint32 result of >>>; only an Int32 member
// converts it with ToInt32 (tested in the Int32 harness).
const x = -1;
const o = { id: x >>> 0 };
console.log(o.id, x >>> 1);
