import { inputSchema } from "../local/tools.ts";
import { PEER_TOOLS } from "../peers/tools.ts";
import { ROOM_TOOLS } from "../rooms/tools.ts";
import type { RoomAccess } from "../types.ts";
import { noApproval, type Tool } from "./types.ts";

/**
 * The tools for the user's other bots (#131). Read-only to the loop: they change nothing here, and a bot that gets a
 * message asks the user itself before anything that needs approval.
 */
export const peerTools: Tool[] = PEER_TOOLS.map((def) => ({
  spec: { name: def.name, description: def.description(undefined), inputSchema: inputSchema(def) },
  approval: "none",
  available: (run) => run.peers === true,
  summarize: (input) => def.summary(input),
  async run(input, ctx) {
    const r = await def.call(
      input,
      { ...(ctx.peers ? { peers: ctx.peers } : {}), requestApproval: noApproval },
      ctx.signal,
    );
    return { ok: r.ok, output: r.text };
  },
}));

/** The group chat tool (#37): handing off asks nobody, it only queues another bot's turn. */
export function roomTools(access: RoomAccess): Tool[] {
  return ROOM_TOOLS.map((def) => ({
    spec: { name: def.name, description: def.description(undefined), inputSchema: inputSchema(def) },
    approval: "none",
    summarize: (input) => def.summary(input),
    async run(input, ctx) {
      const r = await def.call(input, { room: access, requestApproval: noApproval }, ctx.signal);
      return { ok: r.ok, output: r.text };
    },
  }));
}
