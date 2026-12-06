// Readonly tuple of readonly tuples: callbacks see each nested tuple and
// join it to a string before reading a length.
export {}

const items = [["a"], ["b", "c"]] as const
items.forEach((row) => console.log("forEach", row.join("-")))
console.log("map", items.map((row) => row.join("-")).join(","))
console.log("filter", items.filter((row) => row.join("").length > 1).length)
console.log("some", items.some((row) => row.join("") === "bc"))
console.log("every", items.every((row) => row.join("").length > 0))
console.log("reduce", items.reduce((total, row) => total + row.join("").length, 0))
