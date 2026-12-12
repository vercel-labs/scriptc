// A binding reassigned from a copying method of its own array must not make
// the element-fact scan recurse forever. The copy keeps the array's facts,
// and the program compiles and runs as Node does.
export {}

let parts = ["alpha", "beta"]
parts = parts.slice()
parts.forEach((part) => console.log(part))
parts = parts.concat(parts)
console.log(parts.join(","))
