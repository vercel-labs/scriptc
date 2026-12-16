process.stdin.setRawMode("io")
process.stdout.write("io-done\n")
setTimeout(() => {
  process.stdin.setRawMode(false)
}, 300)
