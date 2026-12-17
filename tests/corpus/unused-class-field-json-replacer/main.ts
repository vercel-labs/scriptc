// A replacer redacts a nested instance's field. Eliding fields no read names
// empties the instance before the replacer sees it, and a redactor that
// rewrites rather than drops would otherwise be bypassed or changed.
class Secret {
  secret = "s3cr3t";
  shown = "ok";
}

class Outer {
  inner = new Secret();
}

console.log(JSON.stringify(new Outer(), (key, value) => (key === "secret" ? "[redacted]" : value)));
