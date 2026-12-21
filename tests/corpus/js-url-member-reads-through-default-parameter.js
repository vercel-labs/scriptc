// A JavaScript parameter the checker types from its default (`r = base`)
// holds a checked-dynamic value at run time, so its URL component reads
// answer the value's own members. Node is the oracle for every line.
const base = new URL("https://example.org/root?from=base#top");

function href(r = base) {
    return r.href;
}

function protocol(r = base) {
    return r.protocol;
}

function pathname(r = base) {
    return r.pathname;
}

function search(r = base) {
    return r.search;
}

function hash(r = base) {
    return r.hash;
}

function host(r = base) {
    return r.host;
}

function origin(r = base) {
    return r.origin;
}

// The value the read answers flows back out of the function, whatever type
// the checker spelled for it: Node hands the caller the own property, or
// undefined when the value has none.
function raw(r = base) {
    return r.href;
}

function optional(r = base) {
    return r?.href;
}

console.log(href());
console.log(href(new URL("https://example.net/a/b?x=1#d")));
console.log(protocol(new URL("http://example.net/")));
console.log(pathname(new URL("https://example.net/a/b?x=1")));
console.log(search());
console.log(hash(new URL("https://example.net/a#frag")));
console.log(host(new URL("https://example.net:8443/a")));
console.log(origin(new URL("https://user:secret@example.net:8443/a")));
console.log(raw({ href: 42 }));
console.log(raw({}));
console.log(optional(null));
