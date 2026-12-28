/* Verifies the shipped puzzle book against the live embeddings endpoint.
 *
 * This is the check that matters: it reproduces app.js's scoring path exactly
 * (embed the pantry, do the signed arithmetic, rank the pantry minus the
 * ingredients used) and asserts that every puzzle in puzzles.js lands the
 * target at rank 1 above HIT_THRESHOLD. Run it whenever the model changes.
 *
 *   POLLI_KEY=sk_... node verify-puzzles.js
 */
"use strict";

const fs = require("fs");
const vm = require("vm");
const path = require("path");

const KEY = process.env.POLLI_KEY;
if (!KEY) {
  console.error("Set POLLI_KEY to a key with Quest balance.");
  process.exit(1);
}

const ENDPOINT = "https://gen.pollinations.ai/v1/embeddings";
const MODEL = "openai/text-embedding-3-small";
const HIT_THRESHOLD = 0.42;
const NEAR_THRESHOLD = 0.30;

/* puzzles.js assigns onto window, so give it one. */
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, "puzzles.js"), "utf8"), sandbox);
const PUZZLES = sandbox.window.PUZZLES;

function cos(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

async function embed(words) {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: MODEL, input: words }),
  });
  if (!response.ok) {
    throw new Error(`embeddings ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload = await response.json();
  const ordered = payload.data.slice().sort((a, b) => (a.index || 0) - (b.index || 0));
  return { vectors: ordered.map((r) => r.embedding), tokens: payload.usage?.total_tokens || 0 };
}

(async () => {
  let failures = 0;
  let totalTokens = 0;

  console.log(`checking ${PUZZLES.length} puzzles against ${MODEL}\n`);
  console.log(
    "target".padEnd(13) + "rank".padStart(5) + "sim".padStart(8) +
    "runnerup".padStart(10) + "   verdict"
  );

  for (const puzzle of PUZZLES) {
    const words = puzzle.pantry.slice();
    for (const step of puzzle.steps) {
      if (!words.includes(step.word)) words.push(step.word);
    }
    /* A sanity check on the book itself: ingredients must be selectable. */
    const missing = puzzle.steps.filter((s) => !puzzle.pantry.includes(s.word)).map((s) => s.word);
    if (missing.length) {
      console.log(`${puzzle.id.padEnd(13)} ingredients not in pantry: ${missing.join(", ")}`);
      failures++;
      continue;
    }

    const { vectors, tokens } = await embed(words);
    totalTokens += tokens;
    const byWord = {};
    words.forEach((w, i) => { byWord[w] = vectors[i]; });

    const dims = vectors[0].length;
    const recipe = new Array(dims).fill(0);
    for (const step of puzzle.steps) {
      const sign = step.op === "-" ? -1 : 1;
      for (let d = 0; d < dims; d++) recipe[d] += sign * byWord[step.word][d];
    }

    const used = new Set(puzzle.steps.map((s) => s.word));
    const ranked = puzzle.pantry
      .filter((w) => !used.has(w))
      .map((w) => ({ word: w, sim: cos(recipe, byWord[w]) }))
      .sort((a, b) => b.sim - a.sim);

    const targetSim = cos(recipe, byWord[puzzle.target]);
    const targetRank = ranked.findIndex((r) => r.word === puzzle.target) + 1;
    const top = ranked[0];
    const hit = targetRank === 1 && targetSim >= HIT_THRESHOLD;

    if (!hit) failures++;

    console.log(
      puzzle.target.padEnd(13) +
      String(targetRank).padStart(5) +
      targetSim.toFixed(3).padStart(8) +
      `${top.word} ${top.sim.toFixed(3)}`.padStart(16) +
      "   " + (hit ? "ok" : `FAIL (needs rank 1 and >=${HIT_THRESHOLD})`)
    );
  }

  console.log(`\ntokens used: ${totalTokens}`);
  console.log(failures ? `${failures} puzzle(s) failed` : "all puzzles pass");
  process.exit(failures ? 1 : 0);
})();
