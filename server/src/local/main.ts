// Starts the local executor's helper (#30) for the app, which supervises it: the gateway's address and token and the
// data folder come in the environment, and leases come over the IPC channel. No lease for a while, or no channel at
// all, and the helper stops: it never runs on the user's computer unsupervised.
import { LocalHelper } from "./helper.ts";
import { isLocalAction } from "./rules.ts";

/** The app sends a lease every 5 s; three missed and the helper stops. */
export const LEASE_TIMEOUT_MS = Number(process.env.LOCAL_LEASE_TIMEOUT_MS) || 15_000;

const gatewayUrl = process.env.GATEWAY_URL;
const token = process.env.GATEWAY_TOKEN || undefined;
const dataDir = process.env.LOCAL_DATA_DIR;
// Commands the helper runs never see the token (childEnv strips it too). Nor the switch an installed app runs this
// with (#46): an Electron program the user's computer opens must start as itself, not as Node.
delete process.env.GATEWAY_TOKEN;
delete process.env.ELECTRON_RUN_AS_NODE;

if (!gatewayUrl || !dataDir || !process.send) {
  console.error("The local helper is started by the app: it needs GATEWAY_URL, LOCAL_DATA_DIR and an IPC channel.");
  process.exit(2);
}

const helper = new LocalHelper({ gatewayUrl, ...(token ? { token } : {}), dataDir });
let lease: ReturnType<typeof setTimeout> | undefined;
let ending = false;

const end = async (why: string) => {
  if (ending) return;
  ending = true;
  clearTimeout(lease);
  console.log(`[local] stopping: ${why}`);
  await helper.stop();
  process.exit(0);
};

const renew = () => {
  clearTimeout(lease);
  lease = setTimeout(() => void end("the app stopped renewing its lease"), LEASE_TIMEOUT_MS);
};

process.on("message", (msg: unknown) => {
  const type = (msg as { type?: unknown } | null)?.type;
  if (type === "lease") renew();
  else if (type === "shutdown") void end("the app asked");
  else if (type === "approved") {
    // The user allowed an action on a card (#31): good once, for that bot and action.
    const m = msg as { approval?: unknown; botId?: unknown; action?: unknown };
    if (typeof m.approval === "string" && m.approval && typeof m.botId === "string" && isLocalAction(m.action)) {
      helper.approve({ approval: m.approval, botId: m.botId, action: m.action });
    } else console.error("[local] ignored an approval in the wrong shape");
  }
});
process.on("disconnect", () => void end("the app went away"));
process.on("SIGTERM", () => void end("SIGTERM"));
process.on("SIGINT", () => void end("SIGINT"));

renew();
helper.start();
