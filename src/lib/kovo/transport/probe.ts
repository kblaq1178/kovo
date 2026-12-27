import net from "node:net";

/**
 * Checks that a SOCKS5 server is listening: TCP connect, then the SOCKS5 greeting
 * offering "no authentication". Reachable only if it answers 0x05 0x00.
 * Sends nothing to any destination.
 */
export function probeSocks5(host: string, port: number, timeoutMs = 2500): Promise<{ reachable: boolean; error?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const sock = net.connect({ host, port });
    const finish = (r: { reachable: boolean; error?: string }) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(r);
    };
    sock.setTimeout(timeoutMs, () => finish({ reachable: false, error: `timeout after ${timeoutMs} ms` }));
    sock.once("error", (e) => finish({ reachable: false, error: (e as NodeJS.ErrnoException).code ?? e.message }));
    sock.once("connect", () => sock.write(Buffer.from([0x05, 0x01, 0x00])));
    sock.once("data", (d) => {
      if (d.length >= 2 && d[0] === 0x05 && d[1] === 0x00) finish({ reachable: true });
      else finish({ reachable: false, error: "not a SOCKS5 server (unexpected greeting reply)" });
    });
  });
}
