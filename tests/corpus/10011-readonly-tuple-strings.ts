// Readonly tuple of string literals: every callback method takes the tuple's
// literal element type, not a narrowed or undefined arm.
export {}

const items = ["a", "bb"] as const
items.forEach((item) => console.log("forEach", item))
console.log("map", items.map((item) => item.toUpperCase()).join(","))
console.log("filter", items.filter((item) => item.length > 1).join(","))
console.log("some", items.some((item) => item === "bb"))
console.log("every", items.every((item) => item.length > 0))
console.log("reduce", items.reduce((total, item) => total + item.length, 0))
