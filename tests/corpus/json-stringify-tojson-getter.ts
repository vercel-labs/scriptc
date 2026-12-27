class Secret {
  value = "hunter2";
  get toJSON() {
    return () => ({ value: "[redacted]" });
  }
  other = 7;
}
const secret: any = new Secret();
console.log(JSON.stringify(secret));
console.log(JSON.stringify({ nested: secret }));
