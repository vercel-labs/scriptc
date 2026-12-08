// A sparse string array whose separators alone exceed Node's maximum string
// length throws its catchable RangeError. The compiled join must poll the
// pending exception so the catch handler runs, not continue with the empty
// sentinel.
const parts: string[] = []
parts.length = 3000000000
try {
  const joined = parts.join("-")
  console.log("joined", joined.length)
} catch (error) {
  console.log("threw", (error as Error).name, (error as Error).message)
}
