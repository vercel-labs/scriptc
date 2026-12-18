import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the http module decided never to throw. */
export const httpNeverThrow: readonly IrLibFn[] = [
  // IncomingMessage's own data properties: a write keeps or replaces a
  // retained string or a checked value in the request; a read retains what
  // is stored or answers the immutable undefined. No program code runs.
  "http.reqSetMethod",
  "http.reqSetUrl",
  "http.reqSetHeaders",
  "http.reqHasHeadersOverride",
  "http.reqHeadersOverride",
  // Reads the stored client request header record and answers the value as
  // set; no program code runs.
  "http.clientGetHeaderDyn",
  "http.headerArrayElement",
  // The OutgoingMessage write-buffer readers compare and sum stored byte
  // counts (the corked buffer's length, the held head's, the socket's
  // pending bytes) and a boolean flag; registering a 'drain' listener
  // appends to a list. None of them runs program code.
  "http.resWritableLength",
  "http.resWritableNeedDrain",
  "http.clientWritableLength",
  "http.clientWritableNeedDrain",
  "http.resOnDrain",
  "http.clientOnDrain",
  // Constants of the response's writable side (65536, false).
  "http.resWritableHighWaterMark",
  "http.resWritableObjectMode",
  // A listener is added to the request's or the session's list, or dropped
  // when the request or session is past the event; no listener runs.
  "http.clientOnConnect",
  "http.clientOnInformation",
  // scr_http_server_off drops the last entry of the event's listener list
  // that stands for the function; a function that is not in the list, or a
  // closed server, leaves the list as it is. No 'removeListener' event runs.
  "http.serverOff",
  "http.serverListeners",
  "http.clientMaxHeadersCountGet",
  "http.clientMaxHeadersCountSet",
  // req.off(event, cb) / res.off(event, cb): the last entry standing for
  // the function leaves the event's list; no 'removeListener' event runs.
  "http.reqOff",
  "http.resOff",
  // request.unpipe(destination): the matching pipe edge is released and
  // the request pauses when nothing else consumes it; no listener runs.
  "http.reqUnpipeRes",
  "http.reqUnpipeClient",
  "http.reqUnpipeSock",
  // The async-iterator body bridge: scr_http_req_body_stream retains the
  // request and builds its readable from stored state; an allocation failure
  // ends the process, and no program code runs.
  "http.reqBodyStream",
  "http.resH2Stream",
  // req.headers reads. scr_http_req_headers_view retains the object the
  // program assigned, or builds the parsed view once from the stored header
  // pairs and keeps it; scr_http_req_header_value and
  // scr_http_req_header_list_value then read one member of that view, or the
  // stored parsed value. The view is a plain object the runtime filled, so no
  // getter, proxy trap or callback runs; an allocation failure ends the
  // process.
  "http.reqHeadersView",
  "http.reqHeaderValue",
  "http.reqHeaderListValue",
];
