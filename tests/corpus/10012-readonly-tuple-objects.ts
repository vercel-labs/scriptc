// Readonly tuple of object literals: the callback sees each element's own
// record type.
export {}

const items = [{ name: "a", size: 1 }, { name: "b", size: 2 }] as const
items.forEach((item) => console.log("forEach", item.name, item.size))
console.log("map", items.map((item) => `${item.name}${item.size}`).join(","))
console.log("filter", items.filter((item) => item.size > 1).map((item) => item.name).join(","))
console.log("some", items.some((item) => item.name === "b"))
console.log("every", items.every((item) => item.size > 0))
console.log("reduce", items.reduce((total, item) => total + item.size, 0))
