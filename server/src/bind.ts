// Where the gateway may listen: loopback always, anywhere else only behind a token (agents run commands here).
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Why the gateway mustn't listen on `host`, or undefined when it may. */
export function checkBind(host: string, token: string | undefined): string | undefined {
  if (LOOPBACK.has(host)) return undefined;
  if (token) return undefined;
  return `GATEWAY_HOST=${host} reaches beyond this computer: set GATEWAY_TOKEN too, or use 127.0.0.1.`;
}
