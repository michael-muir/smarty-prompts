// Push on the phone (issue 177): which kind of push this phone uses, and keeping the gateway's registration current.
// UnifiedPush (a distributor app such as ntfy) by default on Android; APNs or FCM only when the gateway has them.

export type PushKind = "ntfy" | "apns" | "fcm";
export type PushStatus = "on" | "no-distributor" | "off";

export interface PushSettings {
  apns: { configured: boolean };
  fcm: { configured: boolean };
}

/** The kind to use: a distributor's endpoint first; APNs on iOS and FCM on Android only if the gateway can send. */
export function chooseKind(os: "ios" | "android" | "other", distributor: boolean, s: PushSettings | undefined) {
  if (os === "android" && distributor) return "ntfy";
  if (os === "ios" && s?.apns.configured) return "apns";
  if (os === "android" && s?.fcm.configured) return "fcm";
  return undefined;
}

/** What Settings says: on; no distributor to install (Android's default path); or off. */
export function pushStatus(os: "ios" | "android" | "other", kind: PushKind | undefined): PushStatus {
  if (kind) return "on";
  return os === "android" ? "no-distributor" : "off";
}

/** Registers a target with the gateway (PUT /devices/current/push), once per target. */
export class PushRegistration {
  private last: string | undefined;
  private readonly put: (kind: PushKind, target: string) => Promise<void>;

  constructor(put: (kind: PushKind, target: string) => Promise<void>) {
    this.put = put;
  }

  async set(kind: PushKind, target: string | null | undefined): Promise<void> {
    if (!target || `${kind}:${target}` === this.last) return;
    await this.put(kind, target);
    this.last = `${kind}:${target}`;
  }
}
