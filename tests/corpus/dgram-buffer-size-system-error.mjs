// A failed dgram buffer-size call raises Node's ERR_SOCKET_BUFFER_SIZE
// SystemError; its name is the error's own ("SystemError", not the plain
// Error class's), and the message carries libuv's error name and text.
import dgram from "node:dgram";

const socket = dgram.createSocket("udp4");
for (const [label, call] of [
  ["recv", () => socket.setRecvBufferSize(1 << 20)],
  ["send", () => socket.setSendBufferSize(1 << 20)],
]) {
  try {
    call();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
}
socket.close();
