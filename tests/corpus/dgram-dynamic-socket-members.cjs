const dgram = require("node:dgram");

function members(s, next) {
  const address = s.address();
  console.log("bound", address.address, address.family, typeof address.port);
  console.log("ttl", s.setTTL(5), s.setMulticastTTL(2), s.setMulticastLoopback(0));
  s.setBroadcast(true);
  s.setMulticastInterface("0.0.0.0");
  console.log("buffers", typeof s.getRecvBufferSize(), typeof s.getSendBufferSize());
  s.setRecvBufferSize(65536);
  s.setSendBufferSize(65536);
  console.log("queue", s.getSendQueueSize(), s.getSendQueueCount());
  try {
    s.remoteAddress();
  } catch (err) {
    console.log("remote", err.code, err.message);
  }
  try {
    s.setTTL("5");
  } catch (err) {
    console.log("ttl error", err.code, err.message);
  }
  s.addMembership("224.0.0.1");
  s.dropMembership("224.0.0.1");
  s.addSourceSpecificMembership("127.0.0.1", "232.0.0.1");
  s.dropSourceSpecificMembership("127.0.0.1", "232.0.0.1");
  s.unref();
  s.ref();

  const order = [];
  const first = () => order.push("first");
  s.on("custom", () => order.push("second"));
  s.prependListener("custom", first);
  s.once("custom", () => order.push("once"));
  console.log("count", s.listenerCount("custom"), "names", s.eventNames().join(","));
  console.log(
    "lists",
    s.listeners("custom").length,
    s.rawListeners("custom").length,
    s.listenerCount("custom", first),
  );
  console.log("emit", s.emit("custom"), order.join(","), s.listenerCount("custom"));
  s.removeListener("custom", first);
  console.log("after off", s.listenerCount("custom"), s.eventNames().join(","));
  s.removeAllListeners("custom");
  console.log("cleared", s.eventNames().length);
  console.log("max", s.getMaxListeners(), s.setMaxListeners(3) === s, s.getMaxListeners());
  next();
}

function registry(s, next) {
  const seen = [];
  s.on("newListener", (name) => seen.push("add:" + String(name)));
  s.on("removeListener", (name) => seen.push("drop:" + String(name)));
  const fn = () => {};
  s.on("custom", fn);
  s.off("custom", fn);
  console.log("meta", seen.join(","), s.listenerCount("custom"));

  s.on("b", fn);
  s.on(7, fn);
  s.on("1", fn);
  console.log(
    "order",
    s
      .eventNames()
      .filter((name) => name !== "newListener" && name !== "removeListener")
      .map(String)
      .join(","),
  );
  const sym = Symbol("sym");
  s.on(sym, fn);
  console.log("symbol", s.listenerCount(sym));
  s.on("undefined", fn);
  s.removeAllListeners(undefined);
  console.log(
    "undefined only",
    s.eventNames().map(String).filter((name) => name === "undefined").length,
    s.listenerCount("b"),
  );
  s.removeAllListeners();
  console.log("wiped", s.eventNames().length);

  let calls = 0;
  s.once("raw", () => calls++);
  const raw = s.rawListeners("raw")[0];
  s.off("raw", raw);
  console.log("raw off", s.listenerCount("raw"), String(raw()));
  console.log("raw twice", String(raw()), calls);
  next();
}

function bindGetters(s, next) {
  const seen = [];
  const options = {
    get port() {
      seen.push(s.listenerCount("listening"));
      return 0;
    },
    address: "127.0.0.1",
  };
  s.bind(options, () => {
    seen.push(s.listenerCount("listening"));
    console.log("pair", seen.join(","));
    next();
  });
}

function bindFailure(s, next) {
  s.bind({ port: 0, address: "not-an-ip" }, () => console.log("never runs"));
  console.log("pair installed", s.listenerCount("listening"));
  s.on("error", (err) => {
    console.log(
      "bind failed",
      err.code === "EAI_AGAIN" || err.code === "ENOTFOUND" ? "DNS_FAIL" : err.code || err.message,
    );
    console.log("pair dropped", s.listenerCount("listening"));
    next();
  });
}

function readd(s, next) {
  const heard = { listening: 0, close: 0 };
  const onListening = () => heard.listening++;
  const onClose = () => heard.close++;
  s.on("listening", onListening);
  s.off("listening", onListening);
  s.on("listening", onListening);
  s.on("close", onClose);
  s.off("close", onClose);
  s.on("close", onClose);
  s.on("close", () => {
    setTimeout(() => {
      console.log("dispatch counts", heard.listening, heard.close);
      next();
    }, 10);
  });
  s.bind(0, "127.0.0.1", () => s.close());
}

function nestedBind(s, next) {
  s.bind(
    {
      get port() {
        try {
          s.bind(0);
        } catch (err) {
          console.log("nested bind", err.code);
        }
        return 0;
      },
      address: "127.0.0.1",
    },
    () => next(),
  );
}

function retryAfterLookupError(s, next) {
  const slow = dgram.createSocket({
    type: "udp4",
    lookup: (...args) => {
      const callback = args[args.length - 1];
      if (String(args[0]).includes("example")) {
        setTimeout(() => callback(new Error("lookup failed")), 5);
      } else {
        callback(null, "127.0.0.1", 4);
      }
    },
  });
  slow.bind(0, "example.test");
  slow.on("error", (err) => {
    console.log("lookup error", err.message);
    slow.bind(0, "127.0.0.1", () => {
      console.log("lookup retried", typeof slow.address().port);
      slow.close();
      next();
    });
  });
}

function retryFromTypedErrorListener(next) {
  const socket = dgram.createSocket("udp4");
  const blocker = dgram.createSocket("udp4");
  blocker.bind(0, "127.0.0.1", () => {
    const port = blocker.address().port;
    socket.on("error", (err) => {
      console.log("typed error", err.code);
      retryFromDyn(socket, port, () => {
        blocker.close();
        next();
      });
    });
    bindOccupied(socket, port);
  });
}

function bindOccupied(s, port) {
  s.bind(port, "127.0.0.1");
}

function retryFromDyn(s, port, done) {
  try {
    s.bind(0, "127.0.0.1", () => {
      console.log("typed listener retried", typeof s.address().port);
      s.close(() => done());
    });
  } catch (err) {
    console.log("typed listener retry threw", err.code);
    done();
  }
}

function canceledBindCallback(s, next) {
  s.bind({ port: 0, address: "127.0.0.1" }, () => console.log("never"));
  s.removeAllListeners("listening");
  console.log("canceled", s.listenerCount("listening"));
  s.close();
  next();
}

function typedOptionsRecord(s, next) {
  const options = { port: 0, address: "127.0.0.1" };
  s.bind(options, () => {
    console.log("typed options", s.address().address, typeof s.address().port);
    next();
  });
}

function proxyOptions(s, next) {
  const options = new Proxy({ port: 0, address: "127.0.0.1" }, {});
  s.bind(options, () => {
    console.log("proxy options", s.address().address, typeof s.address().port);
    next();
  });
}

function removeTypedListener(s, next) {
  const typed = dgram.createSocket("udp4");
  let fired = 0;
  typed.on("close", () => fired++);
  typed.bind(0, "127.0.0.1", () => {
    removeThroughDyn(
      typed,
      () => fired,
      () => {
        typed.close();
        next();
      },
    );
  });
}

function removeThroughDyn(t, fired, done) {
  t.removeAllListeners("close");
  t.on("close", () => console.log("typed removed", fired()));
  setTimeout(done, 20);
}

function throwingRemoveListener(s, next) {
  s.on("removeListener", () => {
    throw new Error("meta");
  });
  s.on("close", () => console.log("never"));
  try {
    s.removeAllListeners("close");
  } catch (err) {
    console.log("meta threw", err.message);
  }
  s.removeAllListeners();
  next();
}

function wrapperProbe(sock, done) {
  let calls = 0;
  sock.once("never", () => calls++);
  const raw = sock.rawListeners("never")[0];
  sock.bind(0, "127.0.0.1", () => {
    sock.close();
    setTimeout(() => {
      console.log("saved wrapper", String(raw()), calls);
      done();
    }, 20);
  });
}

function savedWrapperAfterClose(next) {
  let holder;
  holder = dgram.createSocket("udp4");
  wrapperProbe(holder, next);
  holder = null;
}

function retryAfterAddressInUse(s, next) {
  const blocker = dgram.createSocket("udp4");
  blocker.bind(0, "127.0.0.1", () => {
    s.bind(blocker.address().port, "127.0.0.1");
    s.on("error", (err) => {
      console.log("callback-free bind", err.code);
      blocker.close();
      s.bind(0, "127.0.0.1", () => {
        console.log("retried", typeof s.address().port);
        next();
      });
    });
  });
}

function closePendingBind(s, next) {
  s.bind({ port: 0, address: "127.0.0.1" }, () => console.log("never"));
  s.close();
  next();
}

function abandoned(s, next) {
  try {
    s.bind(
      {
        get port() {
          throw new Error("getter");
        },
      },
      () => console.log("never"),
    );
  } catch (err) {
    console.log("getter threw", err.message);
  }
  next();
}

function closedWhileBinding(s, next) {
  s.bind({ port: 0, address: "127.0.0.1" }, () => console.log("never"));
  next();
}

function connectCallback(s, next) {
  s.bind(0, "127.0.0.1", () => {
    try {
      s.connect(9, "127.0.0.1", "nope");
    } catch (err) {
      console.log("connect callback", err.code, err.message);
    }
    next();
  });
}

const steps = [
  (s, next) => s.bind({ port: 0, address: "127.0.0.1", exclusive: true }, () => members(s, next)),
  (s, next) => s.bind(0, "127.0.0.1", () => registry(s, next)),
  bindGetters,
  bindFailure,
  readd,
  nestedBind,
  canceledBindCallback,
  retryAfterAddressInUse,
  typedOptionsRecord,
  proxyOptions,
  throwingRemoveListener,
  removeTypedListener,
  (s, next) => retryFromTypedErrorListener(next),
  closePendingBind,
  abandoned,
  closedWhileBinding,
  connectCallback,
  (s, next) => savedWrapperAfterClose(next),
  (s, next) => retryAfterLookupError(s, next),
];

let step = 0;
const runNext = () => {
  if (step >= steps.length) return;
  const socket = dgram.createSocket("udp4");
  steps[step++](socket, () => {
    setTimeout(() => {
      try {
        socket.close(() => runNext());
      } catch {
        runNext();
      }
    }, 15);
  });
};

runNext();
