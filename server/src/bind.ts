// Where the gateway may listen: loopback always, anywhere else only behind a token or an account (agents run commands
// here).
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Why the gateway mustn't listen on `host`, or undefined when it may. */
export function checkBind(host: string, token: string | undefined, hasAccount = false): string | undefined {
  if (LOOPBACK.has(host)) return undefined;
  if (token || hasAccount) return undefined;
  return `GATEWAY_HOST=${host} reaches beyond this computer: set GATEWAY_TOKEN or make an account first, or use 127.0.0.1.`;
}

/** Plain HTTP beyond loopback: allowed, but it should sit behind HTTPS (a reverse proxy). */
export function httpWarning(host: string, publicUrl: string | undefined): string | undefined {
  if (LOOPBACK.has(host)) return undefined;
  if (publicUrl?.startsWith("https://")) return undefined;
  return "The gateway is reachable beyond this computer over plain HTTP. Put it behind HTTPS and set GATEWAY_PUBLIC_URL.";
}
