// A typed native-slot reader (the shape of redaction code) sees an untyped
// helper's data descriptor: the define must write the native field.
class Secret {
  password = "hunter2";
}
function redact(o: any): void {
  Object.defineProperty(o, "password", { value: "redacted" });
}
function read(secret: Secret): string {
  return secret.password;
}
const secret = new Secret();
redact(secret);
console.log(read(secret), secret.password, JSON.stringify(secret), Object.keys(secret).join(","));
export {};
