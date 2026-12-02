// Gateway tools (#164): every built-in tool, available to every model through the shared tool runner.
import { askUserTool, showCardTool } from "./ask.ts";
import { delegateTool } from "./delegate.ts";
import { editFileTool, listFilesTool, readFileTool, searchFilesTool, writeFileTool } from "./files.ts";
import { peerTools } from "./hand_off.ts";
import { libraryTools } from "./library.ts";
import { localTools } from "./local.ts";
import { memoryTools } from "./memory.ts";
import { routineTools } from "./routines.ts";
import { requestSecretTool } from "./secrets.ts";
import { shellTool } from "./shell.ts";
import { skillTools } from "./skills.ts";
import { taskTools } from "./tasks.ts";
import type { Tool } from "./types.ts";

export * from "./ask.ts";
export * from "./connectors.ts";
export * from "./delegate.ts";
export * from "./files.ts";
export * from "./hand_off.ts";
export * from "./library.ts";
export * from "./local.ts";
export * from "./memory.ts";
export * from "./routines.ts";
export * from "./secrets.ts";
export * from "./shell.ts";
export * from "./skills.ts";
export * from "./tasks.ts";
export * from "./types.ts";
export * from "./vault.ts";

export function defaultTools(): Tool[] {
  return [
    ...localTools,
    ...peerTools,
    ...taskTools,
    ...routineTools,
    ...libraryTools,
    ...memoryTools,
    ...skillTools,
    readFileTool,
    listFilesTool,
    searchFilesTool,
    writeFileTool,
    editFileTool,
    shellTool(),
    askUserTool,
    showCardTool,
    requestSecretTool,
    delegateTool,
  ];
}
