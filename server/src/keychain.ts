// The OS keychain entry for a service and account. On Linux it must be the Secret Service (#118): the keyring library
// otherwise falls back to the kernel's keyring, which lives in memory only, so saved keys would be gone after a
// reboot. Without a Secret Service this throws, and the gateway keeps keys in its encrypted file instead.
import { Entry } from "@napi-rs/keyring";

export const keychainEntry = (service: string, account: string): Entry =>
  new Entry(service, account, { linux: { store: "secret-service" } });
