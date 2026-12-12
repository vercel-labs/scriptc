"""Run a command with stdin, stdout and stderr on one PTY and report every
byte it wrote, base64-encoded, with its exit code."""
import base64, json, os, pty, select, subprocess, sys

master, slave = pty.openpty()
proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
data = bytearray()
while True:
    ready = select.select([master], [], [], 10)[0]
    if not ready:
        break
    try:
        chunk = os.read(master, 65536)
    except OSError:
        break
    if not chunk:
        break
    data.extend(chunk)
proc.wait(timeout=10)
os.close(master)
print(json.dumps({"out": base64.b64encode(bytes(data)).decode(), "code": proc.returncode}))
