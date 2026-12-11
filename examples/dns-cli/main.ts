// A DNS health-check CLI: resolve a host list, reverse a local address, and
// round-trip the resolver order and server settings. One row per check, so
// output can be compared line by line.
import { ADDRCONFIG, ALL, V4MAPPED, getDefaultResultOrder, getServers, lookup, lookupService, setDefaultResultOrder, setServers } from "node:dns";
import { lookup as lookupAsync } from "node:dns/promises";

type AllRow = { address: string; family: number };

function allRows(host: string, family: number): Promise<string> {
  return new Promise((resolve) => {
    lookup(host, { all: true, family }, (error, addresses) => {
      if (error) {
        resolve(`error ${error.code ?? "unknown"}`);
        return;
      }
      const rows = (addresses as AllRow[]).map((row) => `${row.address}/${row.family}`).sort();
      resolve(`ok ${rows.join(",")}`);
    });
  });
}

function oneRow(host: string, family: number): Promise<string> {
  return new Promise((resolve) => {
    lookup(host, family, (error, address, found) => {
      if (error) {
        resolve(`error ${error.code ?? "unknown"}`);
        return;
      }
      resolve(`ok ${String(address)}/${String(found)}`);
    });
  });
}

function reverse(address: string): Promise<string> {
  return new Promise((resolve) => {
    lookupService(address, 0, (error, hostname) => {
      if (error) {
        resolve(`error ${error.code ?? "unknown"}`);
        return;
      }
      resolve(`ok ${String(hostname)}`);
    });
  });
}

const hosts = ["localhost", "127.0.0.1", "::1", "localhost.invalid"];
console.log(`order default ${getDefaultResultOrder()}`);
for (const host of hosts) {
  console.log(`all ${host} 0 ${await allRows(host, 0)}`);
}
console.log(`all localhost 4 ${await allRows("localhost", 4)}`);
console.log(`all localhost 6 ${await allRows("localhost", 6)}`);
console.log(`one localhost 0 ${await oneRow("localhost", 0)}`);

function hinted(label: string, hints: number): Promise<string> {
  return new Promise((resolve) => {
    lookup("localhost", { all: true, hints }, (error, addresses) => {
      if (error) {
        resolve(`error ${error.code ?? "unknown"}`);
        return;
      }
      const rows = (addresses as AllRow[]).map((row) => `${row.address}/${row.family}`).sort();
      resolve(`${label} ok ${rows.join(",")}`);
    });
  });
}

function ordered(order: "ipv4first" | "ipv6first" | "verbatim"): Promise<string> {
  return new Promise((resolve) => {
    lookup("localhost", { all: true, order }, (error, addresses) => {
      if (error) {
        resolve(`error ${error.code ?? "unknown"}`);
        return;
      }
      resolve(`${order} ${(addresses as AllRow[]).map((row) => `${row.address}/${row.family}`).join(",")}`);
    });
  });
}

console.log(await hinted("hints-addrconfig", ADDRCONFIG));
console.log(await hinted("hints-v4mapped-all", V4MAPPED | ALL));
console.log(await ordered("ipv4first"));
console.log(await ordered("ipv6first"));
console.log(await ordered("verbatim"));
setDefaultResultOrder("ipv4first");
console.log(`order set ${getDefaultResultOrder()}`);
setDefaultResultOrder("verbatim");
console.log(`order restored ${getDefaultResultOrder()}`);
console.log(`one 127.0.0.1 4 ${await oneRow("127.0.0.1", 4)}`);
for (const host of hosts) {
  try {
    const addresses = await lookupAsync(host, { all: true });
    const rows = (addresses as AllRow[]).map((row) => `${row.address}/${row.family}`).sort();
    console.log(`promise ${host} ok ${rows.join(",")}`);
  } catch (error) {
    const code = (error as { code?: string }).code ?? "unknown";
    console.log(`promise ${host} error ${code}`);
  }
}
console.log(`reverse 127.0.0.1 ${await reverse("127.0.0.1")}`);
// A health check also reports what the CLI refuses: a family the API does
// not take, a malformed resolver entry, and an unknown result order.
function rejected(run: () => unknown): string {
  try {
    run();
    return "no-error";
  } catch (error) {
    const typed = error as { code?: string; name?: string; message?: string };
    return `error ${typed.code ?? typed.name ?? "unknown"} ${typed.message ?? ""}`;
  }
}

console.log(`bad-family ${rejected(() => lookup("localhost", { family: 3 }, () => {}))}`);
console.log(`bad-server ${rejected(() => setServers(["not an address"]))}`);
console.log(`bad-order ${rejected(() => setDefaultResultOrder("newest-first" as "verbatim"))}`);
const servers = getServers();
setServers(servers);
console.log(`servers ${servers.length > 0} ${servers.every((server) => server.includes("."))} ${getServers().length === servers.length}`);
