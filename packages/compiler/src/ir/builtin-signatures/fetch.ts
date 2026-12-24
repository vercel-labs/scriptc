import { arrayOf, BOOL, BYTES_U8, DYN, F64, STRING, VOID } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The fetch builtin call slots. */
export const fetchSignatures = defineLibFnSignatures({
  /** Native static fetch and its Web-platform companions. fetch.start
   * answers once the response head arrives; the response body readers
   * consume the native body stream. AbortSignal and ReadableStream values
   * are opaque checked-dynamic handles. */
  "fetch.start": { argTypes: [STRING, DYN], result: { kind: "promise", inner: DYN } },
  "fetch.responseNew": { argTypes: [DYN, DYN], result: DYN },
  "fetch.responseJsonStatic": { argTypes: [DYN, DYN], result: DYN },
  "fetch.responseLight": { argTypes: [DYN], result: arrayOf(STRING) },
  /** The typed Response property reads (lowerStaticResponseRead): the
   * value sf_response_get models, unboxed at its declared static type, so
   * a typed read stays in the static tier instead of lowering to the
   * class-dispatch helper. Each throws Node's "Illegal invocation" for a
   * receiver that is not a Response handle. */
  "fetch.responseStatus": { argTypes: [DYN], result: F64 },
  "fetch.responseOk": { argTypes: [DYN], result: BOOL },
  "fetch.responseStatusText": { argTypes: [DYN], result: STRING },
  "fetch.responseUrl": { argTypes: [DYN], result: STRING },
  "fetch.responseRedirected": { argTypes: [DYN], result: BOOL },
  "fetch.responseType": { argTypes: [DYN], result: STRING },
  "fetch.responseBodyUsed": { argTypes: [DYN], result: BOOL },
  "fetch.responseHeaders": { argTypes: [DYN], result: DYN },
  "fetch.responseBody": { argTypes: [DYN], result: DYN },
  /** Response.clone() and the typed Headers methods: the handle's own
   * implementation at a fixed method name, so a typed call stays in the
   * static tier. */
  "fetch.responseClone": { argTypes: [DYN], result: DYN },
  "fetch.headersGet": { argTypes: [DYN, DYN], result: DYN },
  "fetch.headersHas": { argTypes: [DYN, DYN], result: BOOL },
  "fetch.headersForEach": { argTypes: [DYN, DYN, DYN], result: VOID },
  /** The same methods when the program already has the name (and value) at
   * its static string type: the native entry converts and validates without
   * a checked-dynamic argument box. */
  "fetch.headersGetStr": { argTypes: [DYN, STRING], result: DYN },
  "fetch.headersHasStr": { argTypes: [DYN, STRING], result: BOOL },
  "fetch.headersSetStr": { argTypes: [DYN, STRING, STRING], result: VOID },
  "fetch.headersAppendStr": { argTypes: [DYN, STRING, STRING], result: VOID },
  "fetch.headersDeleteStr": { argTypes: [DYN, STRING], result: VOID },
  "fetch.headersForEachTyped": { argTypes: [DYN, DYN, DYN], result: VOID },
  "fetch.responseError": { argTypes: [], result: DYN },
  "fetch.responseRedirect": { argTypes: [DYN, DYN], result: DYN },
  "fetch.input": { argTypes: [DYN, DYN], result: { kind: "promise", inner: DYN } },
  "fetch.function": { argTypes: [], result: DYN },
  "fetch.requestNew": { argTypes: [DYN, DYN], result: DYN },
  "fetch.headersNew": { argTypes: [DYN], result: DYN },
  /** A static RequestInit literal, built at its static types (the flags say
   * which fields the literal named). +1 checked-dynamic dictionary. */
  "fetch.requestInit": {
    argTypes: [
      BOOL,
      STRING,
      BOOL,
      DYN,
      BOOL,
      DYN,
      BOOL,
      DYN,
      BOOL,
      STRING,
      BOOL,
      STRING,
      BOOL,
      STRING,
      BOOL,
      STRING,
    ],
    result: DYN,
  },
  /** A static HeadersInit object/array literal: an empty mutable Headers
   * handle the compiler appends the literal's pairs to. */
  "fetch.headersBuilderNew": { argTypes: [], result: DYN },
  "fetch.headersBuilderAdd": { argTypes: [DYN, DYN, DYN], result: VOID },
  "fetch.responseArrayBuffer": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  /** Response.blob(): the body collected into a Blob whose type is the
   * response's content type ("" when absent). */
  "fetch.responseBlob": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  "fetch.responseJson": { argTypes: [DYN], result: { kind: "promise", inner: DYN } },
  "fetch.responseText": { argTypes: [DYN], result: { kind: "promise", inner: STRING } },
  "fetch.responseBytes": { argTypes: [DYN], result: { kind: "promise", inner: BYTES_U8 } },
  "fetch.streamNew": { argTypes: [DYN], result: DYN },
  "fetch.transformNew": { argTypes: [], result: DYN },
  // Program-dependent iterable: typed arrays/bytes/string stay intact so
  // the native stream can pull lazily; checked-dynamic values are the
  // fallback. The libCall validator in validate.ts checks the closed set.
  "fetch.webIs": { argTypes: [DYN, STRING], result: BOOL },
  "fetch.streamIs": { argTypes: [DYN], result: BOOL },
  "fetch.streamFrom": { argTypes: [null], result: DYN },
  // The chunk/result record depends on ReadableStream<T>; validated by validate.ts.
  "fetch.readerRead": { argTypes: [DYN], result: VOID },
  /** Readable.fromWeb (scr_stream_from_web.c): the stream, objectMode,
   * highWaterMark (< 0: the mode's default) and encoding ("": none). */
  "fetch.readableFromWeb": { argTypes: [DYN, BOOL, F64, STRING], result: VOID },
});
