// @normalize-pid
import http2 from "node:http2";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "h2src-"));
const file = path.join(dir, "body.txt");
fs.writeFileSync(file, "0123456789");

const run = async (label, handler, options = {}) => {
  const lines = [];
  const server = http2.createServer();
  server.on("stream", (stream, headers) => {
    stream.on("error", (error) => lines.push(`stream error ${error.code}`));
    if (headers[":path"] !== "/go") return;
    try {
      handler(stream, lines);
    } catch (error) {
      lines.push(`throw ${error.constructor.name} ${error.code} ${JSON.stringify(error.message)}`);
      if (stream.destroyed) return;
      if (!stream.headersSent) stream.respond({ ":status": 500 });
      stream.end("err");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = http2.connect(`http://127.0.0.1:${server.address().port}`);
  await new Promise((resolve) => client.on("connect", resolve));
  const method = options.method === "HEAD" ? "HEAD" : "GET";
  const request = client.request({ ":path": "/go", ":method": method });
  let body = "";
  let status = "";
  request.setEncoding("utf8");
  request.on("response", (headers) => {
    status = `${headers[":status"]}`;
    if (options.echoHeaders)
      lines.push(
        `resp ${headers["x-a"] ?? "-"} ${headers["x-hidden"] ?? "-"} ${headers["x-getter"] ?? "-"}`,
      );
  });
  request.on("data", (chunk) => (body += chunk));
  request.on("error", (error) => lines.push(`client error ${error.code}`));
  await new Promise((resolve) => {
    const guard = setTimeout(() => {
      lines.push("client timeout");
      request.destroy();
      resolve();
    }, 4000);
    const done = () => {
      clearTimeout(guard);
      resolve();
    };
    request.on("end", done);
    request.on("close", done);
    request.end();
  });
  await new Promise((resolve) => client.close(resolve));
  await new Promise((resolve) => server.close(resolve));
  console.log(label, status, JSON.stringify(body), lines.join(" | "));
};

await run("fd", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, { ":status": 200, "x-a": "1" });
  stream.on("close", () => fs.closeSync(fd));
});

await run("fd offset", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, { ":status": 200 }, { offset: 3, length: 4 });
  stream.on("close", () => fs.closeSync(fd));
});

await run("fd length past end", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, { ":status": 200 }, { offset: 1, length: 100 });
  stream.on("close", () => fs.closeSync(fd));
});

await run("file", (stream, lines) => {
  stream.respondWithFile(file, { ":status": 200, "x-m": "file" }, { offset: 6, length: 4 });
  stream.on("trailers", () => lines.push("trailers"));
});

await run("buffer path", (stream) => {
  stream.respondWithFile(Buffer.from(file), { ":status": 200 });
});

await run("statCheck edits", (stream) => {
  stream.respondWithFile(file, { ":status": 200 }, {
    statCheck: (stat, headers) => {
      headers["content-type"] = "text/plain";
      return stat.size > 0;
    },
  });
});

await run("statCheck cancels", (stream, lines) => {
  stream.respondWithFile(file, { ":status": 200 }, {
    statCheck: () => {
      lines.push("statCheck false");
      setTimeout(() => {
        stream.respond({ ":status": 418 });
        stream.end("cancelled");
      }, 0);
      return false;
    },
  });
});

await run("missing with onError", (stream, lines) => {
  stream.respondWithFile(path.join(dir, "absent.txt"), { ":status": 200 }, {
    onError: (error) => {
      lines.push(`onError ${error.code}`);
      stream.respond({ ":status": 404 });
      stream.end("missing");
    },
  });
});

await run("fd unreadable", (stream) => {
  stream.respondWithFD(9999, { ":status": 200 }, { statCheck: () => true });
});

await run("payload forbidden", (stream) => {
  stream.respondWithFD(fs.openSync(file, "r"), { ":status": 204 });
});

await run(
  "head request",
  (stream, lines) => {
    try {
      stream.respondWithFile(file, { ":status": 200 });
    } catch (error) {
      lines.push(`throw ${error.constructor.name} ${error.code} ${JSON.stringify(error.message)}`);
    }
    stream.respond({ ":status": 200 });
    stream.end();
  },
  { method: "HEAD" },
);

await run("headers sent", (stream) => {
  stream.respond({ ":status": 200 });
  stream.respondWithFile(file, { ":status": 200 });
});

await run("destroyed", (stream) => {
  stream.destroy();
  stream.respondWithFD(1, { ":status": 200 });
});

await run("bad fd", (stream) => {
  stream.respondWithFD("3", { ":status": 200 });
});

await run("bad path", (stream) => {
  stream.respondWithFile(5, { ":status": 200 });
});

await run("bad offset", (stream) => {
  stream.respondWithFile(file, { ":status": 200 }, { offset: "1" });
});

await run("bad length", (stream) => {
  stream.respondWithFD(fs.openSync(file, "r"), { ":status": 200 }, { length: "4" });
});

await run("bad statCheck", (stream) => {
  stream.respondWithFile(file, { ":status": 200 }, { statCheck: 5 });
});

await run("bad options", (stream) => {
  stream.respondWithFile(file, { ":status": 200 }, 5);
});

await run("bad headers", (stream) => {
  stream.respondWithFile(file, 5);
});

await run("waitForTrailers", (stream, lines) => {
  stream.respondWithFile(file, { ":status": 200 }, { waitForTrailers: true });
  stream.on("wantTrailers", () => {
    lines.push("wantTrailers");
    stream.sendTrailers({ "x-t": "1" });
  });
});

await run("no headers", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd);
  stream.on("close", () => fs.closeSync(fd));
});

await run("undefined headers", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, undefined, { offset: 2, length: 3 });
  stream.on("close", () => fs.closeSync(fd));
});

await run("file undefined headers", (stream) => {
  stream.respondWithFile(file, undefined, { offset: 4, length: 2 });
});

await run("null headers", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, null, { offset: 2, length: 3 });
  stream.on("close", () => fs.closeSync(fd));
});

await run("hidden and accessor headers", (stream, lines) => {
  const headers = { ":status": 200, "x-a": "1" };
  Object.defineProperty(headers, "x-hidden", { value: "2", enumerable: false });
  Object.defineProperty(headers, "x-getter", {
    enumerable: true,
    get() {
      lines.push("header getter");
      return "3";
    },
  });
  stream.respondWithFile(file, headers);
}, { echoHeaders: true });

await run("priority", (stream) => {
  stream.priority({ weight: 2 });
  stream.respond({ ":status": 200 });
  stream.end("p");
});
await run("throwing header getter", (stream, lines) => {
  const fd = fs.openSync(file, "r");
  const headers = {
    ":status": 200,
    get "x-a"() {
      lines.push("header getter");
      throw new Error("header boom");
    },
  };
  stream.respondWithFD(fd, headers);
  stream.on("close", () => fs.closeSync(fd));
}, { echoHeaders: true });

await run("throwing respond getter", (stream) => {
  const headers = {
    ":status": 200,
    get "x-a"() {
      throw new Error("respond boom");
    },
  };
  stream.respond(headers);
});

await run("throwing trailer getter", (stream, lines) => {
  stream.respond({ ":status": 200 }, { waitForTrailers: true });
  stream.on("wantTrailers", () => {
    const trailers = {
      get "x-a"() {
        throw new Error("trailer boom");
      },
    };
    try {
      stream.sendTrailers(trailers);
    } catch (error) {
      lines.push(`trailer throw ${error.message}`);
      stream.sendTrailers({ "x-ok": "1" });
    }
  });
  stream.end("body");
}, { echoHeaders: true });
