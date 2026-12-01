// Malformed DER private key material answers OpenSSL's ASN.1 errors with
// Node's code, library, reason and message, and an empty input answers
// "Failed to read private key".
import * as crypto from "node:crypto";

const GOOD = Buffer.from("30820278020100300d06092a864886f70d0101010500048202623082025e02010002818100d07288ecfe3286045d285067522326104724745fd9c615abfa54d812fcbd1a74a6837edc3ae8ceb1da707e261fc98fa8b78569d56f1f7bfd4c8748101bcca17263ff5b58bba15c30aae516b633221b42334420c6fa4001254e7832a85f2234b6227339bbb184217d7f7883c5ac302bd069accbe93d9e5de44cfd23fadbf676ed020301000102818100bddb5473e7a3c5053c84779763ecb7c2a3c9c46579493e7c01ea3d542df75f9d57fcf5134a64b9beaca341831ff8ca6c759b82a5f02cd116091a3ebccd5538c5fd61ea6c93165ac877cd270e505c0cbc5e4c8104e806316c2f8174bca671f2ce11eb56b16f5c7de278352464de640298a833f1a14315a9dbc9888e70dddf3901024100fcc9b193453f7e6f8de084eb5171cd0038003bac89c73e659e40b4ab237d18f9fd9b6d1a174a930a9b1f561876df3c432b1000e89c515be2a1f7715265eafd5d024100d3189a988b7cb8f666e9d8eb15620623316277b3979f677551912d0fb1ea6877cbdf5ca8b67cd095b0a0e656af5e472412f7e070d1a5bec55ac9c266659c36d1024100ae21de121dbc9c430a0fa460596d34133780699af419ed10a10fdfa49840bf68cddb382fa5e5b81eb136c7def85bd4ae4c46ace98f6cb808091c63d2a7e454fd024001b5073b0895bfa12e7fe1a3350f0fe1a4fa98e138eeaf1581cd5cc1edbc698fde7435f99f502f17a6d0064cd92a380510aa3484750d9417607e9535e2c87aa1024100ef2a2c2881e10c7b1be80fe262cc34c8e4a87293e4b12dbb55e964d22af67116b049586606da28c03fa5d7e90d1423adba341903c4ddf843dd80412bfdb15972", "hex");

const show = (label, buf) => {
  try {
    crypto.createPrivateKey({ key: buf, format: "der", type: "pkcs8" });
    console.log(label, "OK");
  } catch (e) {
    console.log(label, "THROW", e.code === undefined ? "<none>" : e.code, JSON.stringify(e.message),
      e.library === undefined ? "<none>" : e.library, e.reason === undefined ? "<none>" : e.reason);
  }
};

const derLen = (n) => n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n])
  : Buffer.from([0x82, (n >> 8) & 0xff, n & 0xff]);
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
const header = GOOD[1] === 0x82 ? 4 : GOOD[1] === 0x81 ? 3 : 2;
const body = GOOD.subarray(header);

show("empty", Buffer.alloc(0));
show("truncated last byte", GOOD.subarray(0, GOOD.length - 1));
show("truncated half", GOOD.subarray(0, GOOD.length >> 1));
show("outer tag changed", Buffer.concat([Buffer.from([0x31]), GOOD.subarray(1)]));
const tagChanged = Buffer.from(GOOD);
tagChanged[4] = 0x04;
show("version tag changed", tagChanged);
show("zero-length version", tlv(0x30, Buffer.concat([Buffer.from([0x02, 0x00]), body.subarray(3)])));
show("two-byte version", tlv(0x30, Buffer.concat([Buffer.from([0x02, 0x02, 0x00, 0x00]), body.subarray(3)])));
show("negative version", tlv(0x30, Buffer.concat([Buffer.from([0x02, 0x01, 0xff]), body.subarray(3)])));
show("empty sequence", Buffer.from([0x30, 0x00]));
show("version only", tlv(0x30, Buffer.from([0x02, 0x01, 0x00])));
const algHeader = body[4] < 0x80 ? 2 : body[4] === 0x81 ? 3 : 4;
const algLen = body[4] < 0x80 ? body[4] : body[4] === 0x81 ? body[5] : ((body[5] << 8) | body[6]);
const octStart = 3 + algHeader + algLen;
show("no octet string", tlv(0x30, body.subarray(0, octStart)));
const over = Buffer.from(body);
over[octStart + 1] = over[octStart + 1] + 1;
show("octet length over", tlv(0x30, over));
const under = Buffer.from(body);
under[octStart + 1] = under[octStart + 1] - 2;
show("octet length under", tlv(0x30, under));
show("alg tag changed", tlv(0x30, Buffer.concat([body.subarray(0, 3), Buffer.from([0x31]), body.subarray(4)])));
show("version tag only", tlv(0x30, Buffer.from([0x02])));
show("version content short", tlv(0x30, Buffer.from([0x02, 0x05, 0x00])));
show("alg tag only", tlv(0x30, Buffer.concat([body.subarray(0, 3), Buffer.from([0x30])])));
show("alg length missing", tlv(0x30, Buffer.concat([body.subarray(0, 3), Buffer.from([0x30, 0x82])])));
show("alg over-claim", tlv(0x30, Buffer.concat([body.subarray(0, 3), Buffer.from([0x30, 0x40, 0x06, 0x09])])));
show("alg content short", tlv(0x30, Buffer.concat([body.subarray(0, 3), body.subarray(3, 3 + algHeader), body.subarray(3 + algHeader, 3 + algHeader + 4)])));
