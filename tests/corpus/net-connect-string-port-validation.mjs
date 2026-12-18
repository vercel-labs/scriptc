// connect's string form: Node's isPipeName reads a string that parses as a
// number as the port on localhost, and a non-numeric string as a Unix socket
// path. The empty and whitespace-only strings and the fractional and
// out-of-range values throw ERR_SOCKET_BAD_PORT synchronously, before a
// socket exists.
import { connect } from "node:net";

for (const [label, spelling] of [
  ["empty", ""],
  ["space", " "],
  ["tab", "\t"],
  ["fraction", "1.5"],
  ["too-big", "99999"],
  ["infinity", "Infinity"],
]) {
  try {
    connect(spelling);
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, error.code, error.message);
  }
}

for (const [label, spelling] of [
  ["missing", "/nonexistent/scriptc-net-connect-string.sock"],
  ["non-numeric", "scriptc-net-connect-string"],
]) {
  const socket = connect(spelling);
  await new Promise((resolve) =>
    socket.on("error", (error) => {
      console.log(label, error.code);
      resolve();
    }),
  );
}
