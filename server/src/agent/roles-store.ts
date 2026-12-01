// Account-level model roles and approval mode (#165), in <dataDir>/model-roles.json, plus input validation.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ApprovalMode, isProviderId, type ModelRef, type ModelRoles } from "../types.ts";

export interface AccountRoles {
  roles: Partial<ModelRoles>;
  approvals: ApprovalMode;
}

const THINKING = ["off", "low", "medium", "high"] as const;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseRef(v: unknown, where: string): ModelRef | string {
  if (!isRecord(v)) return `${where} must be {provider, model}.`;
  if (!isProviderId(v.provider)) return `${where}: unknown provider "${String(v.provider)}".`;
  if (typeof v.model !== "string" || !v.model.trim() || v.model.length > 200) return `${where}: model must be a name.`;
  if (v.thinking !== undefined && !THINKING.some((t) => t === v.thinking)) {
    return `${where}: thinking must be off, low, medium or high.`;
  }
  const thinking = THINKING.find((t) => t === v.thinking);
  return { provider: v.provider, model: v.model.trim(), ...(thinking ? { thinking } : {}) };
}

function parseRefs(v: unknown, where: string): ModelRef[] | string {
  if (!Array.isArray(v) || v.length > 8) return `${where} must be a list of up to 8 models.`;
  const out: ModelRef[] = [];
  for (const [i, item] of v.entries()) {
    const r = parseRef(item, `${where}[${i}]`);
    if (typeof r === "string") return r;
    out.push(r);
  }
  return out;
}

/** Reads roles from untrusted input, or says what is wrong. Empty lists and nulls clear a role. */
export function parseRoles(v: unknown): Partial<ModelRoles> | string {
  if (!isRecord(v)) return "roles must be an object.";
  const out: Partial<ModelRoles> = {};
  if (v.main !== undefined && v.main !== null) {
    const main = parseRefs(v.main, "main");
    if (typeof main === "string") return main;
    if (main.length) out.main = main;
  }
  if (v.approval !== undefined && v.approval !== null) {
    const approval = parseRef(v.approval, "approval");
    if (typeof approval === "string") return approval;
    out.approval = approval;
  }
  if (v.computerUse !== undefined && v.computerUse !== null) {
    const cu = parseRefs(v.computerUse, "computerUse");
    if (typeof cu === "string") return cu;
    if (cu.length) out.computerUse = cu;
  }
  return out;
}

export const isApprovalMode = (v: unknown): v is ApprovalMode => v === "ask" || v === "automatic";

export class RolesStore {
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = join(dataDir, "model-roles.json");
  }

  get(): AccountRoles {
    if (!existsSync(this.file)) return { roles: {}, approvals: "ask" };
    try {
      const raw: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      const roles = isRecord(raw) ? parseRoles(raw.roles ?? {}) : "bad file";
      return {
        roles: typeof roles === "string" ? {} : roles,
        approvals: isRecord(raw) && isApprovalMode(raw.approvals) ? raw.approvals : "ask",
      };
    } catch (err) {
      console.error("couldn't read model-roles.json; using no account roles", err);
      return { roles: {}, approvals: "ask" };
    }
  }

  set(next: AccountRoles): void {
    // Write then rename, so a crash mid-write never leaves a broken file.
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2));
    renameSync(tmp, this.file);
  }
}
