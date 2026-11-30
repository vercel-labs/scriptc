// structuredClone of a wide shallow tree: every element is a distinct
// value, so the alias table holds one entry per element and the clone must
// stay linear. Node answers the same document.
const wide: any = [];
for (let i = 0; i < 50000; i++) wide.push([i]);
const copy: any = structuredClone(wide);
console.log("wide", copy.length, JSON.stringify(copy).length);
const objects: any = [];
for (let i = 0; i < 50000; i++) objects.push({ i });
const objectsCopy: any = structuredClone(objects);
console.log("objects", objectsCopy.length, JSON.stringify(objectsCopy).length);
console.log("distinct", copy !== wide, objectsCopy !== objects);
