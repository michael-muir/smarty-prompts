// Prints a pairing code from the test gateway (issue 176), as Settings › Pair a device would show, for the flows.
const port = process.env.PORT ?? "8788";
const token = process.env.GATEWAY_TOKEN ?? "maestro-launch-token";
for (let i = 0; i < 60; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/pairing`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const offer = (await res.json()) as { code: string };
      console.log(offer.code);
      process.exit(0);
    }
    console.error(`pairing: ${res.status}`);
  } catch {
    // still starting
  }
  await new Promise((r) => setTimeout(r, 1000));
}
console.error("The test gateway didn't answer.");
process.exit(1);
