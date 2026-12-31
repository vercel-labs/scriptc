import { emitLookupConnect } from "./lib-lookup.js";
import { emitConnectListener } from "./lib-connect.js";
import {
  abiValue,
  callRuntime,
  callbackAdapter,
  callbackType,
  finishRuntimeCall,
  nullableReference,
  ptr,
} from "./lib-abi.js";
import { emitTlsLibCall } from "./lib-tls.js";
/* Focused LLVM library-call emission extracted from emitter.ts. */
import { InternalCompilerError } from "../../errors.js";
import { undefinedArmTag } from "../../ir/analysis.js";
import { MAY_THROW_LIB_FNS } from "../../ir/builtin-effects.js";
import { arrayOf, NETSOCKET_T, STRING } from "../../ir/ir.js";
import { mangleRecordNew, mangleRecordStruct } from "../mangle.js";
import type { IrLibFn } from "../../ir/ir.js";
import type { LlvmEmitterContext, LibCallExpr, LlValue } from "./expr-context.js";
import { llvmCommentText, f64Lit } from "./common.js";

export function emitNetworkHttpLibCall(host: LlvmEmitterContext, e: LibCallExpr): LlValue {
  if (
    [
      "https.createServer",
      "https.createServerDyn",
      "https.createServerDynCb",
      "https.requestAgent",
      "https.requestAgentCb",
      "https.requestFn",
      "https.requestFnCb",
    ].includes(e.fn)
  )
    return emitTlsLibCall(host, e);
  if (e.fn === "net.connectLookup") return emitLookupConnect(host, e);
  if (e.fn === "http.serverOnConnect") return emitConnectListener(host, e);
  if (e.fn === "http.reqH2Stream" || e.fn === "http.resH2Stream") {
    const args = e.args.map((arg) => abiValue(host, host.emitExpr(arg)));
    const value = callRuntime(
      host,
      e.fn === "http.reqH2Stream" ? "scr_http_req_h2_stream" : "scr_http_res_h2_stream",
      "ptr",
      args,
    );
    return nullableReference(host, e.type, value, "http2Stream", "undefinedT");
  }
  if (e.fn === "http.requestConn" || e.fn === "http.requestConnCb") {
    const args = e.args.map((arg) => host.emitExpr(arg));
    host.usesTimers = true;
    host.toHeap(args[0]!);
    const cb = args[6];
    const handler =
      cb === undefined
        ? [ptr(), ptr()]
        : callbackAdapter(
            host,
            cb,
            callbackType(cb).params.length === 0
              ? "scr_http_resp_thunk0"
              : "scr_http_resp_thunk_res",
            ["ptr", "ptr"],
          );
    return finishRuntimeCall(host, e, "scr_http_request_conn", [
      ...args.slice(0, 6).map((arg) => abiValue(host, arg)),
      ...handler,
    ]);
  }
  if (e.fn === "https.requestFnDyn" || e.fn === "https.requestFnDynCb") {
    // [secure, options, autoEnd(, cb)] — the options walk and the dial both
    // follow the binding's runtime choice.
    const args = e.args.map((arg) => host.emitExpr(arg));
    host.usesTimers = true;
    const cb = args[3];
    const handler =
      cb === undefined
        ? [ptr(), ptr()]
        : callbackAdapter(
            host,
            cb,
            callbackType(cb).params.length === 0
              ? "scr_http_resp_thunk0"
              : "scr_http_resp_thunk_res",
            ["ptr", "ptr"],
          );
    host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    return finishRuntimeCall(host, e, "scr_http_request_dyn_secure", [
      abiValue(host, args[1]!),
      abiValue(host, args[2]!),
      abiValue(host, args[0]!),
      ...handler,
      ptr("@scr_events_add_abort_listener"),
    ]);
  }
  if (
    e.fn === "http.requestDyn" ||
    e.fn === "http.requestDynCb" ||
    e.fn === "https.requestDyn" ||
    e.fn === "https.requestDynCb" ||
    e.fn === "http.requestUrlDyn" ||
    e.fn === "http.requestUrlDynCb" ||
    e.fn === "https.requestUrlDyn" ||
    e.fn === "https.requestUrlDynCb"
  ) {
    // [options, autoEnd(, cb)] — [url, options, autoEnd(, cb)] for the
    // URL+options form: the runtime walks the options record (after merging
    // the URL's fields for the latter) and attaches its signal through
    // events.addAbortListener (the event-target unit, linked for these
    // calls by runtime-features).
    const isUrl = e.fn.includes("UrlDyn");
    const args = e.args.map((arg) => host.emitExpr(arg));
    host.usesTimers = true;
    const cb = args[isUrl ? 3 : 2];
    const handler =
      cb === undefined
        ? [ptr(), ptr()]
        : callbackAdapter(
            host,
            cb,
            callbackType(cb).params.length === 0
              ? "scr_http_resp_thunk0"
              : "scr_http_resp_thunk_res",
            ["ptr", "ptr"],
          );
    host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    const entry = e.fn.startsWith("https.")
      ? isUrl
        ? "scr_https_request_url_dyn"
        : "scr_https_request_dyn"
      : isUrl
        ? "scr_http_request_url_dyn"
        : "scr_http_request_dyn";
    return finishRuntimeCall(host, e, entry, [
      abiValue(host, args[0]!),
      abiValue(host, args[1]!),
      ...(isUrl ? [abiValue(host, args[2]!)] : []),
      ...handler,
      ptr("@scr_events_add_abort_listener"),
    ]);
  }
  const B = host.B;
  if (e.fn === "net.listenBound" || e.fn === "net.listenBoundCb") {
    // listen(boundSocket[, cb]): the server adopts the bound descriptor. The
    // callback moves into the 'listening' list; the already-listening and
    // already-adopted errors are synchronous and catchable.
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.listenBoundCb") {
      host.toHeap(args[2]!);
      cb = args[2]!.name;
    }
    if (e.fn === "net.listenBoundCb") {
      host.declare(`declare void @scr_net_listen_bound_cb(ptr, ptr, ptr)`);
      B.line(
        `call void @scr_net_listen_bound_cb(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${cb})`,
      );
    } else {
      host.declare(`declare void @scr_net_listen_bound(ptr, ptr)`);
      B.line(`call void @scr_net_listen_bound(ptr ${args[0]!.name}, ptr ${args[1]!.name})`);
    }
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.listenPath" || e.fn === "net.listenPathCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.listenPathCb") {
      host.toHeap(args[2]!);
      cb = args[2]!.name;
    }
    host.declare(`declare void @scr_net_listen_path(ptr, ptr, ptr)`);
    B.line(`call void @scr_net_listen_path(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${cb})`);
    // The callback joins the 'listening' list before the bind: a
    // 'newListener' handler can throw out of the call. A second listen on
    // a listening server throws ERR_SERVER_ALREADY_LISTEN either way.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.listenDyn" || e.fn === "net.listenDynCb") {
    // listen over dynamic arguments: Node's normalizeArgs, the already-
    // listening check, the callback registration, then the bag's signal,
    // fd, port and path in Node's order. The signal's listener comes from
    // the event-target unit (runtime-features links it for this call).
    const args = e.args.map((a) => host.emitExpr(a));
    const withCb = e.fn === "net.listenDynCb";
    const fence = args[withCb ? 6 : 5]!;
    let cb = "null";
    if (withCb) {
      host.toHeap(args[5]!);
      cb = args[5]!.name;
    }
    host.declare(`declare void @scr_net_listen_dyn(ptr, ptr, ptr, ptr, double, ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    B.line(
      `call void @scr_net_listen_dyn(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${args[2]!.name}, ptr ${args[3]!.name}, double ${args[4]!.name}, ptr ${cb}, ptr @scr_events_add_abort_listener, ptr ${fence.name})`,
    );
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.createServer" || e.fn === "net.createServerCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    let adapter = "null";
    if (e.fn === "net.createServerCb") {
      const cbT = e.args[0]!.type;
      if (cbT.kind !== "func")
        throw new InternalCompilerError("llvm emitter bug: net.createServerCb handler not a func");
      host.toHeap(args[0]!);
      cb = args[0]!.name;
      adapter = cbT.params.length === 0 ? "@scr_net_conn_thunk0" : "@scr_net_conn_thunk_sock";
      host.declare(`declare void ${adapter}(ptr, ptr)`);
    }
    host.declare(`declare ptr @scr_net_create_server(ptr, ptr)`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_net_create_server(ptr ${cb}, ptr ${adapter})`);
    return host.own({ name: t, type: e.type });
  }
  if (e.fn === "net.createServerOpts" || e.fn === "net.createServerOptsCb") {
    // net.createServer(options[, listener]): the ServerOpts record plus
    // the optional connection handler. The runtime validates the record
    // (the option ladders can throw) and applies it to accepted sockets.
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    let adapter = "null";
    if (e.fn === "net.createServerOptsCb") {
      const cbT = e.args[1]!.type;
      if (cbT.kind !== "func")
        throw new InternalCompilerError(
          "llvm emitter bug: net.createServerOptsCb handler not a func",
        );
      host.toHeap(args[1]!);
      cb = args[1]!.name;
      adapter = cbT.params.length === 0 ? "@scr_net_conn_thunk0" : "@scr_net_conn_thunk_sock";
      host.declare(`declare void ${adapter}(ptr, ptr)`);
    }
    host.declare(`declare ptr @scr_net_create_server_opts(ptr, ptr, ptr)`);
    const t = B.tmp();
    B.line(
      `${t} = call ptr @scr_net_create_server_opts(ptr ${args[0]!.name}, ptr ${cb}, ptr ${adapter})`,
    );
    host.emitPendingCheck();
    return host.own({ name: t, type: e.type });
  }
  if (e.fn === "net.listen" || e.fn === "net.listenCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.listenCb") {
      host.toHeap(args[2]!);
      cb = args[2]!.name;
    }
    host.declare(`declare void @scr_net_listen(ptr, double, ptr)`);
    B.line(`call void @scr_net_listen(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${cb})`);
    // A 'newListener' handler can throw out of the callback add, and a
    // second listen throws ERR_SERVER_ALREADY_LISTEN.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "net.listenOpts" ||
    e.fn === "net.listenOptsCb" ||
    e.fn === "net.listenOptsReusePort" ||
    e.fn === "net.listenOptsReusePortCb"
  ) {
    // The callback slot may be the `(() => void) | undefined` optional-
    // binding union: unwrap to a nullable closure.
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    const reusePort = e.fn === "net.listenOptsReusePort" || e.fn === "net.listenOptsReusePortCb";
    const withCallback = e.fn === "net.listenOptsCb" || e.fn === "net.listenOptsReusePortCb";
    const cbIndex = reusePort ? 5 : 4;
    if (withCallback) {
      const cbT = e.args[cbIndex]!.type;
      if (cbT.kind === "func") {
        host.toHeap(args[cbIndex]!);
        cb = args[cbIndex]!.name;
      } else {
        if (cbT.kind !== "union")
          throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback shape`);
        const def = host.unionsById.get(cbT.unionId);
        const funcTag = def ? def.arms.findIndex((a) => a.kind === "func") : -1;
        if (funcTag < 0)
          throw new InternalCompilerError(`llvm emitter bug: ${e.fn} union lacks its func arm`);
        cb = host.unwrapNullableClosure(args[cbIndex]!.name, cbT.unionId, funcTag);
      }
    }
    const valueCount = reusePort ? 5 : 4;
    const decls = e.args
      .slice(0, valueCount)
      .map((a) => (host.llType(a.type) === "i1" ? "i1 zeroext" : host.llType(a.type)));
    const runtimeFn = reusePort ? "scr_net_listen_opts_reuse_port" : "scr_net_listen_opts";
    host.declare(`declare void @${runtimeFn}(${decls.join(", ")}, ptr)`);
    B.line(
      `call void @${runtimeFn}(${args
        .slice(0, valueCount)
        .map((a) => `${host.llType(a.type)} ${a.name}`)
        .join(", ")}, ptr ${cb})`,
    );
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "http.clientSignal") {
    // [request, signal]: events.addAbortListener comes from the
    // event-target unit (runtime-features links it for this call).
    const request = host.emitExpr(e.args[0]!);
    const signal = host.emitExpr(e.args[1]!);
    host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    host.declare(`declare void @scr_http_client_add_abort_signal(ptr, ptr, ptr)`);
    B.line(
      `call void @scr_http_client_add_abort_signal(ptr ${request.name}, ptr ${signal.name}, ptr @scr_events_add_abort_listener)`,
    );
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.serverAddress") {
    // The AddressInfo record from the three runtime reads.
    if (e.type.kind !== "record")
      throw new InternalCompilerError("llvm emitter bug: net.serverAddress result is not a record");
    const recT = e.type;
    const shape = host.recordsById.get(recT.shapeId);
    if (!shape)
      throw new InternalCompilerError("llvm emitter bug: net.serverAddress record unknown");
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare ptr @scr_net_server_addr_ip(ptr)`);
    host.declare(`declare ptr @scr_net_server_addr_family(ptr)`);
    host.declare(`declare double @scr_net_server_port(ptr)`);
    const ip = B.tmp();
    B.line(`${ip} = call ptr @scr_net_server_addr_ip(ptr ${args[0]!.name}) ; +1`);
    const rec = B.tmp();
    B.line(`${rec} = call ptr @${mangleRecordNew(recT.shapeId)}()`);
    const fieldIdx = (name: string): number => {
      const i = shape.fields.findIndex((f) => f.name === name);
      if (i < 0)
        throw new InternalCompilerError(`llvm emitter bug: net.serverAddress record lacks ${name}`);
      return i + host.nullableUnions.fieldBase(recT.shapeId);
    };
    const store = (name: string, ty: string, v: string): void => {
      const p = B.tmp();
      B.line(
        `${p} = getelementptr inbounds %${mangleRecordStruct(recT.shapeId)}, ptr ${rec}, i64 0, i32 ${fieldIdx(name)}`,
      );
      B.line(`store ${ty} ${v}, ptr ${p} ; ${llvmCommentText(name)}`);
    };
    store("address", "ptr", ip);
    const fam = B.tmp();
    B.line(
      `${fam} = call ptr @scr_net_server_addr_family(ptr ${args[0]!.name}) ; +1 — "IPv4"/"IPv6"`,
    );
    store("family", "ptr", fam);
    const port = B.tmp();
    B.line(`${port} = call double @scr_net_server_port(ptr ${args[0]!.name})`);
    store("port", "double", port);
    return host.own({ name: rec, type: e.type });
  }
  if (e.fn === "net.serverClose" || e.fn === "net.serverCloseCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.serverCloseCb") {
      host.toHeap(args[1]!);
      cb = args[1]!.name;
    }
    host.declare(`declare void @scr_net_server_close(ptr, ptr)`);
    B.line(`call void @scr_net_server_close(ptr ${args[0]!.name}, ptr ${cb})`);
    return { name: "", type: e.type };
  }
  if (e.fn === "net.serverCloseBind") {
    // The bound REAL close as a value: an emitted adapter behind a
    // fresh closure whose one env slot holds the +1 server.
    if (e.type.kind !== "func")
      throw new InternalCompilerError("llvm emitter bug: net.serverCloseBind result not a func");
    const args = e.args.map((a) => host.emitExpr(a));
    const fnSym = host.closeBindThunkFor(e.type.params[0]!, e.type.ret.kind === "netServer");
    host.declare(`declare ptr @scr_closure_new(ptr, ${host.sizeType})`);
    host.declare(`declare ptr @scr_box_new_obj(ptr, ptr, ptr)`);
    host.declare(`declare void @scr_box_set_ref(ptr, ptr)`);
    host.declare(`declare ptr @scr_net_server_retain_v(ptr)`);
    host.declare(`declare void @scr_net_server_release_v(ptr)`);
    const bound = B.tmp();
    B.line(`${bound} = call ptr @scr_closure_new(ptr @${fnSym}, ${host.sizeType} 1)`);
    const bx = B.tmp();
    B.line(
      `${bx} = call ptr @scr_box_new_obj(ptr @scr_net_server_retain_v, ptr @scr_net_server_release_v, ptr null)`,
    );
    const capp = B.tmp();
    B.line(`${capp} = getelementptr inbounds %ScrClosure, ptr ${bound}, i64 1`);
    B.line(`store ptr ${bx}, ptr ${capp}`);
    const sr = B.tmp();
    B.line(`${sr} = call ptr @scr_net_server_retain_v(ptr ${args[0]!.name})`);
    B.line(`call void @scr_box_set_ref(ptr ${bx}, ptr ${sr})`);
    return host.own({ name: bound, type: e.type });
  }
  if (e.fn === "net.serverSetCloseOverride") {
    // The override MOVES into the server's slot behind the emitted
    // zero-arg wrapper (the runtime can't build the callback union).
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError("llvm emitter bug: close override not a func");
    const args = e.args.map((a) => host.emitExpr(a));
    const wrapSym = host.closeOverrideWrapFor(cbT.params[0]!, cbT.ret.kind === "netServer");
    host.toHeap(args[1]!); // ownership moves into the wrapper's env box
    const wrap = host.wrapEmitterListener(args[1]!.name, wrapSym);
    host.declare(`declare void @scr_net_server_set_close_override(ptr, ptr)`);
    B.line(`call void @scr_net_server_set_close_override(ptr ${args[0]!.name}, ptr ${wrap})`);
    return { name: "", type: e.type };
  }
  if (e.fn === "net.serverOnError" || e.fn === "net.sockOnError") {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter = cbT.params.length === 0 ? "scr_child_err_thunk0" : "scr_child_err_thunk_error";
    const entry =
      e.fn === "net.serverOnError" ? "scr_net_server_on_error" : "scr_net_sock_on_error";
    host.declare(`declare void @${adapter}(ptr, ptr)`);
    host.declare(`declare void @${entry}(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    // A 'newListener' handler can throw out of the server's registration.
    if (e.fn === "net.serverOnError") host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.serverOnNewListener") {
    // The meta event's listener takes the event name (0 or 1 parameters).
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter =
      cbT.params.length === 0 ? "scr_net_new_listener_thunk0" : "scr_net_new_listener_thunk1";
    host.declare(`declare void @${adapter}(ptr, ptr)`);
    host.declare(`declare void @scr_net_server_on_new_listener(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @scr_net_server_on_new_listener(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    // The 'newListener' handlers this add fires can throw.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "net.serverOnClose" ||
    e.fn === "net.serverOnListening" ||
    e.fn === "net.sockOnEnd" ||
    e.fn === "net.sockOnClose" ||
    e.fn === "net.sockOnConnect" ||
    e.fn === "net.sockOnTimeout" ||
    e.fn === "net.sockOnDrain" ||
    e.fn === "net.sockOnReadable" ||
    e.fn === "net.sockOnReady" ||
    e.fn === "http.reqOnEnd" ||
    e.fn === "http.reqOnClose" ||
    e.fn === "http.reqOnAborted" ||
    e.fn === "http.resOnClose" ||
    e.fn === "http.resOnPrefinish" ||
    e.fn === "http.resOnDrain" ||
    e.fn === "http.clientOnDrain" ||
    e.fn === "http.clientOnTimeout" ||
    e.fn === "http.clientOnClose" ||
    e.fn === "http.clientOnFinish" ||
    e.fn === "http.clientOnAbort" ||
    e.fn === "http.clientOnContinue"
  ) {
    // Adapter-free registrations: (recv, cb /moves/, once).
    const entry = (
      {
        "net.serverOnClose": "scr_net_server_on_close",
        "net.serverOnListening": "scr_net_server_on_listening",
        "net.sockOnEnd": "scr_net_sock_on_end",
        "net.sockOnClose": "scr_net_sock_on_close",
        "net.sockOnConnect": "scr_net_sock_on_connect",
        "net.sockOnTimeout": "scr_net_sock_on_timeout",
        "net.sockOnDrain": "scr_net_sock_on_drain",
        "net.sockOnReadable": "scr_net_sock_on_readable",
        "net.sockOnReady": "scr_net_sock_on_ready",
        "http.reqOnEnd": "scr_http_req_on_end",
        "http.reqOnClose": "scr_http_req_on_close",
        "http.reqOnAborted": "scr_http_req_on_aborted",
        "http.resOnClose": "scr_http_res_on_close",
        "http.resOnPrefinish": "scr_http_res_on_prefinish",
        "http.resOnDrain": "scr_http_res_on_drain",
        "http.clientOnDrain": "scr_http_client_on_drain",
        "http.clientOnTimeout": "scr_http_client_on_timeout",
        "http.clientOnClose": "scr_http_client_on_close",
        "http.clientOnFinish": "scr_http_client_on_finish",
        "http.clientOnAbort": "scr_http_client_on_abort",
        "http.clientOnContinue": "scr_http_client_on_continue",
      } as Record<IrLibFn, string>
    )[e.fn]!;
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    host.declare(`declare void @${entry}(ptr, ptr, i1 zeroext)`);
    B.line(`call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, i1 ${args[2]!.name})`);
    // A registration the runtime can refuse raises ('prefinish' on the
    // HTTP/2 compatibility response): the caller sees it here, before the
    // statement after the registration runs.
    if (MAY_THROW_LIB_FNS.has(e.fn)) host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "net.serverOnConnection" ||
    e.fn === "net.serverOnSecureConnection" ||
    e.fn === "http.serverOnTimeout" ||
    e.fn === "http.serverSetTimeoutCb" ||
    e.fn === "http.clientOnSocket"
  ) {
    const cbIndex = e.fn === "http.serverSetTimeoutCb" ? 2 : 1;
    const cbT = e.args[cbIndex]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[cbIndex]!);
    const adapter = cbT.params.length === 0 ? "scr_net_conn_thunk0" : "scr_net_conn_thunk_sock";
    host.declare(`declare void @${adapter}(ptr, ptr)`);
    if (e.fn === "http.serverSetTimeoutCb") {
      host.declare("declare void @scr_net_server_set_timeout_cb(ptr, double, ptr, ptr)");
      B.line(
        `call void @scr_net_server_set_timeout_cb(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name}, ptr @${adapter})`,
      );
      // The callback joins the 'timeout' list the same way on() adds it: a
      // 'newListener' handler can throw out of the call, and the add never
      // happens.
      host.emitPendingCheck();
    } else {
      const entry =
        e.fn === "net.serverOnSecureConnection"
          ? "scr_net_server_on_secure_connection"
          : e.fn === "net.serverOnConnection"
            ? "scr_net_server_on_connection"
            : e.fn === "http.clientOnSocket"
              ? "scr_http_client_on_socket"
              : "scr_net_server_on_timeout";
      host.declare(`declare void @${entry}(ptr, ptr, ptr, i1 zeroext)`);
      B.line(
        `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
      );
      // A 'newListener' handler can throw out of the registration.
      if (e.fn !== "http.clientOnSocket") host.emitPendingCheck();
    }
    return { name: "", type: e.type };
  }
  if (e.fn === "net.connect" || e.fn === "net.connectCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.connectCb") {
      host.toHeap(args[2]!);
      cb = args[2]!.name;
    }
    host.declare(`declare ptr @scr_net_connect_checked(double, ptr, ptr)`);
    const t = B.tmp();
    B.line(
      `${t} = call ptr @scr_net_connect_checked(double ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${cb})`,
    );
    const out = host.own({ name: t, type: e.type });
    host.emitPendingCheck();
    return out;
  }
  if (e.fn === "net.sockConnect" || e.fn === "net.sockConnectCb") {
    // socket.connect(port[, host][, cb]): the idle socket dials; the
    // connect listener hoists like net.connect's.
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.sockConnectCb") {
      host.toHeap(args[3]!);
      cb = args[3]!.name;
    }
    host.declare(`declare void @scr_net_sock_connect_port(ptr, double, ptr, ptr)`);
    B.line(
      `call void @scr_net_sock_connect_port(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name}, ptr ${cb})`,
    );
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockConnectMissing") {
    // socket.connect(): Node's ERR_MISSING_ARGS is thrown at the call.
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare void @scr_net_sock_connect_missing(ptr)`);
    B.line(`call void @scr_net_sock_connect_missing(ptr ${args[0]!.name})`);
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockConnectPath" || e.fn === "net.sockConnectPathCb") {
    // socket.connect(path, ...): the idle socket dials a Unix socket. The
    // two dyn slots carry argument expressions Node evaluates and ignores
    // (the middle of a three-argument call, or a non-function callback
    // slot), so the runtime sees the evaluation even though it uses only
    // the path and the listener.
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.sockConnectPathCb") {
      host.toHeap(args[4]!);
      cb = args[4]!.name;
    }
    host.declare(`declare void @scr_net_sock_connect_path(ptr, ptr, ptr, ptr, ptr)`);
    B.line(
      `call void @scr_net_sock_connect_path(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${args[2]!.name}, ptr ${args[3]!.name}, ptr ${cb})`,
    );
    // validatePort's ladder throws synchronously for the empty, whitespace
    // and out-of-range port strings; the pending exception must reach the
    // statement (a try/catch, or the unwind the caller expects). A refused
    // path is the async 'error' event instead.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "net.socketNew") {
    // new net.Socket([options]): the unconnected socket handle; a signal
    // attaches through events.addAbortListener (event-target unit) only when
    // the options can carry one, and the modelled-gap fence is the
    // lowering's.
    const args = e.args.map((a) => host.emitExpr(a));
    const signalArg = e.args[2];
    const hasSignal =
      signalArg === undefined || !(signalArg.kind === "boolLit" && signalArg.value === false);
    host.declare(`declare ptr @scr_net_sock_construct(ptr, ptr, ptr)`);
    if (hasSignal) host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    const t = B.tmp();
    B.line(
      `${t} = call ptr @scr_net_sock_construct(ptr ${args[0]!.name}, ptr ${hasSignal ? "@scr_events_add_abort_listener" : "null"}, ptr ${args[1]!.name})`,
    );
    const out = host.own({ name: t, type: e.type });
    host.emitPendingCheck();
    return out;
  }
  if (e.fn === "net.connectDyn" || e.fn === "net.connectDynCb") {
    // connect over dynamic arguments: the runtime runs Node's normalizeArgs
    // and lookupAndConnect ladder, dials with the options it models, and
    // attaches a signal through events.addAbortListener (event-target unit).
    const args = e.args.map((a) => host.emitExpr(a));
    const withCb = e.fn === "net.connectDynCb";
    const fence = args[withCb ? 4 : 3]!;
    let cb = "null";
    if (withCb) {
      host.toHeap(args[3]!);
      cb = args[3]!.name;
    }
    host.declare(`declare ptr @scr_net_connect_dyn(ptr, ptr, ptr, ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_events_add_abort_listener(ptr, ptr)`);
    const t = B.tmp();
    B.line(
      `${t} = call ptr @scr_net_connect_dyn(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${args[2]!.name}, ptr ${cb}, ptr @scr_events_add_abort_listener, ptr ${fence.name})`,
    );
    const out = host.own({ name: t, type: e.type });
    host.emitPendingCheck();
    return out;
  }
  if (e.fn === "net.connectPath" || e.fn === "net.connectPathCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    if (e.fn === "net.connectPathCb") {
      host.toHeap(args[2]!);
      cb = args[2]!.name;
    }
    host.declare(`declare ptr @scr_net_connect_path_checked(ptr, i1 zeroext, ptr)`);
    const t = B.tmp();
    B.line(
      `${t} = call ptr @scr_net_connect_path_checked(ptr ${args[0]!.name}, i1 ${args[1]!.name}, ptr ${cb})`,
    );
    const out = host.own({ name: t, type: e.type });
    host.emitPendingCheck();
    return out;
  }
  if (e.fn === "net.sockOnData" || e.fn === "http.reqOnData") {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter =
      cbT.params.length === 0
        ? "scr_net_data_thunk0"
        : cbT.params[0]!.kind === "dyn"
          ? "scr_net_data_thunk_dyn"
          : "scr_net_data_thunk_bytes";
    const entry = e.fn === "net.sockOnData" ? "scr_net_sock_on_data" : "scr_http_req_on_data";
    host.declare(`declare void @${adapter}(ptr, ptr)`);
    host.declare(`declare void @${entry}(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockRead") {
    // Buffer | null: NULL (not enough buffered) takes the null arm.
    if (e.type.kind !== "union")
      throw new InternalCompilerError("llvm emitter bug: net.sockRead result is not a union");
    const def = host.unionsById.get(e.type.unionId);
    const bytesTag = def ? def.arms.findIndex((a) => a.kind === "bytes" && a.elem === "u8") : -1;
    const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
    if (bytesTag < 0 || nullTag < 0)
      throw new InternalCompilerError("llvm emitter bug: net.sockRead union lacks its arms");
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare ptr @scr_net_sock_read_bytes(ptr, double)`);
    const raw = B.tmp();
    B.line(
      `${raw} = call ptr @scr_net_sock_read_bytes(ptr ${args[0]!.name}, double ${args[1]!.name}) ; +1 or NULL`,
    );
    return host.wrapNullable(raw, raw, def!.arms[bytesTag]!, bytesTag, e.type, nullTag);
  }
  if (e.fn === "http.resSocket") {
    if (e.type.kind !== "union")
      throw new InternalCompilerError("llvm emitter bug: http.resSocket result is not a union");
    const def = host.unionsById.get(e.type.unionId);
    const socketTag = def ? def.arms.findIndex((a) => a.kind === "netSocket") : -1;
    const nullTag = def ? def.arms.findIndex((a) => a.kind === "nullT") : -1;
    if (socketTag < 0 || nullTag < 0)
      throw new InternalCompilerError("llvm emitter bug: http.resSocket union lacks its arms");
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare ptr @scr_http_res_socket(ptr)`);
    const raw = B.tmp();
    B.line(`${raw} = call ptr @scr_http_res_socket(ptr ${args[0]!.name}) ; +1 or NULL`);
    return host.wrapNullable(raw, raw, NETSOCKET_T, socketTag, e.type, nullTag);
  }
  if (
    e.fn === "net.sockRemoteAddress" ||
    e.fn === "http.reqHeader" ||
    e.fn === "http.reqTrailer" ||
    e.fn === "http.resGetHeader" ||
    e.fn === "http.clientGetHeader" ||
    e.fn === "http.reqStatusMessage" ||
    e.fn === "http.resStatusMsgGet"
  ) {
    // string | undefined: +1 or NULL, NULL takes the undefined arm.
    if (e.type.kind !== "union")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} result is not a union`);
    const def = host.unionsById.get(e.type.unionId);
    const strTag = def ? def.arms.findIndex((a) => a.kind === "string") : -1;
    const undefTag = undefinedArmTag(e.type, host.unionsById);
    if (strTag < 0 || undefTag < 0)
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} union lacks its arms`);
    const entry = (
      {
        "net.sockRemoteAddress": "scr_net_sock_remote_address",
        "http.reqHeader": "scr_http_req_header",
        "http.reqTrailer": "scr_http_req_trailer",
        "http.resGetHeader": "scr_http_res_get_header",
        "http.clientGetHeader": "scr_http_client_get_header",
        "http.reqStatusMessage": "scr_http_req_status_message",
        "http.resStatusMsgGet": "scr_http_res_status_msg_get",
      } as Record<IrLibFn, string>
    )[e.fn]!;
    const args = e.args.map((a) => host.emitExpr(a));
    const argList = args.map((a) => `${host.llType(a.type)} ${a.name}`).join(", ");
    host.declare(`declare ptr @${entry}(${args.map((a) => host.llType(a.type)).join(", ")})`);
    const raw = B.tmp();
    B.line(`${raw} = call ptr @${entry}(${argList}) ; +1 or NULL`);
    return host.wrapNullable(raw, raw, STRING, strTag, e.type, undefTag);
  }
  if (e.fn === "http.reqHeaderValues" || e.fn === "http.reqTrailerValues") {
    if (e.type.kind !== "union")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} result is not a union`);
    const def = host.unionsById.get(e.type.unionId);
    const arrTag = def
      ? def.arms.findIndex((a) => a.kind === "array" && a.elem.kind === "string")
      : -1;
    const undefTag = undefinedArmTag(e.type, host.unionsById);
    if (arrTag < 0 || undefTag < 0)
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} union lacks its arms`);
    const entry =
      e.fn === "http.reqHeaderValues"
        ? "scr_http_req_header_values"
        : "scr_http_req_trailer_values";
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare ptr @${entry}(ptr, ptr)`);
    const raw = B.tmp();
    B.line(`${raw} = call ptr @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}) ; +1 or NULL`);
    return host.wrapNullable(raw, raw, arrayOf(STRING), arrTag, e.type, undefTag);
  }
  if (e.fn === "net.sockEncrypted") {
    // boolean | undefined: the true arm iff a TLS transport.
    if (e.type.kind !== "union")
      throw new InternalCompilerError("llvm emitter bug: net.sockEncrypted result is not a union");
    const def = host.unionsById.get(e.type.unionId);
    const boolTag = def ? def.arms.findIndex((a) => a.kind === "bool") : -1;
    const undefTag = undefinedArmTag(e.type, host.unionsById);
    if (boolTag < 0 || undefTag < 0)
      throw new InternalCompilerError("llvm emitter bug: net.sockEncrypted union lacks its arms");
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare zeroext i1 @scr_net_sock_encrypted(ptr)`);
    host.declare(`declare ptr @scr_union_new_bool(i32, i1 zeroext)`);
    const w = B.tmp();
    B.line(`${w} = call zeroext i1 @scr_net_sock_encrypted(ptr ${args[0]!.name})`);
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca ptr`);
    const lp = B.newLabel("se.p");
    const la = B.newLabel("se.a");
    const lj = B.newLabel("se.j");
    B.condBr(w, lp, la);
    B.startBlock(lp);
    const u = B.tmp();
    B.line(`${u} = call ptr @scr_union_new_bool(i32 ${boolTag}, i1 true)`);
    B.line(`store ptr ${u}, ptr ${slot}`);
    B.br(lj);
    B.startBlock(la);
    B.line(`store ptr ${host.unitInstanceRef(e.type.unionId, undefTag)}, ptr ${slot}`);
    B.br(lj);
    B.startBlock(lj);
    const t = B.tmp();
    B.line(`${t} = load ptr, ptr ${slot}`);
    return host.own({ name: t, type: e.type });
  }
  if (e.fn === "http.reqStatusCode") {
    // number | undefined: the runtime answers a negative status for
    // server requests (the process.columns shape).
    if (e.type.kind !== "union")
      throw new InternalCompilerError("llvm emitter bug: http.reqStatusCode result is not a union");
    const def = host.unionsById.get(e.type.unionId);
    const f64Tag = def ? def.arms.findIndex((a) => a.kind === "f64") : -1;
    const undefTag = undefinedArmTag(e.type, host.unionsById);
    if (f64Tag < 0 || undefTag < 0)
      throw new InternalCompilerError("llvm emitter bug: http.reqStatusCode union lacks its arms");
    const args = e.args.map((a) => host.emitExpr(a));
    host.declare(`declare double @scr_http_req_status(ptr)`);
    host.declare(`declare ptr @scr_union_new_f64(i32, double)`);
    const w = B.tmp();
    B.line(`${w} = call double @scr_http_req_status(ptr ${args[0]!.name})`);
    const has = B.tmp();
    B.line(`${has} = fcmp oge double ${w}, ${f64Lit(0)}`);
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca ptr`);
    const lp = B.newLabel("rs.p");
    const la = B.newLabel("rs.a");
    const lj = B.newLabel("rs.j");
    B.condBr(has, lp, la);
    B.startBlock(lp);
    const u = B.tmp();
    B.line(`${u} = call ptr @scr_union_new_f64(i32 ${f64Tag}, double ${w})`);
    B.line(`store ptr ${u}, ptr ${slot}`);
    B.br(lj);
    B.startBlock(la);
    B.line(`store ptr ${host.unitInstanceRef(e.type.unionId, undefTag)}, ptr ${slot}`);
    B.br(lj);
    B.startBlock(lj);
    const t = B.tmp();
    B.line(`${t} = load ptr, ptr ${slot}`);
    return host.own({ name: t, type: e.type });
  }
  if (e.fn === "http.createServer" || e.fn === "http.createServerEmpty") {
    const args = e.args.map((a) => host.emitExpr(a));
    let cb = "null";
    let adapter = "null";
    if (e.fn === "http.createServer") {
      const cbT = e.args[0]!.type;
      if (cbT.kind !== "func")
        throw new InternalCompilerError("llvm emitter bug: http.createServer handler not a func");
      host.toHeap(args[0]!);
      cb = args[0]!.name;
      const sym =
        cbT.params.length === 2
          ? "scr_http_handler_thunk2"
          : cbT.params.length === 1
            ? "scr_http_handler_thunk1"
            : "scr_http_handler_thunk0";
      host.declare(`declare void @${sym}(ptr, ptr, ptr)`);
      adapter = `@${sym}`;
    }
    host.declare(`declare ptr @scr_http_create_server(ptr, ptr)`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_http_create_server(ptr ${cb}, ptr ${adapter})`);
    return host.own({ name: t, type: e.type });
  }
  if (e.fn === "http.serverOnRequest" || e.fn === "http.serverOnCheck") {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} handler not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter =
      cbT.params.length === 2
        ? "scr_http_handler_thunk2"
        : cbT.params.length === 1
          ? "scr_http_handler_thunk1"
          : "scr_http_handler_thunk0";
    host.declare(`declare void @${adapter}(ptr, ptr, ptr)`);
    if (e.fn === "http.serverOnCheck") {
      host.declare(`declare void @scr_http_server_on_check(ptr, ptr, ptr, i1 zeroext, i1 zeroext)`);
      B.line(
        `call void @scr_http_server_on_check(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name}, i1 ${args[3]!.name})`,
      );
      // A 'newListener' handler can throw out of the registration.
      host.emitPendingCheck();
      return { name: "", type: e.type };
    }
    host.declare(`declare void @scr_http_server_on_request(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @scr_http_server_on_request(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    // A 'newListener' handler can throw out of the registration.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "http.serverOnUpgrade" ||
    e.fn === "http.serverOnDropRequest" ||
    e.fn === "http.clientOnUpgrade" ||
    e.fn === "http.clientOnConnect"
  ) {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} listener not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    // dropRequest hands over (req, socket) only: no head parameter.
    const arity =
      e.fn === "http.serverOnDropRequest" ? Math.min(cbT.params.length, 2) : cbT.params.length;
    const adapter =
      arity === 3
        ? "scr_http_upgrade_thunk3"
        : arity === 2
          ? "scr_http_upgrade_thunk2"
          : arity === 1
            ? "scr_http_upgrade_thunk1"
            : "scr_http_upgrade_thunk0";
    const entry =
      e.fn === "http.serverOnUpgrade"
        ? "scr_http_server_on_upgrade"
        : e.fn === "http.serverOnDropRequest"
          ? "scr_http_server_on_drop_request"
          : e.fn === "http.clientOnUpgrade"
            ? "scr_http_client_on_upgrade"
            : "scr_http_client_on_connect";
    host.declare(`declare void @${adapter}(ptr, ptr, ptr, ptr)`);
    host.declare(`declare void @${entry}(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    // A 'newListener' handler can throw out of the server's registration.
    if (e.fn === "http.serverOnUpgrade" || e.fn === "http.serverOnDropRequest")
      host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (e.fn === "http.serverOnClientError") {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} listener not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter = `scr_http_client_error_thunk${Math.min(cbT.params.length, 2)}`;
    host.declare(`declare void @${adapter}(ptr, ptr, ptr)`);
    host.declare(`declare void @scr_http_server_on_client_error(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @scr_http_server_on_client_error(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "http.clientOnResponse" ||
    e.fn === "http.clientOnInformation" ||
    e.fn === "http.clientOnError" ||
    e.fn === "http.reqOnError"
  ) {
    const cbT = e.args[1]!.type;
    if (cbT.kind !== "func")
      throw new InternalCompilerError(`llvm emitter bug: ${e.fn} callback not a func`);
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const adapter =
      e.fn === "http.clientOnResponse"
        ? cbT.params.length === 0
          ? "scr_http_resp_thunk0"
          : "scr_http_resp_thunk_res"
        : e.fn === "http.clientOnInformation"
          ? cbT.params.length === 0
            ? "scr_http_resp_thunk0"
            : "scr_http_information_thunk_dyn"
          : cbT.params.length === 0
            ? "scr_child_err_thunk0"
            : "scr_child_err_thunk_error";
    const entry = (
      {
        "http.clientOnResponse": "scr_http_client_on_response",
        "http.clientOnInformation": "scr_http_client_on_information",
        "http.clientOnError": "scr_http_client_on_error",
        "http.reqOnError": "scr_http_req_on_error",
      } as Record<IrLibFn, string>
    )[e.fn]!;
    host.declare(`declare void @${adapter}(ptr, ptr)`);
    host.declare(`declare void @${entry}(ptr, ptr, ptr, i1 zeroext)`);
    B.line(
      `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr @${adapter}, i1 ${args[2]!.name})`,
    );
    return { name: "", type: e.type };
  }
  if (
    e.fn === "http.resWriteContinueCb" ||
    e.fn === "http.resWriteProcessingCb" ||
    e.fn === "http.resWriteEarlyHintsCb" ||
    e.fn === "http.resWriteInformationCb"
  ) {
    // The informational writers move the callback into the response's
    // write-flush list; the caller must not release it after the call.
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[args.length - 1]!);
    const entry =
      e.fn === "http.resWriteContinueCb"
        ? "scr_http_res_write_continue_cb"
        : e.fn === "http.resWriteProcessingCb"
          ? "scr_http_res_write_processing_cb"
          : e.fn === "http.resWriteInformationCb"
            ? "scr_http_res_write_information_cb"
            : "scr_http_res_write_early_hints_cb";
    if (e.fn === "http.resWriteInformationCb") {
      /* answers write()'s backpressure boolean */
      host.declare(`declare i1 @${entry}(ptr, double, ptr, ptr)`);
      const raw = B.tmp();
      B.line(
        `${raw} = call i1 @${entry}(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name}, ptr ${args[3]!.name})`,
      );
      host.emitPendingCheck();
      return { name: raw, type: e.type };
    }
    if (e.fn === "http.resWriteEarlyHintsCb") {
      host.declare(`declare void @${entry}(ptr, ptr, ptr)`);
      B.line(
        `call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name}, ptr ${args[2]!.name})`,
      );
    } else {
      host.declare(`declare void @${entry}(ptr, ptr)`);
      B.line(`call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name})`);
    }
    // The writers can throw (ERR_HTTP_HEADERS_SENT, invalid headers); the
    // surrounding catch must see the pending exception.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  if (
    e.fn === "http.resOnFinish" ||
    e.fn === "http.resOnEndCallback" ||
    e.fn === "http.resOnWriteFlush"
  ) {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    const entry =
      e.fn === "http.resOnFinish"
        ? "scr_http_res_on_finish"
        : e.fn === "http.resOnEndCallback"
          ? "scr_http_res_on_end_callback"
          : "scr_http_res_on_write_flush";
    host.declare(`declare void @${entry}(ptr, ptr)`);
    B.line(`call void @${entry}(ptr ${args[0]!.name}, ptr ${args[1]!.name})`);
    return { name: "", type: e.type };
  }
  if (e.fn === "http.resSetTimeoutCb" || e.fn === "http.reqSetTimeoutCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[2]!);
    const entry =
      e.fn === "http.resSetTimeoutCb" ? "scr_http_res_set_timeout" : "scr_http_req_set_timeout";
    host.declare(`declare void @${entry}(ptr, double, ptr)`);
    B.line(
      `call void @${entry}(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name})`,
    );
    return { name: "", type: e.type };
  }
  if (e.fn === "http.clientSetTimeoutCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[2]!);
    host.declare("declare void @scr_http_client_set_timeout_cb(ptr, double, ptr)");
    B.line(
      `call void @scr_http_client_set_timeout_cb(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name})`,
    );
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockOnFinish") {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    host.declare(`declare void @scr_net_sock_on_finish(ptr, ptr)`);
    B.line(`call void @scr_net_sock_on_finish(ptr ${args[0]!.name}, ptr ${args[1]!.name})`);
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockOnWriteFlush") {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[1]!);
    host.declare(`declare void @scr_net_sock_on_write_flush(ptr, ptr)`);
    B.line(`call void @scr_net_sock_on_write_flush(ptr ${args[0]!.name}, ptr ${args[1]!.name})`);
    return { name: "", type: e.type };
  }
  if (e.fn === "net.sockSetTimeoutCb") {
    const args = e.args.map((a) => host.emitExpr(a));
    host.toHeap(args[2]!);
    host.declare("declare void @scr_net_sock_set_timeout_cb(ptr, double, ptr)");
    B.line(
      `call void @scr_net_sock_set_timeout_cb(ptr ${args[0]!.name}, double ${args[1]!.name}, ptr ${args[2]!.name})`,
    );
    // The runtime raises ERR_OUT_OF_RANGE for a delay out of range: the
    // caller sees it here, before the statement after the call runs.
    host.emitPendingCheck();
    return { name: "", type: e.type };
  }
  return host.emitGenericLibCall(e);
}
