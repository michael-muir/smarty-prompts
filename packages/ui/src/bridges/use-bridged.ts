// Where a bot is bridged (issue 326), for its chat header: the apps whose chats are linked to it.
import { useEffect, useState } from "react";
import { call } from "../gateway.ts";
import { bridgedApps } from "./bridge-view.ts";

/** Asked once per bot; a gateway without bridges (or a failed read) shows nothing, and the read is logged. */
export function useBridgedApps(botId: string): string[] {
  const [apps, setApps] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    setApps([]);
    call("listBridges").then(
      (bridges) => {
        if (live) setApps(bridgedApps(bridges, botId));
      },
      (err: unknown) => console.warn("Couldn't read the bridges for the chat header:", err),
    );
    return () => {
      live = false;
    };
  }, [botId]);
  return apps;
}
