import assert from "node:assert";

const rejectsValue: any = assert.rejects;
rejectsValue({ then() { console.log("then ran"); }, catch() {} }, { message: "kept" });
console.log("done");
