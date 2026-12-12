// 'io' is libuv's cfmakeraw, which also makes a read wait for one byte: the
// terminal reports VMIN 1 and VTIME 0 while the mode holds, where this PTY
// started with the harness's 7 and 9. The mode is held long enough for the
// harness to read the terminal back.
process.stdin.setRawMode("io")
process.stdout.write("io-done\n")
setTimeout(() => {
  process.stdin.setRawMode(false)
}, 300)
