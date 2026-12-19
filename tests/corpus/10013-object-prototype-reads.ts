// Reads that reach Object.prototype itself answer its modeled members and
// undefined for everything else, rather than fencing: the prototype is
// sealed against mutation, so its table never gains a property the walk
// could miss. The defensive feature-detection shape libraries use — read
// the legacy method, fall back when it is absent — reads through.
declare const anything: any;
const proto: any = Object.prototype;
console.log("modeled", typeof proto.hasOwnProperty, typeof proto.toString);
console.log("unmodeled", typeof proto.nonesuch);
// Inherited reads of the same members keep working through plain objects.
const plain: any = { a: 1 };
console.log("inherited", plain.hasOwnProperty("a"), typeof plain.toString);
// A null-prototype object never reaches the builtin prototype.
const bare: any = Object.create(null);
console.log("bare", typeof bare.hasOwnProperty);

// `__proto__` is the one accessor the prototype itself carries: read on it
// directly the getter answers its own prototype, which is null — while the
// same read through a plain object answers the receiver's prototype.
console.log("proto-chain", proto.__proto__ === null, plain.__proto__ === proto);
