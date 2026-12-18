import { spawnSync } from "node:child_process";
import * as net from "node:net";
import { rmSync } from "node:fs";

const ATTEMPTS = 6;
const socketPath = `${process.env.TMPDIR ?? "/tmp"}/scriptc-listen-backlog-${process.pid}.sock`;

const dialer = `
const net = require("node:net");
const target = process.argv[1];
const attempts = Number(process.argv[2]);
let open = 0;
const done = () => {
  console.log(open);
  process.exit(0);
};
for (let i = 0; i < attempts; i++) {
  const port = Number(target);
  const socket = port > 0 ? net.connect(port, "127.0.0.1") : net.connect(target);
  socket.on("connect", () => {
    if (++open === attempts) done();
  });
  socket.on("error", () => {});
}
setTimeout(done, 200);
`;

type Listen = (server: net.Server, listening: () => void) => void;
type Target = (server: net.Server) => string;

const port = (server: net.Server): string => String((server.address() as net.AddressInfo).port);

const probe = (step: [string, Target, Listen], next: () => void): void => {
  const server = net.createServer(() => {});
  step[2](server, () => {
    const child = spawnSync("node", ["-e", dialer, step[1](server), String(ATTEMPTS)], {
      encoding: "utf8",
    });
    console.log(step[0], child.stdout.trim());
    server.close(() => next());
  });
};

const cases: [string, Target, Listen][] = [
  [
    "1 with an undefined callback",
    port,
    (server, listening) => {
      server.once("listening", listening);
      server.listen(0, "127.0.0.1", 1, undefined);
    },
  ],
  ["4 as the second argument", port, (server, l) => void server.listen(0, 4, l)],
  ["0.5", port, (server, l) => void server.listen(0, "127.0.0.1", 0.5, l)],
  ["Infinity", port, (server, l) => void server.listen(0, "127.0.0.1", Infinity, l)],
  ["4294967297", port, (server, l) => void server.listen(0, "127.0.0.1", 4294967297, l)],
  ["0.5 on a socket path", () => socketPath, (server, l) => void server.listen(socketPath, 0.5, l)],
];

rmSync(socketPath, { force: true });
const run = (index: number): void => {
  const step = cases[index];
  if (step === undefined) {
    rmSync(socketPath, { force: true });
    return;
  }
  probe(step, () => run(index + 1));
};
run(0);
