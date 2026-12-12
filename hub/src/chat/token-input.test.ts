import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { line } from "../text/catalog.ts";

for (const ending of ["enter", "interrupt"] as const) {
  test(`[X27][IH07] the bot token typed at the real CLI reader is hidden, and echo is back after ${ending}`, async () => {
    const root = mkdtempSync("/tmp/day-servers-token-");
    const script = join(root, "reader.ts");
    const secret = "invented-discord-bot-token";
    writeFileSync(script, `
      import { strict as assert } from "node:assert";
      import { stdinAnswers } from ${JSON.stringify(join(import.meta.dir, "../cli.ts"))};
      import { line } from ${JSON.stringify(join(import.meta.dir, "../text/catalog.ts"))};
      const stop = new AbortController();
      process.on("SIGINT", () => stop.abort());
      process.on("SIGTERM", () => stop.abort());
      const answer = stdinAnswers();
      assert.equal(await answer(line("installAsk")), "main");
      const value = await answer(line("installToken", { app: "Discord" }), { secret: true, signal: stop.signal });
      assert.equal(value, ${JSON.stringify(ending === "enter" ? secret : null)});
      assert.equal(process.stdin.isRaw, false);
      assert.equal(stop.signal.aborted, ${ending === "interrupt"});
      assert.equal(await answer(line("installMainAddress")), "next-answer");
      process.exit(0);
    `);
    // A real controlling terminal: assert the kernel's ECHO flag as well as everything shown on screen.
    const python = `
import os, pty, select, signal, sys, termios, time, json
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:3])
transcript = b""
def until(prompt):
    global transcript
    deadline = time.monotonic() + 8
    while prompt.encode() not in transcript:
        remaining = deadline - time.monotonic()
        assert remaining > 0 and select.select([fd], [], [], remaining)[0], "terminal prompt timed out: " + transcript.decode()
        transcript += os.read(fd, 4096)
def echo():
    return bool(termios.tcgetattr(fd)[3] & termios.ECHO)
try:
    until(sys.argv[3])
    assert echo(), "ordinary answer has no echo"
    os.write(fd, b"main\\n")
    until(sys.argv[4])
    assert not echo(), "secret answer has echo"
    ending = sys.argv[6]
    if ending == "enter":
        os.write(fd, (sys.argv[7] + "x").encode())
        time.sleep(0.02)
        os.write(fd, b"\\x7f")
        time.sleep(0.02)
        os.write(fd, b"\\r")
    elif ending == "empty":
        os.write(fd, b"\\r")
    elif ending == "eof":
        os.write(fd, b"\\x04")
    elif ending == "interrupt":
        os.write(fd, (sys.argv[7] + "\\x03").encode())
    else:
        os.write(fd, sys.argv[7].encode())
        os.kill(pid, signal.SIGTERM)
    until(sys.argv[5])
    assert echo(), "terminal echo was not restored"
    os.write(fd, b"next-answer\\n")
    while select.select([fd], [], [], 8)[0]:
        try:
            data = os.read(fd, 4096)
            if not data: break
            transcript += data
        except OSError:
            break
    else:
        raise AssertionError("reader did not exit")
    _, status = os.waitpid(pid, 0)
    pid = None
    assert os.waitstatus_to_exitcode(status) == 0, transcript.decode()
    print(json.dumps(transcript.decode()))
finally:
    if pid is not None:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
    os.close(fd)
`;
    try {
      const p = Bun.spawn(["/usr/bin/python3", "-c", python, process.execPath, script,
        line("installAsk"), line("installToken", { app: "Discord" }), line("installMainAddress"), ending, secret], {
        cwd: root, env: { HOME: root, PATH: "/usr/bin:/bin", TERM: "xterm", IMPRNT_HUB_FAKES: "1", IMPRNT_HUB_TEST_PORT: process.env.IMPRNT_HUB_TEST_PORT! },
        stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      expect(code, err).toBe(0);
      expect(err).toBe("");
      const transcript = JSON.parse(out);
      expect(transcript).not.toContain(secret);
      expect(transcript).toContain("main\r\n");
      expect(transcript).toContain("next-answer\r\n");
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}
