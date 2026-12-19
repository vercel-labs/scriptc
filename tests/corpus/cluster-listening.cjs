const cluster = require("node:cluster");
const net = require("node:net");
const dgram = require("node:dgram");

if (cluster.isPrimary) {
  const worker = cluster.fork();
  let expected = 0;
  let events = 0;
  const show = (label, address) => {
    events++;
    console.log(
      label,
      JSON.stringify(address.addressType),
      address.address,
      address.port === expected,
      String(address.fd),
      Object.keys(address).join(","),
    );
  };
  cluster.on("listening", (w, address) => show(`cluster ${w.id} ${w.state}`, address));
  worker.on("listening", (address) => show("worker", address));
  worker.on("message", (report) => {
    expected = report.port;
    console.log("report", report.step, report.port > 0, report.state);
  });
  worker.on("exit", () => {
    console.log("events", events, "workers", Object.keys(cluster.workers).length);
    process.exit(0);
  });
} else {
  const step = (fn) => setTimeout(fn, 200);
  const tell = (stepName, port) =>
    cluster.worker.send({ step: stepName, port, state: cluster.worker.state });
  const explicit = net.createServer((socket) => socket.end());
  explicit.listen(0, "127.0.0.1", () => {
    tell("tcp", explicit.address().port);
    step(() => {
      explicit.close(() => {
        const any = net.createServer((socket) => socket.end());
        any.listen(0, () => {
          tell("any", any.address().port);
          step(() => {
            any.close(() => {
              const udp = dgram.createSocket("udp4");
              udp.bind(0, "127.0.0.1", () => {
                let rejected = "none";
                try {
                  udp.bind({ port: 0, exclusive: true }, () => undefined);
                } catch (error) {
                  rejected = error.code;
                }
                tell(`udp ${rejected}`, udp.address().port);
                step(() => {
                  udp.close(() => {
                    const closed = net.createServer((socket) => socket.end());
                    closed.listen(0, () => {
                      closed.close();
                      tell("closed", closed.address() ? closed.address().port : 1);
                      step(() => {
                        const exclusive = net.createServer((socket) => socket.end());
                        exclusive.listen({ port: 0, exclusive: true }, () => {
                          tell("exclusive", exclusive.address().port);
                          step(() => {
                            exclusive.close(() => {
                              const owned = dgram.createSocket("udp4");
                              owned.bind({ port: 0, exclusive: true, address: "127.0.0.1" }, () => {
                                tell("udp exclusive", owned.address().port);
                                step(() => {
                                  owned.close(() => {
                                    let sendLocal = 0;
                                    let connectLocal = 0;
                                    const quiet = dgram.createSocket("udp4");
                                    quiet.on("listening", () => {
                                      sendLocal++;
                                    });
                                    quiet.send("x", 9, "127.0.0.1", () => {
                                      step(() => {
                                        quiet.close(() => {
                                          const dialer = dgram.createSocket("udp4");
                                          dialer.on("listening", () => {
                                            connectLocal++;
                                          });
                                          dialer.connect(9, "127.0.0.1", () => {
                                            step(() => {
                                              dialer.close(() => {
                                                tell(`implicit ${sendLocal} ${connectLocal}`, 1);
                                                step(() => {
                                                  if (process.platform !== "linux") process.exit(0);
                                                  const reused = net.createServer((socket) => socket.end());
                                                  reused.listen({ port: 0, reusePort: true }, () => {
                                                    tell("reuse", reused.address().port);
                                                    step(() => {
                                                      reused.close(() => {
                                                        const shared = dgram.createSocket({ type: "udp4", reusePort: true });
                                                        shared.bind({ port: 0, address: "127.0.0.1" }, () => {
                                                          tell("udp reuse", shared.address().port);
                                                          step(() => shared.close(() => process.exit(0)));
                                                        });
                                                      });
                                                    });
                                                  });
                                                });
                                              });
                                            });
                                          });
                                        });
                                      });
                                    });
                                  });
                                });
                              });
                            });
                          });
                        });
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });
    });
  });
}
