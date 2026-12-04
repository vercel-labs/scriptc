import * as crypto from "node:crypto";

function parseDerInt(buf, p) {
  const tag = buf[p++];
  let len = buf[p++];
  if (tag !== 0x02) throw new Error("not int");
  const body = buf.subarray(p, p + len);
  return { body, next: p + len };
}
function splitSig(sig) {
  const tag = sig[0], lenByte = sig[1];
  let seqLen, hdr = 2;
  if (lenByte & 0x80) { const n = lenByte & 0x7f; seqLen = 0; for (let i=0;i<n;i++) seqLen = (seqLen<<8)|sig[2+i]; hdr = 2+n; }
  else seqLen = lenByte;
  const body = sig.subarray(hdr, hdr + seqLen);
  const r = parseDerInt(body, 0);
  const s = parseDerInt(body, r.next);
  return { r: r.body, s: s.body, trailing: sig.subarray(hdr + seqLen) };
}
function int(tag, body) {
  const len = body.length;
  const hdr = len < 0x80 ? Buffer.from([tag, len]) : Buffer.from([tag, 0x81, len]);
  return Buffer.concat([hdr, body]);
}
function seq(parts, { longForm = false } = {}) {
  const body = Buffer.concat(parts);
  const len = body.length;
  let hdr;
  if (longForm) hdr = Buffer.from([0x30, 0x82, (len >> 8) & 0xff, len & 0xff]);
  else hdr = len < 0x80 ? Buffer.from([0x30, len]) : Buffer.from([0x30, 0x81, len]);
  return Buffer.concat([hdr, body]);
}

function vectors(sig) {
  const { r, s } = splitSig(sig);
  const out = {};
  out.canonical = sig;
  out.trailing = Buffer.concat([sig, Buffer.from([0x00])]);
  out.rLeadingZero = seq([int(0x02, Buffer.concat([Buffer.from([0]), r])), int(0x02, s)]);
  out.rIntLongLen = seq([
    Buffer.concat([Buffer.from([0x02, 0x81, r.length]), r]),
    int(0x02, s),
  ]);
  out.lengthLongForm = seq([int(0x02, r), int(0x02, s)], { longForm: true });
  out.negR = seq([int(0x02, Buffer.concat([Buffer.from([r[0] | 0x80])])), int(0x02, s)]);
  out.extraInt = seq([int(0x02, r), int(0x02, s), int(0x02, Buffer.from([1]))]);
  out.oneInt = seq([int(0x02, r)]);
  out.outerTrailingSeq = Buffer.concat([seq([int(0x02, r), int(0x02, s)]), Buffer.from([0x05, 0x00])]);
  return out;
}

function run(label, keyType) {
  const pair =
    keyType === "dsa"
      ? crypto.generateKeyPairSync("dsa", { modulusLength: 1024, divisorLength: 160 })
      : crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const msg = Buffer.from("canonical-form-probe");
  const sig = crypto.sign("sha256", msg, pair.privateKey);
  const vs = vectors(sig);
  for (const [name, bytes] of Object.entries(vs)) {
    let r;
    try { r = crypto.verify("sha256", msg, pair.publicKey, bytes); } catch (e) { r = "throw " + e.code; }
    let r2;
    try { const v = crypto.createVerify("sha256"); v.update(msg); r2 = v.verify(pair.publicKey, bytes); } catch (e) { r2 = "throw " + e.code; }
    console.log(label, name, "verify=" + r, "createVerify=" + r2);
  }
}
run("dsa", "dsa");
run("ecdsa", "ecdsa");
