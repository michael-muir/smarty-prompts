// Push notifications (#177), against our own ntfy, APNs and FCM emulators: senders, the notifier, gateway events,
// registrations with devices, routes, and drift against the recorded answers.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AuthStore } from "../src/auth/store.ts";
import { BotRegistry } from "../src/bots.ts";
import { LocalFolderComputers } from "../src/computer.ts";
import { Gateway } from "../src/gateway.ts";
import { createHttpServer } from "../src/http.ts";
import { Credentials, MemoryKeyStore } from "../src/keys.ts";
import { apnsSender, parseApnsError } from "../src/push/apns.ts";
import { fcmSender, parseFcmError, parseSent, parseToken } from "../src/push/fcm.ts";
import { PushNotifier } from "../src/push/notifier.ts";
import { ntfySender, parseNtfy } from "../src/push/ntfy.ts";
import type { PushPayload } from "../src/push/types.ts";
import { MemorySecretStore } from "../src/secrets.ts";
import { TranscriptStore } from "../src/transcript.ts";
import type { AgentProvider, RunCallbacks, RunOutcome, RunRequest } from "../src/types.ts";
import { ApnsEmulator, FcmEmulator, NtfyEmulator, RECORDED } from "./emulators/push/server.ts";

const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = (k: { export(o: { type: "pkcs8" | "spki"; format: "pem" }): string | Buffer }, type: "pkcs8" | "spki") =>
  String(k.export({ type, format: "pem" }));
const APNS = { teamId: "TEAM123456", keyId: "KEY1234567", bundleId: "dev.smartyprompts.app" };
const DEVICE_TOKEN = "a".repeat(64);

const ntfy = new NtfyEmulator();
const apns = new ApnsEmulator({ publicKey: pem(ec.publicKey, "spki"), ...APNS });
const fcm = new FcmEmulator({
  publicKey: pem(rsa.publicKey, "spki"),
  clientEmail: "push@p.iam.gserviceaccount.com",
  project: "p",
});
let ntfyUrl = "";
let apnsUrl = "";
let fcmUrl = "";
const dirs: string[] = [];
before(async () => {
  ntfyUrl = await ntfy.start();
  apnsUrl = await apns.start();
  fcmUrl = await fcm.start();
});
after(async () => {
  await ntfy.stop();
  await apns.stop();
  await fcm.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const apnsCreds = () => JSON.stringify({ ...APNS, privateKey: pem(ec.privateKey, "pkcs8"), production: false });
const fcmCreds = () =>
  JSON.stringify({
    project_id: "p",
    client_email: "push@p.iam.gserviceaccount.com",
    private_key: pem(rsa.privateKey, "pkcs8"),
    token_uri: fcm.tokenUri,
  });
const payload: PushPayload = { event: "approval", botId: "nova", entryId: "e1" };
const signal = () => new AbortController().signal;

test("push: ntfy sends to a registered endpoint, ids only", async () => {
  const r = await ntfySender.send(`${ntfyUrl}/phone1`, payload, signal());
  assert.deepEqual(r, { ok: true });
  const got = ntfy.messages.at(-1);
  assert.equal(got?.topic, "phone1");
  assert.deepEqual(JSON.parse(got?.body ?? "{}"), payload);
  assert.equal(got?.priority, "high");
  assert.deepEqual(await ntfySender.send("http://example.com/x", payload, signal()), {
    ok: false,
    gone: true,
    error: "The push endpoint must use https (or http on this computer).",
  });
});

test("push: APNs and FCM are off without credentials", async () => {
  assert.equal(apnsSender({ credentials: () => undefined }).enabled(), false);
  assert.equal(fcmSender({ credentials: () => undefined }).enabled(), false);
  assert.equal(apnsSender({ credentials: () => '{"teamId":"x"}' }).enabled(), false);
});

test("push: APNs sends with a valid ES256 token", async () => {
  const sender = apnsSender({ credentials: apnsCreds, origin: apnsUrl });
  assert.equal(sender.enabled(), true);
  assert.deepEqual(await sender.send(DEVICE_TOKEN, payload, signal()), { ok: true });
  const got = apns.delivered.at(-1);
  assert.equal(got?.topic, APNS.bundleId);
  assert.deepEqual(got?.body, {
    aps: { alert: { "loc-key": "PUSH_APPROVAL" }, "mutable-content": 1, sound: "default" },
    event: "approval",
    botId: "nova",
    entryId: "e1",
  });
  const wrongKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const forged = apnsSender({
    credentials: () => JSON.stringify({ ...APNS, privateKey: pem(wrongKey.privateKey, "pkcs8") }),
    origin: apnsUrl,
  });
  const r = await forged.send(DEVICE_TOKEN, payload, signal());
  assert.equal(r.ok, false);
  assert.ok(!r.ok && !r.gone && r.error.includes("InvalidProviderToken"));
});

test("push: FCM gets a token and sends a data message", async () => {
  const sender = fcmSender({ credentials: fcmCreds, origin: fcmUrl });
  const before = fcm.tokensIssued;
  assert.deepEqual(await sender.send("fcm-token-1", payload, signal()), { ok: true });
  assert.deepEqual(await sender.send("fcm-token-1", { ...payload, entryId: "e2" }, signal()), { ok: true });
  assert.equal(fcm.tokensIssued - before, 1, "the access token is reused");
  assert.deepEqual(fcm.delivered.at(-1), {
    project: "p",
    message: {
      token: "fcm-token-1",
      data: { event: "approval", botId: "nova", entryId: "e2" },
      android: { priority: "high" },
    },
  });
});

function authStore() {
  const auth = new AuthStore(":memory:");
  const phone = auth.addDevice(undefined, "Phone", "android");
  const ipad = auth.addDevice(undefined, "iPad", "ios");
  const pixel = auth.addDevice(undefined, "Pixel", "android");
  return { auth, phone, ipad, pixel };
}

test("push: a gone endpoint or token removes the registration", async () => {
  const { auth, phone, ipad, pixel } = authStore();
  try {
    ntfy.gone.add("old-topic");
    apns.unregistered.add("b".repeat(64));
    fcm.unregistered.add("dead-fcm");
    auth.setPush(phone.deviceId, "ntfy", `${ntfyUrl}/old-topic`);
    auth.setPush(ipad.deviceId, "apns", "b".repeat(64));
    auth.setPush(pixel.deviceId, "fcm", "dead-fcm");
    const notifier = new PushNotifier(auth, [
      ntfySender,
      apnsSender({ credentials: apnsCreds, origin: apnsUrl }),
      fcmSender({ credentials: fcmCreds, origin: fcmUrl }),
    ]);
    notifier.notify(payload);
    await notifier.settled();
    assert.deepEqual(auth.pushTargets(), []);
  } finally {
    auth.close();
  }
});

test("push: registering needs a device session; removing the device removes it", async () => {
  const { auth, phone } = authStore();
  const dataDir = mkdtempSync(join(tmpdir(), "smarty-push-"));
  dirs.push(dataDir);
  const bots = new BotRegistry(dataDir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dataDir);
  const gateway = new Gateway(bots, store, new Map(), new LocalFolderComputers(dataDir));
  const secrets = new MemorySecretStore();
  const server = createHttpServer({
    gateway,
    bots,
    store,
    providers: new Map(),
    credentials: new Credentials(new MemoryKeyStore(), {}),
    auth,
    token: "launch-token",
    pushSecrets: secrets,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const call = async (method: string, path: string, bearer: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, text: await res.text() };
  };
  try {
    assert.equal(
      (await call("PUT", "/devices/current/push", "launch-token", { kind: "ntfy", target: "https://x" })).status,
      400,
    );
    assert.equal(
      (await call("PUT", "/devices/current/push", phone.token, { kind: "ntfy", target: "ftp://x" })).status,
      400,
    );
    assert.equal(
      (await call("PUT", "/devices/current/push", phone.token, { kind: "ntfy", target: `${ntfyUrl}/t1` })).status,
      204,
    );
    assert.deepEqual(auth.pushTargets(), [
      { deviceId: phone.deviceId, kind: "ntfy", target: `${ntfyUrl}/t1`, accountId: undefined },
    ]);
    auth.removeDevice(phone.deviceId);
    assert.deepEqual(auth.pushTargets(), [], "gone with the device");

    const settings = await call("GET", "/push/settings", "launch-token");
    assert.deepEqual(JSON.parse(settings.text), {
      ntfy: true,
      apns: { configured: false },
      fcm: { configured: false },
    });
    assert.equal((await call("PUT", "/push/apns", "launch-token", { teamId: "x" })).status, 400);
    const saved = await call("PUT", "/push/apns", "launch-token", { ...APNS, privateKey: pem(ec.privateKey, "pkcs8") });
    assert.equal(saved.status, 200);
    assert.ok(!saved.text.includes("PRIVATE KEY"), "the key is never sent back");
    assert.equal(JSON.parse((await call("GET", "/push/settings", "launch-token")).text).apns.configured, true);
    assert.equal((await call("PUT", "/push/fcm", "launch-token", { serviceAccount: fcmCreds() })).status, 200);
    assert.equal((await call("DELETE", "/push/fcm", "launch-token")).status, 204);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    auth.close();
  }
});

/** A provider that asks for an approval and a choice, then answers with a secret-looking line. */
class AskingProvider implements AgentProvider {
  readonly id = "fake" as const;
  async run(req: RunRequest, cb: RunCallbacks): Promise<RunOutcome> {
    await cb.requestApproval({ tool: "write_file", summary: "Writing a.txt", input: {} }, req.signal);
    await cb.requestChoice?.(
      {
        prompt: "Which?",
        options: [
          { label: "A", value: "A" },
          { label: "B", value: "B" },
        ],
        allowCustom: false,
      },
      req.signal,
    );
    cb.emit({ type: "text", blockId: "b", text: "The secret plan is done." });
    return { status: "finished" };
  }
}

test("push: the gateway notifies on an approval, a question, a finished run and a routine result; ids only", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "smarty-push-gw-"));
  dirs.push(dataDir);
  const bots = new BotRegistry(dataDir, [
    { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "star", color: "violet" } },
  ]);
  const store = new TranscriptStore(dataDir);
  const gateway = new Gateway(
    bots,
    store,
    new Map([["fake", new AskingProvider()]]),
    new LocalFolderComputers(dataDir),
  );
  const sent: PushPayload[] = [];
  gateway.usePush({ notify: (p) => sent.push(p) });
  store.subscribe("nova", (e) => {
    if (e.body.kind === "approval" && e.body.state === "pending") gateway.answerApproval("nova", e.id, { allow: true });
    if (e.body.kind === "choice" && e.body.state === "pending") gateway.answerChoice("nova", e.id, "A");
  });
  await (await gateway.sendMessage("nova", "go")).done;
  assert.deepEqual(
    sent.map((p) => p.event),
    ["approval", "question", "run_finished"],
  );
  assert.ok(sent.every((p) => p.botId === "nova"));
  assert.ok(sent[0]?.entryId && sent[2]?.runId);
  assert.ok(!JSON.stringify(sent).includes("secret plan"), "no content in a push");

  await gateway.runRoutine(
    {
      id: "r1",
      botId: "nova",
      name: "Daily",
      prompt: "check",
      webhook: false,
      paused: false,
      createdAt: 0,
      lastDueAt: 0,
    },
    "manual",
  ).done;
  assert.equal(sent.at(-1)?.event, "routine_result");
});

// ---------- drift: our parsers read the recorded answers, and the emulators send nothing the services don't ----------

function paths(value: unknown, prefix = "", into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) paths(v, `${prefix}[]`, into);
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      const p = prefix ? `${prefix}.${k}` : k;
      into.add(p);
      paths(v, p, into);
    }
  }
  return into;
}
const extra = (emitted: unknown, recorded: unknown) => {
  const known = paths(recorded);
  return [...paths(emitted)].filter((p) => !known.has(p));
};

test("push emulator drift: ntfy, APNs and FCM", async () => {
  assert.equal(parseNtfy(RECORDED.ntfy.publish), "sPs71M8A2T");
  assert.equal(parseApnsError(RECORDED.apns.unregistered), "Unregistered");
  assert.equal(parseToken(RECORDED.fcm.token).token.length > 0, true);
  assert.match(parseSent(RECORDED.fcm.sent), /^projects\//);
  assert.deepEqual(parseFcmError(RECORDED.fcm.unregistered), { status: "NOT_FOUND", code: "UNREGISTERED" });

  const published = await (await fetch(`${ntfyUrl}/drift`, { method: "POST", body: "{}" })).json();
  assert.deepEqual(extra(published, RECORDED.ntfy.publish), []);
  fcm.unregistered.add("drift-dead");
  const sender = fcmSender({ credentials: fcmCreds, origin: fcmUrl });
  await sender.send("drift-ok", payload, signal());
  const tokenRes = await fetch(fcm.tokenUri, { method: "POST", body: "grant_type=x" });
  assert.equal(tokenRes.status, 400);
  const notFound = await fetch(`${fcmUrl}/v1/projects/p/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${parseToken(RECORDED.fcm.token).token}` },
    body: JSON.stringify({ message: { token: "drift-dead" } }),
  });
  assert.deepEqual(extra(await notFound.json(), RECORDED.fcm.unregistered), []);
  const okRes = await fetch(`${fcmUrl}/v1/projects/p/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${parseToken(RECORDED.fcm.token).token}` },
    body: JSON.stringify({ message: { token: "drift-ok" } }),
  });
  assert.deepEqual(extra(await okRes.json(), RECORDED.fcm.sent), []);
});
