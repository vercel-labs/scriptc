// Times capture-name validation for n distinct names plus a duplicate last
// one. Every part is parsed (and checked for a duplicate) before the
// constructor rejects the pattern, so this bounds the parser, not the
// regexp engine's capture limit.
const n = Number(process.argv[2]);
const names: string[] = [];
for (let i = 0; i < n; i++) names.push(":p" + i);
names.push(":p0");
const pathname = "/" + names.join("/");
const start = Date.now();
let result = "accepted";
try {
  new URLPattern({ pathname });
} catch (error) {
  result = (error as Error).constructor.name + ": " + (error as Error).message;
}
console.log(JSON.stringify({ n, result, ms: Date.now() - start }));
