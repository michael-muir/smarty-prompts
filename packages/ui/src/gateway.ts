// Renderer-side gateway calls: unwraps main's result objects into values, or throws a GatewayCallError.

import type { CallName, Calls } from "../../contracts/src/gateway-calls.ts";
import { platform } from "./platform.ts";

export class GatewayCallError extends Error {
  /** The gateway's HTTP status, or 0 when the gateway wasn't reached. */
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function call<K extends CallName>(name: K, ...args: Calls[K]["args"]): Promise<Calls[K]["result"]> {
  const result = await platform().gateway.call(name, ...args);
  if (!result.ok) throw new GatewayCallError(result.error.message, result.error.status);
  return result.value;
}

/** A call that stops when `signal` fires, where the shell can stop one; elsewhere its answer is just dropped. */
export async function callWithSignal<K extends CallName>(
  signal: AbortSignal,
  name: K,
  ...args: Calls[K]["args"]
): Promise<Calls[K]["result"]> {
  const port = platform().gateway;
  const result = port.callAbortable ? await port.callAbortable(signal, name, ...args) : await port.call(name, ...args);
  if (!result.ok) throw new GatewayCallError(result.error.message, result.error.status);
  return result.value;
}
