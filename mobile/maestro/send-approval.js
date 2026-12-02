// Asks the fake bot for a command that needs approval (issue 177), as the person would from another device, after
// giving the phone a moment to register for push. Maestro runs this on the CI machine.
for (let i = 0; i < 15; i++) http.get(`${GATEWAY}/health`, { headers: { authorization: `Bearer ${TOKEN}` } });
const res = http.post(`${GATEWAY}/api/v1/bots/nova/messages`, {
  headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
  body: JSON.stringify({ text: "/tool" }),
});
output.sent = res.status;
