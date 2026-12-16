// The push notifier (#177): sends one event to every registered device whose kind is on. Fire-and-forget: a push
// never delays or fails a run, and a target the service calls gone is dropped.
import type { PushKind, PushPayload, PushSender } from "./types.ts";

export interface PushRegistrations {
  pushTargets(): { deviceId: string; kind: PushKind; target: string; accountId?: string | undefined }[];
  clearPush(deviceId: string): void;
}

export class PushNotifier {
  private readonly senders: Map<PushKind, PushSender>;
  private readonly registrations: PushRegistrations;
  private readonly inFlight = new Set<Promise<void>>();
  /** On a team (#285), whether a device's person may hear about a bot; everyone in local mode. */
  private readonly reaches: (accountId: string | undefined, botId: string) => boolean;

  constructor(
    registrations: PushRegistrations,
    senders: readonly PushSender[],
    reaches: (accountId: string | undefined, botId: string) => boolean = () => true,
  ) {
    this.registrations = registrations;
    this.senders = new Map(senders.map((s) => [s.kind, s]));
    this.reaches = reaches;
  }

  /** Starts sending; returns at once. With `accountId`, only that person's devices hear it (#399). */
  notify(payload: PushPayload, accountId?: string): void {
    const work = this.sendAll(payload, accountId).catch((err: unknown) => {
      console.error("push notification failed", err instanceof Error ? err.message : err);
    });
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  /** Waits for every send under way (tests, and a clean shutdown). */
  async settled(): Promise<void> {
    await Promise.all([...this.inFlight]);
  }

  private async sendAll(payload: PushPayload, accountId: string | undefined): Promise<void> {
    let targets: ReturnType<PushRegistrations["pushTargets"]>;
    try {
      targets = this.registrations.pushTargets();
    } catch (err) {
      console.error("couldn't read push registrations", err instanceof Error ? err.message : err);
      return;
    }
    await Promise.all(
      targets
        .filter(
          (t) => (accountId === undefined || t.accountId === accountId) && this.reaches(t.accountId, payload.botId),
        )
        .map(async (t) => {
          const sender = this.senders.get(t.kind);
          try {
            if (!sender?.enabled()) return;
            const r = await sender.send(t.target, payload, AbortSignal.timeout(15_000));
            if (r.ok) return;
            // The target itself is never logged: it's an address for this person's device.
            if (r.gone) this.registrations.clearPush(t.deviceId);
            else console.warn(`push via ${t.kind} failed: ${r.error}`);
          } catch (err) {
            console.warn(`push via ${t.kind} failed`, err instanceof Error ? err.message : err);
          }
        }),
    );
  }
}
