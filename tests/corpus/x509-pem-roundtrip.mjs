// X509Certificate.toString() and toJSON() answer the certificate's PEM
// encoding, so a certificate read from PEM round-trips through the string
// form and through JSON.
import { X509Certificate } from "node:crypto";

const pem = `-----BEGIN CERTIFICATE-----
MIIDdjCCAl6gAwIBAgIUfjcWJwIFYDY3/o738YWiiuV+VBowDQYJKoZIhvcNAQEL
BQAwNzEjMCEGA1UEAwwacGVtLXJvdW5kdHJpcC5leGFtcGxlLnRlc3QxEDAOBgNV
BAoMB0V4YW1wbGUwHhcNMjYxMjAxMDc1MDQzWhcNMzYxMTI4MDc1MDQzWjA3MSMw
IQYDVQQDDBpwZW0tcm91bmR0cmlwLmV4YW1wbGUudGVzdDEQMA4GA1UECgwHRXhh
bXBsZTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAJV45Gozoe8cKPSK
sL+AbQE55ngssD0jW4sjFwmb7Vh87ukDAjdiv9ORU5R5H70suT92yOcwoRQvNS4c
pl/u2WKHszYb9wUqSC6PooSWTKo0w+4Ch/MEnyWeStOA5JZfCxjZ6r/+JrlsKgwd
6oBaJ6Egw/6MkkKTBobtuC/RYbjJ431bPaTJjxrpz4wgsIJ+uoKefPAdg9uQZhwN
F+f0rnZJyK/8GtcBacNV/A0RmWYcQpJYSPoEpgoxRWIXI6BXqCqH2Tepi+g5k8pv
MlSjuyz/9e51fxpiHf25q4IAKYPrl1metyx+NdNHCfXFGhO+jbm4mZe2FuGfOnzW
njajhZcCAwEAAaN6MHgwHQYDVR0OBBYEFInmQycoG0CRgVcPISp2gZGSy8SUMB8G
A1UdIwQYMBaAFInmQycoG0CRgVcPISp2gZGSy8SUMA8GA1UdEwEB/wQFMAMBAf8w
JQYDVR0RBB4wHIIacGVtLXJvdW5kdHJpcC5leGFtcGxlLnRlc3QwDQYJKoZIhvcN
AQELBQADggEBAGIi1wJvGV7fCH2GCclf41mo2SOOlyBDYtVmZYHJU04XOP4iAbaT
ZugTJ+B1BizvyBL7+SvOprLfkMUSf/B3WkGOuYAJoHnXR4dbTb8IWyjP7BBpRiI/
qK9wZb3vC1eYsGmYw60RkjAkBrhz0k+OcvBSw2ftpsjyQ5JlI4t6mST/KAjkBvuL
tiTWchE/gmYjOhpdHzXI77r4iNYLSGrALelg9iDBh5ikXVtS5AqNqToprrx0jBZq
ndGcKxgKeEoQBOk2bu1TTCOZzZaWzPw4Y0gga3+3p2hvXGlslUyvFmXatil69r98
L7SwaoUHh1LPqH8O6gU7Gbs98pd6MhLkH8s=
-----END CERTIFICATE-----`;
const cert = new X509Certificate(pem);
const text = cert.toString();
console.log(`pem ${text.startsWith("-----BEGIN CERTIFICATE-----")} ${text.trimEnd() === pem.trimEnd()}`);
const json = cert.toJSON();
console.log(`json ${typeof json === "string" && json === text}`);
console.log(`subject ${cert.subject.split("\n").sort().join(" ")}`);
console.log(`ca ${cert.ca} san ${String(cert.subjectAltName).includes("pem-roundtrip.example.test")}`);
