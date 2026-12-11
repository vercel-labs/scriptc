// A failed dgram buffer-size call raises Node's ERR_SOCKET_BUFFER_SIZE
// SystemError; its name is the error's own ("SystemError", not the plain
// Error class's), the message carries libuv's error name and text, and
// the error has Node's SystemError fields: an own `info` record with the
// call's detail, plus own errno and syscall.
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
    // Node's SystemError.name is own, writable and configurable, but not
    // enumerable: Object.keys and JSON.stringify leave it out.
    const descriptor = Object.getOwnPropertyDescriptor(error, "name");
    console.log(
      label,
      "name descriptor",
      descriptor.value,
      descriptor.writable,
      descriptor.enumerable,
      descriptor.configurable,
    );
    console.log(label, "keys", Object.keys(error).join(","));
    // Node's info key insertion order: errno, code, message, syscall.
    console.log(label, "info", JSON.stringify(error.info));
    console.log(label, "json", JSON.stringify(error));
    console.log(label, "errno syscall", error.errno, error.syscall);
    console.log(label, "own", Object.getOwnPropertyNames(error).sort().join(","));
  }
}
socket.close();
