import { proto, listed } from "./codec.mjs";

const message = proto.Message0.decode(proto.Message0.encode({ id: 42 }));
console.log(message.id, message.kind);
console.log(proto.version);
const second = proto.Message2;
console.log(second.decode(second.encode({ id: 300 })));
console.log(Object.keys(listed).join(","), listed.a.run(), listed.b.run(), listed.c);
