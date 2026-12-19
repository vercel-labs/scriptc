// Web-platform globals Node 24 defines and scriptc does not implement: the
// use below is refused by name, which is the evidence the compatibility
// ledger cites for marking the row a verified absence rather than an
// unverified registry gap. URLPattern, the compression streams and WebSocket
// (the global and node:http's re-export) are implemented, and Node 24 defines
// EventSource only under --experimental-eventsource, so a default process has
// no such name: none of them is an absence this ledger can cite, while the
// global FormData still is.

new FormData();
