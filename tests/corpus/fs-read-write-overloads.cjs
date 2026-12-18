// fs.read and fs.write, every documented overload: the positional buffer
// form, the options form without a buffer (which allocates its own, of the
// default size, so `length` bounds the read instead), the buffer-with-options
// form, and the string form whose null position writes at the descriptor's
// current offset.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const dir = fs.mkdtempSync(join(tmpdir(), "scr-rw-overloads-"));
const rf = join(dir, "r.txt");
fs.writeFileSync(rf, "0123456789");
const log = [];
const head = (b) => JSON.stringify(b.subarray(0, 8).toString());
const rfd = fs.openSync(rf, "r");
fs.read(rfd, Buffer.alloc(5), 0, 5, 0, (e, n, b) => {
  log.push(`a ${e === null} ${n} ${head(b)}`);
  fs.read(rfd, { offset: 0, length: 5, position: 5 }, (e2, n2, b2) => {
    log.push(`b ${e2 === null} ${n2} ${b2.length === 16384} ${head(b2)}`);
    fs.read(rfd, Buffer.alloc(4), { position: 2 }, (e3, n3, b3) => {
      log.push(`c ${e3 === null} ${n3} ${b3.length} ${head(b3)}`);
      fs.closeSync(rfd);
      const wf = join(dir, "w.txt");
      const wfd = fs.openSync(wf, "w");
      fs.write(wfd, Buffer.from("abc"), 0, 3, 0, (e4, n4) => {
        log.push(`d ${e4 === null} ${n4}`);
        fs.write(wfd, Buffer.from("de"), { position: 3 }, (e5, n5) => {
          log.push(`e ${e5 === null} ${n5}`);
          fs.write(wfd, "fg", null, "utf8", (e6, n6, s6) => {
            log.push(`f ${e6 === null} ${n6} ${JSON.stringify(s6)}`);
            fs.closeSync(wfd);
            log.push(`g ${JSON.stringify(fs.readFileSync(wf, "utf8"))}`);
            for (const l of log) console.log(l);
            fs.rmSync(dir, { recursive: true, force: true });
          });
        });
      });
    });
  });
});
