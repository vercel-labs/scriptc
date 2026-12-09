export var cVar: number | undefined;
export function write() {
  cVar = 42;
  return cVar;
}
console.log("c body", cVar);
