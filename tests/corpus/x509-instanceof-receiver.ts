// The X509Certificate instanceof fast path still evaluates the right
// operand: producing the crypto namespace (a call, a getter, a dynamic
// import) runs after the left value and before the test answers, and an
// exception it throws propagates, as Node evaluates both operands in source
// order.
import * as crypto from "node:crypto";

const PEM = `-----BEGIN CERTIFICATE-----
MIIDqjCCApKgAwIBAgICCwswDQYJKoZIhvcNAQELBQAwPjELMAkGA1UEBhMCVVMx
FDASBgNVBAoMC0V4YW1wbGUgT3JnMRkwFwYDVQQDDBBFeGFtcGxlIFJTQSBSb290
MCAXDTI2MTAyMjA5NDY0MVoYDzIxMjYwOTI4MDk0NjQxWjBfMQswCQYDVQQGEwJV
UzEUMBIGA1UECgwLRXhhbXBsZSBPcmcxGDAWBgNVBAMMD3d3dy5leGFtcGxlLmNv
bTEgMB4GCSqGSIb3DQEJARYRYWRtaW5AZXhhbXBsZS5jb20wWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAARidSirNIIrw+YHeS112z3N+1n0+uA9HjzkQ5u3QfZsRGCe
ivCEMQSs5+cUE/nv5WWda2kQWavxPGluHFtYmS10o4IBWDCCAVQwCQYDVR0TBAIw
ADALBgNVHQ8EBAMCBaAwHQYDVR0lBBYwFAYIKwYBBQUHAwEGCCsGAQUFBwMCMHsG
A1UdEQR0MHKCDSouZXhhbXBsZS5jb22CC2V4YW1wbGUuY29tghV4bi0tYmNoZXIt
a3ZhLmV4YW1wbGWBD29wc0BleGFtcGxlLmNvbYcECgAAAYcQIAENuAAAAAAAAAAA
AAAAAYYUaHR0cHM6Ly9leGFtcGxlLmNvbS8wXgYIKwYBBQUHAQEEUjBQMCQGCCsG
AQUFBzABhhhodHRwOi8vb2NzcC5leGFtcGxlLmNvbS8wKAYIKwYBBQUHMAKGHGh0
dHA6Ly9jYS5leGFtcGxlLmNvbS9jYS5jcnQwHQYDVR0OBBYEFHyUnRTDwZxUPVwZ
RKmse3fjoeMMMB8GA1UdIwQYMBaAFAgaWVveRbA7VKqcHzjMqBPzi1/LMA0GCSqG
SIb3DQEBCwUAA4IBAQAfMTcpidoH47PXOQVxRttfrG7K9BcntyXP4+5hUAoSfMr6
Rxy7X/9ba7R0yCGlNsUCusObaBpbdvwX8v9TiTYKVL+C9rEVGrTHnh6kbgZaaCQc
L3oWbfRrYnEBYuSlFuadjVvX42aqzHV28E4ITgywCxwubu2hAbacbcUHpnRSqLDq
lV+VZSQA/6cPNct7PR6AkJU80D+5wVOk7RVi4rsfbw1wFDeksCHu+0EThs9zjzL+
S7HTCjB6AOHpbu1Sx+0d5YEKSE7EPF+dSFATNbhjTHzYQySnHK+Lm8nON8wmY1rC
7opOhvUlid1jA1d2BKO2ZxlxLir4pyIehTC1ddG2
-----END CERTIFICATE-----
`;

const cert = new crypto.X509Certificate(PEM);
const held: unknown = cert;
const lookup = new Map<string, crypto.X509Certificate>([["leaf", cert]]);
const found: crypto.X509Certificate | undefined = lookup.get("leaf");

let calls = 0;
function namespaceOf(): typeof crypto {
  calls += 1;
  return crypto;
}

// A dynamically typed value answers from its handle's tag.
console.log("dynamic", held instanceof namespaceOf().X509Certificate, calls);
// A statically typed certificate is one.
console.log("record", cert instanceof namespaceOf().X509Certificate, calls);
// A union holding a certificate reads the arm it carries.
console.log("union", found instanceof namespaceOf().X509Certificate, calls);

// A getter that produces the namespace runs too.
const holder = {
  get ns(): typeof crypto {
    calls += 1;
    return crypto;
  },
};
console.log("getter", held instanceof holder.ns.X509Certificate, calls);

// An exception from the receiver propagates before the test answers.
function failingNamespace(): typeof crypto {
  throw new Error("namespace unavailable");
}
try {
  held instanceof failingNamespace().X509Certificate;
  console.log("throw", "no exception");
} catch (error) {
  console.log("throw", (error as Error).message);
}

// Both operands evaluate left to right.
function left(): unknown {
  console.log("left");
  return cert;
}
function right(): typeof crypto {
  console.log("right");
  return crypto;
}
console.log("order", left() instanceof right().X509Certificate);
