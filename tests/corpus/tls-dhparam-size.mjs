import fs from "node:fs";
import tls from "node:tls";

const WEAK = `-----BEGIN DH PARAMETERS-----
MEkCQQDDLWeOil/GyNOAWSXg7OCMdDhcOOnmyei6Uf13b/H75OrhoWVv6DrmBS1O
pz4R3gMmqQxWfd+V5AGnLxIG6VPPAgECAgF9
-----END DH PARAMETERS-----
`;
const SHORT = `-----BEGIN DH PARAMETERS-----
MIGLAoGBALsjKuxUDtuakTKpZMxmHHa9EpQ4SZSZbfhjoeGcLoYRcH26YZJGnyHB
TkxtvEzy8tJy70xvpx3lMww3+VDTtC79nBmhepO9M+aLOE+xDdYcQOJFLHWzBBy7
ZYyycLL4ymRVXbuiAVgwaSJ9wOBsREYQSwmAoDmxbxeF+QX0s94PAgECAgIArw==
-----END DH PARAMETERS-----
`;
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");

function show(label, build) {
  try {
    build();
    console.log(label, "built");
  } catch (e) {
    console.log(label, e.name, e.code, e.message);
  }
}

const weakBytes = Buffer.from(WEAK);
const shared = new Uint8Array(new SharedArrayBuffer(weakBytes.length));
shared.set(weakBytes);
const weak = { dhparam: WEAK };
const weakBuffer = { dhparam: weakBytes };
const weakShared = { dhparam: shared };
const short = { dhparam: SHORT };
const number = { dhparam: 7 };
const serverWeak = { cert, key, dhparam: WEAK };
const serverShort = { cert, key, dhparam: SHORT };
const serverAlpn = { cert, key, ALPNCallback() {}, ALPNProtocols: ["h2"], dhparam: 7 };

show("context 512", () => {
  tls.createSecureContext(weak);
});
show("context 512 buffer", () => {
  tls.createSecureContext(weakBuffer);
});
show("context 512 shared", () => {
  tls.createSecureContext(weakShared);
});
show("context 1024", () => {
  tls.createSecureContext(short);
});
show("context number", () => {
  tls.createSecureContext(number);
});
show("server 512", () => {
  tls.createServer(serverWeak, () => {});
});
show("server 1024", () => {
  tls.createServer(serverShort, () => {});
});
show("server alpn clash", () => {
  tls.createServer(serverAlpn, () => {});
});
