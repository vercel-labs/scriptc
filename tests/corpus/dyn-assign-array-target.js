// Object.assign onto an array copies its source's own enumerable
// properties as expando members, as Node does: the target's named-property
// table holds them beside the elements, for a checked-dynamic source
// (an object literal with an untyped member, or a JSON.parse result) just
// as for a statically typed record literal.
const a = Object.assign([], { meta: [] });
const b = Object.assign([], JSON.parse('{"x":1,"y":"ok"}'));
const c = Object.assign([], { meta: ['ok'] });
console.log('a:', JSON.stringify(a.meta), JSON.stringify(Object.keys(a)));
console.log('b:', b.x, b.y, JSON.stringify(Object.keys(b)));
console.log('c:', JSON.stringify(c.meta), JSON.stringify(Object.keys(c)));
// The expando members sit beside the elements: a later push does not
// disturb them and they do not count as elements.
const list = Object.assign([], JSON.parse('{"tag":"list"}'));
list.push(1, 2);
console.log('list:', JSON.stringify(list.tag), list.length, list.join());
