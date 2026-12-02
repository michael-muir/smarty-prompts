// Whether a bot can be taught a task here (issue 264): the shell records the screen and the gateway answers teachInfo.
// Undefined while unknown or not available, so the + button stays hidden, as voice does.
import { useEffect, useState } from "react";
import type { TeachInfo } from "../../../contracts/src/index.ts";
import { call, GatewayCallError } from "../gateway.ts";
import { platform } from "../platform.ts";

/** A teachInfo answer, checked: an older gateway (or none) answers something else. */
export function isTeachInfo(v: unknown): v is TeachInfo {
  if (typeof v !== "object" || v === null || !("model" in v)) return false;
  if (typeof v.model === "string") return true;
  return v.model === null && "reason" in v && typeof v.reason === "string";
}

/** Asks the gateway which model would see the frames. Rejects when teaching isn't available. */
export async function teachInfo(botId: string): Promise<TeachInfo> {
  const info: unknown = await call("teachInfo", botId);
  if (!isTeachInfo(info)) throw new Error("Teaching tasks isn't available here.");
  return info;
}

export function useTeachAvailable(botId: string): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    setAvailable(false);
    if (!platform().recordScreen) return;
    let live = true;
    teachInfo(botId).then(
      () => live && setAvailable(true),
      // A gateway without teaching: the + button stays hidden. Anything else is worth a line in the log.
      (err: unknown) => {
        if (!(err instanceof GatewayCallError && err.status === 404)) {
          console.warn(`Teach a task isn't available for ${botId}:`, err);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [botId]);
  return available;
}
