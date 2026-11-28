// The live view's states (issue 107), apart from React and noVNC so they can be tested: what the panel card says, and
// how the view moves between waking, connecting, showing the desktop, asleep and failed.
import type { BotComputerStatus } from "../../../../../server/src/types.ts";

/** The card's line under "Bot's computer"; `undefined` while it's still being read. */
export function cardState(status: BotComputerStatus | undefined): string {
  if (!status) return "…";
  if (status.kind === "folder") return "Local folder";
  return status.state === "awake" ? "Awake" : status.state === "asleep" ? "Asleep" : "Not started";
}

/** Whether the gateway runs on this computer: a desktop's address (127.0.0.1) means this computer. */
export function gatewayIsLocal(url: string): boolean {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Whether the card opens the live view: only a container has a desktop. */
export const canOpen = (status: BotComputerStatus | undefined): boolean => status?.kind === "container";

export type ViewPhase =
  | { phase: "creating" }
  | { phase: "waking" }
  | { phase: "connecting" }
  | { phase: "settled" }
  | { phase: "asleep" }
  | { phase: "failed"; reason: string };

export type ViewEvent =
  | { type: "wake"; existed: boolean }
  | { type: "woken" }
  | { type: "connected" }
  | { type: "disconnected"; clean: boolean }
  | { type: "failed"; reason: string };

/** The next phase after an event. A disconnect while showing the desktop means the computer went to sleep. */
export function nextPhase(current: ViewPhase, event: ViewEvent): ViewPhase {
  switch (event.type) {
    case "wake":
      return event.existed ? { phase: "waking" } : { phase: "creating" };
    case "woken":
      return { phase: "connecting" };
    case "connected":
      return { phase: "settled" };
    case "disconnected":
      if (current.phase === "settled") return { phase: "asleep" };
      if (current.phase === "connecting") {
        return {
          phase: "failed",
          reason: event.clean ? "The desktop closed the connection." : "Couldn't reach the desktop.",
        };
      }
      return current;
    case "failed":
      return { phase: "failed", reason: event.reason };
  }
}

/** The words shown while the desktop isn't there yet; undefined when it is. */
export function phaseText(phase: ViewPhase): string | undefined {
  switch (phase.phase) {
    case "creating":
      return "Setting up the computer…";
    case "waking":
      return "Waking up…";
    case "connecting":
      return "Connecting…";
    case "asleep":
      return "The computer is asleep.";
    case "failed":
      return phase.reason;
    case "settled":
      return undefined;
  }
}
