// @define: process.env.NODE_ENV="production"
// A bracket-key write whose key is a `const` string names the same variable
// in every run, so it cannot change the variable a --define fixes: the
// conditions the define decides still resolve at build time, and the write
// itself keeps Node's semantics.
const KEY = "SCRIPTC_CONST_KEY";
process.env[KEY] = "written";

const DEV = process.env.NODE_ENV !== "production";
if (DEV) {
  console.log("development branch");
} else {
  console.log("production branch");
}
console.log(process.env.NODE_ENV === "production" ? "production arm" : "development arm");
console.log(process.env[KEY], process.env.NODE_ENV);
for (const name of ["SCRIPTC_CONST_KEY"]) {
  console.log(name, process.env[name]);
}
delete process.env[KEY];
console.log(process.env[KEY] === undefined);
