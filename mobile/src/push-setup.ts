// Push on the phone, wired to the native side (issue 177): our UnifiedPush plugin on Android, and Capacitor's push
// plugin for APNs or FCM when the gateway has them configured.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { chooseKind, type PushKind, PushRegistration, type PushSettings, type PushStatus, pushStatus } from "./push.ts";

interface UnifiedPushPlugin {
  register(): Promise<{ distributor: boolean }>;
  endpoint(): Promise<{ url?: string | null }>;
  unregister(): Promise<void>;
  addListener(event: "endpoint", listener: (e: { url: string }) => void): Promise<{ remove(): Promise<void> }>;
}

const UnifiedPush = registerPlugin<UnifiedPushPlugin>("UnifiedPush");

type Gateway = { url: string; token: string };

async function request(g: Gateway, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${g.url}/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${g.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function settings(g: Gateway): Promise<PushSettings | undefined> {
  try {
    const res = await request(g, "GET", "/push/settings");
    return res.ok ? ((await res.json()) as PushSettings) : undefined;
  } catch (err) {
    console.warn("Couldn't read the gateway's push settings", err);
    return undefined;
  }
}

/** Sets up push for this paired phone; resolves with what Settings should say. Never throws. */
export async function setUpPush(g: Gateway): Promise<PushStatus> {
  const os = Capacitor.getPlatform();
  const platform = os === "ios" || os === "android" ? os : "other";
  const registration = new PushRegistration(async (kind: PushKind, target: string) => {
    const res = await request(g, "PUT", "/devices/current/push", { kind, target });
    if (!res.ok) throw new Error(`The gateway said ${res.status} to the push registration.`);
  });
  const keep = (kind: PushKind, target: string | null | undefined) =>
    registration.set(kind, target).catch((err: unknown) => console.warn("Push registration failed", err));
  try {
    let distributor = false;
    if (platform === "android") {
      await UnifiedPush.addListener("endpoint", ({ url }) => void keep("ntfy", url));
      distributor = (await UnifiedPush.register()).distributor;
      if (distributor) await keep("ntfy", (await UnifiedPush.endpoint()).url);
    }
    const kind = chooseKind(platform, distributor, distributor ? undefined : await settings(g));
    if (kind === "apns" || kind === "fcm") {
      await PushNotifications.addListener("registration", ({ value }) => void keep(kind, value));
      const asked = await PushNotifications.requestPermissions();
      if (asked.receive === "granted") await PushNotifications.register();
    }
    return pushStatus(platform, kind);
  } catch (err) {
    console.warn("Push isn't set up on this phone", err);
    return "off";
  }
}
