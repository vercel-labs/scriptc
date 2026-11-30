// A member write (`exports.flag = flag`) exports the value at the write,
// the same snapshot a table entry takes.
let flag = true;
exports.flag = flag;
flag = false;
