// Makes the gateway's account before the browser tests (issue 175): from loopback, as on the server's own computer.
export const ACCOUNT = { name: "Mia", password: "correct horse battery" };

export default async function setup(): Promise<void> {
  const port = process.env.E2E_PORT ?? "8788";
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ACCOUNT),
  });
  if (res.status !== 201 && res.status !== 409) throw new Error(`Couldn't make the account: ${res.status}`);
}
