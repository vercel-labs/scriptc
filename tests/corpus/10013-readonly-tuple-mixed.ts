// Readonly tuple of mixed literal types: callbacks take the union of the
// tuple's literal element types.
export {}

const items = ["a", 1, true] as const
items.forEach((item) => console.log("forEach", typeof item, String(item)))
console.log("map", items.map((item) => typeof item).join(","))
console.log("filter", items.filter((item) => typeof item !== "boolean").length)
console.log("some", items.some((item) => item === true))
console.log("every", items.every((item) => item !== undefined))
console.log("reduce", items.reduce((count, item) => count + (typeof item === "string" ? 1 : 0), 0))
