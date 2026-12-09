console.log("c body");
export var cVar = 5;
export function readC() {
  return cVar;
}
export function forward() {
  return readC();
}
