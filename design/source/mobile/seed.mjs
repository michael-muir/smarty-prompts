// Writes the fake bots and a short conversation into a fresh DATA_DIR for capture.mjs: node seed.mjs <data-dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: node seed.mjs <data-dir>");

const bots = [
  { id: "smarty", name: "SmartyPrompt", provider: "fake", avatar: { shape: "circle", color: "white" } },
  { id: "nova", name: "Nova", provider: "fake", avatar: { shape: "flower", color: "orange" } },
  { id: "atlas", name: "Atlas", provider: "fake", avatar: { shape: "hexagon", color: "blue" } },
  { id: "pip", name: "Pip", provider: "fake", avatar: { shape: "drop", color: "green" } },
];
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "bots.json"), JSON.stringify(bots, null, 1));

// Today at 9:00, a minute or two apart.
const start = new Date();
start.setHours(9, 0, 0, 0);
let clock = start.getTime();
let seq = 0;
const lines = [];
function add(botId, runId, body) {
  clock += 40_000;
  const entry = { seq, updatedSeq: seq, id: crypto.randomUUID(), botId, body, runId, createdAt: clock, updatedAt: clock };
  seq++;
  lines.push(JSON.stringify(entry));
}
function turn(botId, question, answer) {
  const runId = crypto.randomUUID();
  add(botId, runId, { kind: "user_message", text: question, clientNonce: crypto.randomUUID() });
  add(botId, runId, { kind: "run", provider: "fake", state: "finished" });
  add(botId, runId, { kind: "assistant_text", text: answer, streaming: false });
}

turn(
  "smarty",
  "Can you plan my week? Inbox, the project tracker and a Friday summary.",
  "Here's a plan for the week:\n\n1. **Monday** - clear the inbox and draft replies\n2. **Wednesday** - update the project tracker\n3. **Friday** - send a short summary to the team\n\nWant me to set this up as a routine?",
);
turn("smarty", "Yes, every Monday at 9.", "Done. **Weekly plan** runs every Monday at 9:00. You'll see each run here in the chat.");

const botDir = join(dir, "bots", "smarty");
mkdirSync(botDir, { recursive: true });
writeFileSync(join(botDir, "transcript.jsonl"), `${lines.join("\n")}\n`);
console.log(`Seeded ${dir}`);
