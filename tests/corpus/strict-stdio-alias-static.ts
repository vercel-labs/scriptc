// The static tier of the process stream surface: aliases of process.stdin
// and process.stdout keep the descriptor scalar, so terminal geometry, the
// read side (pause/resume/isPaused/read/readableLength/setEncoding), raw
// mode on a non-TTY, and string and byte writes compile without a dynamic
// operation. The harness pipes stdio, so terminal-only members are absent
// in both Node and scriptc.
const out = process.stdout
const input = process.stdin

console.log("geometry", out.columns === undefined, out.rows === undefined, !!input.isTTY, input.fd)
console.log("flags", input.isRaw === undefined, input.readableLength, input.isPaused())
out.write("string write\n")
out.write(Buffer.from("byte write\n"))
try {
  input.setRawMode(false)
  console.log("raw mode", "accepted")
} catch (error) {
  console.log("raw mode", (error as Error).message)
}

input.setEncoding("utf8")
input.on("data", (chunk: string) => console.log("data", typeof chunk, JSON.stringify(chunk)))
input.on("end", () => {
  console.log("end", input.isPaused(), input.read() === null, input.readableLength)
})
input.pause()
console.log("paused", input.isPaused())
input.resume()
