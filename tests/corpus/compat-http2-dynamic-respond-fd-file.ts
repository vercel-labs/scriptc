import * as fs from "node:fs";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = fs.mkdtempSync(join(tmpdir(), "h2dyn-"));
const file = join(dir, "body.txt");
fs.writeFileSync(file, "0123456789");

type Handler = (stream: any, lines: string[]) => void;

const describeError = (error: unknown): string => {
  const err = error as { code?: string; message: string };
  const kind = error instanceof TypeError ? "TypeError" : "Error";
  return `throw ${kind} ${err.code} ${JSON.stringify(err.message)}`;
};

const run = async (
  label: string,
  handler: Handler,
  echo = false,
  clientSide?: (client: any, lines: string[]) => void,
): Promise<void> => {
  const lines: string[] = [];
  const server = http2.createServer();
  server.on("stream", (stream: any) => {
    stream.on("error", (error: NodeJS.ErrnoException) => lines.push(`stream error ${error.code}`));
    try {
      handler(stream, lines);
    } catch (error) {
      lines.push(describeError(error));
      if (stream.destroyed) return;
      if (!stream.headersSent) stream.respond({ ":status": 500 });
      stream.end("err");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  await new Promise<void>((resolve) => client.on("connect", () => resolve()));
  const dynClient: any = client;
  if (clientSide) {
    try {
      clientSide(dynClient, lines);
    } catch (error) {
      lines.push(describeError(error));
    }
  }
  const request = client.request({ ":path": "/go", ":method": "GET" });
  let body = "";
  let status = "";
  request.setEncoding("utf8");
  request.on("response", (headers: any) => {
    status = `${headers[":status"]}`;
    if (echo) lines.push(`resp ${headers["x-a"] ?? "-"} ${headers["x-proxy"] ?? "-"}`);
  });
  request.on("data", (chunk: string) => (body += chunk));
  request.on("trailers", (trailers: any) => lines.push(`trailers ${trailers["x-t"] ?? "-"}`));
  request.on("error", (error: NodeJS.ErrnoException) => lines.push(`client error ${error.code}`));
  await new Promise<void>((resolve) => {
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
  await new Promise<void>((resolve) => client.close(resolve));
  await new Promise<void>((resolve) => server.close(resolve));
  console.log(label, status, JSON.stringify(body), lines.join(" | "));
};

await run(
  "proxy headers",
  (stream) => {
    const fd = fs.openSync(file, "r");
    const target: any = { ":status": 200, "x-a": "1" };
    const proxy: any = new Proxy(target, {});
    stream.respondWithFD(fd, proxy);
    stream.on("close", () => fs.closeSync(fd));
  },
  true,
);

await run(
  "proxy with traps",
  (stream) => {
    const fd = fs.openSync(file, "r");
    const target: any = { ":status": 200 };
    const proxy: any = new Proxy(target, {
      get(object: any, key: any, receiver: any): any {
        if (key === "x-proxy") return "p";
        return Reflect.get(object, key, receiver);
      },
      ownKeys(object: any): any {
        return [...Reflect.ownKeys(object), "x-proxy"];
      },
      getOwnPropertyDescriptor(object: any, key: any): any {
        if (key === "x-proxy") return { configurable: true, enumerable: true, value: "p" };
        return Reflect.getOwnPropertyDescriptor(object, key);
      },
    });
    stream.respondWithFD(fd, proxy);
    stream.on("close", () => fs.closeSync(fd));
  },
  true,
);

await run("proxy getter throws", (stream) => {
  const fd = fs.openSync(file, "r");
  const target: any = { ":status": 200 };
  const proxy: any = new Proxy(target, {
    get(object: any, key: any, receiver: any): any {
      if (key === "x-a") throw new Error("proxy boom");
      return Reflect.get(object, key, receiver);
    },
    ownKeys(object: any): any {
      return [...Reflect.ownKeys(object), "x-a"];
    },
    getOwnPropertyDescriptor(object: any, key: any): any {
      if (key === "x-a") return { configurable: true, enumerable: true, value: "1" };
      return Reflect.getOwnPropertyDescriptor(object, key);
    },
  });
  stream.respondWithFD(fd, proxy);
  stream.on("close", () => fs.closeSync(fd));
});

await run("proxy respond getter throws", (stream) => {
  const target: any = { ":status": 200 };
  const proxy: any = new Proxy(target, {
    get(object: any, key: any, receiver: any): any {
      if (key === "x-a") throw new Error("respond boom");
      return Reflect.get(object, key, receiver);
    },
    ownKeys(object: any): any {
      return [...Reflect.ownKeys(object), "x-a"];
    },
    getOwnPropertyDescriptor(object: any, key: any): any {
      if (key === "x-a") return { configurable: true, enumerable: true, value: "1" };
      return Reflect.getOwnPropertyDescriptor(object, key);
    },
  });
  stream.respond(proxy);
});

await run(
  "url path",
  (stream) => {
    stream.respondWithFile(new URL(`file://${file}`), { ":status": 200 });
  },
  true,
);

await run(
  "url path options",
  (stream) => {
    stream.respondWithFile(new URL(`file://${file}`), { ":status": 200 }, { offset: 2, length: 3 });
  },
  true,
);

await run("url scheme", (stream) => {
  stream.respondWithFile(new URL("http://example.com/x"), { ":status": 200 });
});

await run("fd out of range", (stream) => {
  stream.respondWithFD(-1, { ":status": 200 }, { statCheck: () => true });
});

await run("fd not an integer", (stream) => {
  stream.respondWithFD(Number.NaN, { ":status": 200 }, { statCheck: () => true });
});

await run("fd infinite", (stream) => {
  stream.respondWithFD(Number.POSITIVE_INFINITY, { ":status": 200 }, { statCheck: () => true });
});

await run("fd fractional", (stream) => {
  stream.respondWithFD(1.5, { ":status": 200 }, { statCheck: () => true });
});

await run("fd closed", (stream) => {
  const fd = fs.openSync(file, "r");
  fs.closeSync(fd);
  stream.respondWithFD(fd, { ":status": 200 }, { statCheck: () => true });
});

const typedHeaders = { ":status": 200, "x-a": "typed" };

await run(
  "typed headers file",
  (stream) => {
    stream.respondWithFile(new URL(`file://${file}`), typedHeaders);
  },
  true,
);

const badHeaders = {
  ":status": 200,
  get "x-bad"(): string {
    throw new Error("getter");
  },
};

await run("record getter respond", (stream) => {
  stream.respond(badHeaders);
});

await run("record getter fd", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, badHeaders);
  stream.on("close", () => fs.closeSync(fd));
});

await run("record getter file", (stream) => {
  stream.respondWithFile(new URL(`file://${file}`), badHeaders);
});

await run(
  "record getter trailers",
  (stream, lines) => {
    stream.respond({ ":status": 200 }, { waitForTrailers: true });
    stream.on("wantTrailers", () => {
      try {
        stream.sendTrailers(badHeaders);
      } catch (error) {
        lines.push(`trailer throw ${(error as Error).message}`);
      }
    });
    stream.end("t");
  },
  true,
);

await run(
  "record getter request",
  (stream) => {
    stream.respond({ ":status": 200 });
    stream.end("t");
  },
  true,
  (client) => {
    client.request(badHeaders);
  },
);

const typedOptions = { waitForTrailers: true };

const sendTrailers = (stream: any, value: string): void => {
  stream.on("wantTrailers", () => {
    stream.sendTrailers({ "x-t": value });
  });
};

await run("typed trailers file", (stream) => {
  stream.respondWithFile(new URL(`file://${file}`), { ":status": 200 }, typedOptions);
  sendTrailers(stream, "1");
});

await run("typed trailers fd", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, { ":status": 200 }, typedOptions);
  sendTrailers(stream, "2");
  stream.on("close", () => fs.closeSync(fd));
});

const getterOptions = {
  get waitForTrailers(): boolean {
    return true;
  },
};

await run("getter trailers file", (stream) => {
  stream.respondWithFile(new URL(`file://${file}`), { ":status": 200 }, getterOptions);
  sendTrailers(stream, "3");
});

await run("getter trailers fd", (stream) => {
  const fd = fs.openSync(file, "r");
  stream.respondWithFD(fd, { ":status": 200 }, getterOptions);
  sendTrailers(stream, "4");
  stream.on("close", () => fs.closeSync(fd));
});

await run("proxy trailers file", (stream) => {
  const options: any = new Proxy({ waitForTrailers: true }, {});
  stream.respondWithFile(new URL(`file://${file}`), { ":status": 200 }, options);
  sendTrailers(stream, "5");
});

await run(
  "request get stream",
  (stream, lines) => {
    stream.on("data", (chunk: any) => lines.push(`peer ${JSON.stringify(String(chunk))}`));
    stream.respond({ ":status": 200 });
    stream.end("ok");
  },
  false,
  (client) => {
    const request = client.request({ ":path": "/body", ":method": "GET" }, { endStream: false });
    request.on("error", () => {});
    request.resume();
    request.end("payload");
  },
);
