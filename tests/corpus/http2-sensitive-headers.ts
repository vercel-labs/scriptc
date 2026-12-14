import * as http2 from "node:http2";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const sensitive = http2.sensitiveHeaders;
lines.push(
  `symbol ${typeof sensitive} ${String(sensitive)} keyFor=${String(Symbol.keyFor(sensitive))}`,
);

/** How many fields of a complete HPACK block use the never-indexed form
 * (§6.2.3): strings are skipped by their length prefix, so the scan reads
 * both this encoder's plain strings and Node's Huffman ones. */
function neverIndexedFields(block: Buffer): number {
  let at = 0;
  const int = (prefix: number): number => {
    const max = (1 << prefix) - 1;
    let value = block[at]! & max;
    at++;
    if (value < max) return value;
    let shift = 0;
    for (;;) {
      const next = block[at]!;
      at++;
      value += (next & 0x7f) << shift;
      shift += 7;
      if ((next & 0x80) === 0) return value;
    }
  };
  const str = (): void => {
    const len = int(7);
    at += len;
  };
  let never = 0;
  while (at < block.length) {
    const first = block[at]!;
    if ((first & 0x80) !== 0) {
      int(7);
      continue;
    }
    if ((first & 0xe0) === 0x20) {
      int(5);
      continue;
    }
    const neverIndexed = (first & 0xf0) === 0x10;
    const nameIndex = int((first & 0xc0) === 0x40 ? 6 : 4);
    if (nameIndex === 0) str();
    str();
    if (neverIndexed) never++;
  }
  return never;
}

/** The payload of the first HEADERS frame in `all` from byte `from`, or
 * null: the client's stream starts with the 24-byte preface. */
function firstHeadersBlock(all: Buffer, from = 0): Buffer | null {
  let at = from;
  while (all.length - at >= 9) {
    const length = (all[at]! << 16) | (all[at + 1]! << 8) | all[at + 2]!;
    if (all.length - at < 9 + length) return null;
    if (all[at + 3] === 1) return all.slice(at + 9, at + 9 + length);
    at += 9 + length;
  }
  return null;
}

const block = Buffer.from([0x82, 0x86, 0x84, 0x41, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74]);
const frame = (type: number, flags: number, streamId: number, payload: Buffer): Buffer => {
  const head = Buffer.alloc(9);
  head[0] = payload.length >> 16;
  head[1] = (payload.length >> 8) & 0xff;
  head[2] = payload.length & 0xff;
  head[3] = type;
  head[4] = flags;
  head.writeUInt32BE(streamId, 5);
  return Buffer.concat([head, payload]);
};

/** The response block `answer(stream)` sends, as a plain peer sees it: the
 * never-indexed field count and the sent-header readback. The respond call
 * stays inside the callback so its headers object is the literal the
 * lowering serves. */
function respondBlock(answer: (stream: http2.ServerHttp2Stream) => void): Promise<number> {
  return new Promise((resolve) => {
    const server = http2.createServer();
    server.on("stream", (stream) => {
      answer(stream);
      const names = stream.sentHeaders[sensitive] as string[] | undefined;
      lines.push(
        `sent ${JSON.stringify(names)} keys=${Object.keys(stream.sentHeaders).sort().join(",")}`,
      );
      stream.end("ok");
    });
    server.listen(0, "127.0.0.1", () => {
      const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
      let all = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        all = Buffer.concat([all, chunk]);
      });
      socket.on("error", () => {});
      socket.write(Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));
      socket.write(frame(4, 0, 0, Buffer.alloc(0)));
      setTimeout(() => {
        socket.write(frame(4, 1, 0, Buffer.alloc(0)));
        socket.write(frame(1, 0x5, 1, block));
        setTimeout(() => {
          const found = firstHeadersBlock(all);
          socket.destroy();
          server.close(() => resolve(found === null ? -1 : neverIndexedFields(found)));
        }, 200);
      }, 100);
    });
  });
}

const explicit = await respondBlock((stream) => {
  stream.respond({
    ":status": 200,
    "cookie": "donotindex",
    "not-sensitive": "foo",
    "sensitive": "bar",
    "authorization": "Bearer token",
    [sensitive]: ["Sensitive", "Authorization"],
  }, { endStream: false });
});
lines.push(`explicit never=${explicit}`);

const order: string[] = [];
const sensitiveList = () => {
  order.push("sensitive");
  return ["x-token"];
};
const headerValue = () => {
  order.push("value");
  return "t";
};
const ordered = await respondBlock((stream) => {
  stream.respond(
    { ":status": 200, [sensitive]: sensitiveList(), "x-token": headerValue() },
    { endStream: false },
  );
});
lines.push(`order=${order.join(",")} never=${ordered}`);

const dupOrder: string[] = [];
const dupNames = () => {
  dupOrder.push("list");
  return ["x-token"];
};
const dupField = () => {
  dupOrder.push("field");
  return "t";
};
const dup = await respondBlock((stream) => {
  stream.respond(
    {
      ":status": 200,
      [sensitive]: dupNames(),
      "x-token": dupField(),
      [sensitive]: ["x-name"],
    },
    { endStream: false },
  );
});
lines.push(`duplicate order=${dupOrder.join(",")} never=${dup}`);

const automatic = await respondBlock((stream) => {
  stream.respond({ ":status": 200, "cookie": "short" }, { endStream: false });
});
lines.push(`automatic never=${automatic}`);

const mixedCase = await respondBlock((stream) => {
  stream.respond(
    {
      ":status": 200,
      "Cookie": "short",
      "Authorization": "Bearer token",
      "Sensitive-Header": "value",
      [sensitive]: ["SENSITIVE-header"],
    },
    { endStream: false },
  );
});
lines.push(`mixed case never=${mixedCase}`);

const longCookie = await respondBlock((stream) => {
  stream.respond({ ":status": 200, "cookie": "x".repeat(40) }, { endStream: false });
});
lines.push(`long cookie never=${longCookie}`);

const none = await respondBlock((stream) => {
  stream.respond({ ":status": 200, "x-plain": "value" }, { endStream: false });
});
lines.push(`plain never=${none}`);

const listedEmpty = await respondBlock((stream) => {
  stream.respond({ ":status": 200, "x-plain": "value", [sensitive]: [] }, { endStream: false });
});
lines.push(`empty list never=${listedEmpty}`);

/** The request block `ask(client)` sends, as a raw peer sees it. */
function requestBlock(
  ask: (client: http2.ClientHttp2Session) => http2.ClientHttp2Stream,
): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let all = Buffer.alloc(0);
      socket.on("error", () => {});
      socket.on("data", (chunk: Buffer) => {
        all = Buffer.concat([all, chunk]);
        const found = all.length >= 24 ? firstHeadersBlock(all, 24) : null;
        if (found === null) return;
        const never = neverIndexedFields(found);
        socket.destroy();
        server.close(() => resolve(never));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      client.on("error", () => {});
      const request = ask(client);
      const sent = request.sentHeaders[sensitive] as string[] | undefined;
      lines.push(`request sent ${JSON.stringify(sent)}`);
      request.on("error", () => {});
      request.on("close", () => client.close());
      setTimeout(() => {
        client.destroy();
        if (!server.listening) return;
        server.close(() => resolve(-1));
      }, 400);
    });
  });
}

const requestNever = await requestBlock((client) =>
  client.request({
    ":path": "/",
    "cookie": "a=b",
    "authorization": "Bearer secret",
    "x-token": "t",
    [sensitive]: ["X-Token"],
  }),
);
lines.push(`request never=${requestNever}`);

const mixedRequest = await requestBlock((client) =>
  client.request({
    ":path": "/",
    "Cookie": "a=b",
    "Authorization": "Bearer secret",
    "X-Token": "t",
    [sensitive]: ["x-token"],
  }),
);
lines.push(`mixed request never=${mixedRequest}`);

for (const line of lines) console.log(line);
