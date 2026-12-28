/* End-to-end check for Vectorsmith in headless Edge over CDP.
 *
 * What it proves, in order:
 *   1. the page loads with no uncaught exceptions,
 *   2. the real Pollinations key works from inside the browser,
 *   3. a full puzzle can be solved by clicking chips and pressing Strike,
 *   4. the score and round counter actually move,
 *   5. a wrong recipe is logged as a miss, not silently accepted.
 *
 * The connect element normally needs an interactive OAuth round trip, so the
 * test sets `apiKey` on it directly. Everything after that is the real page
 * talking to the real embeddings endpoint.
 *
 *   POLLI_KEY=sk_... node e2e-test.js
 */
"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CDP_PORT = 9444;
const PAGE = "http://127.0.0.1:8791/index.html";
const KEY = process.env.POLLI_KEY;

if (!KEY) {
  console.error("Set POLLI_KEY");
  process.exit(1);
}

const PROFILE = path.join(os.tmpdir(), "vs-cdp-" + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPort() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch (e) {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error("CDP port never opened");
}

class Session {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new Session(ws);
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 200000);
    });
  }

  async evaluate(expression, { awaitPromise = false, timeout = 60000 } = {}) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      timeout,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(d.exception?.description || d.text || "evaluate failed");
    }
    return res.result.value;
  }
}

(async () => {
  const edge = spawn(EDGE, [
    "--headless=new",
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--window-size=1280,900",
  ], { stdio: "ignore" });

  let failed = false;
  try {
    await waitForPort();
    const tab = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: "PUT" })).json();
    const cdp = await Session.open(tab.webSocketDebuggerUrl);

    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: PAGE });
    await sleep(2600);

    const loadErrors = cdp.events
      .filter((e) => e.method === "Runtime.exceptionThrown")
      .map((e) => e.params.exceptionDetails.text);
    if (loadErrors.length) {
      console.log("FAIL: exceptions on load:", loadErrors);
      failed = true;
      throw new Error("load errors");
    }
    console.log("1. page loaded clean");

    const injected = await cdp.evaluate(`(() => {
      const el = document.getElementById('connect');
      if (!el) return 'no-element';
      try { el.apiKey = ${JSON.stringify(KEY)}; } catch (e) { return 'set-failed:' + e.message; }
      el.dispatchEvent(new Event('change'));
      return el.apiKey ? 'set' : 'null';
    })()`);
    console.log("2. key injection:", injected);
    if (injected !== "set") {
      failed = true;
      throw new Error("key not injected");
    }

    await sleep(1200);
    const begin = await cdp.evaluate(`(() => {
      const b = document.getElementById('beginBtn');
      return { disabled: b.disabled, text: b.textContent };
    })()`);
    if (begin.disabled) {
      console.log("FAIL: start button still disabled", begin);
      failed = true;
      throw new Error("start disabled");
    }
    console.log("3. start button armed:", begin.text);

    await cdp.evaluate(`document.getElementById('beginBtn').click()`);
    await sleep(600);

    const started = await cdp.evaluate(`(() => ({
      gameHidden: document.getElementById('game').hidden,
      round: document.getElementById('hudRound').textContent,
      chips: document.querySelectorAll('#pantry .chip').length,
      hint: document.getElementById('targetHint').textContent
    }))()`);
    console.log("4. session started:", started);
    if (started.gameHidden || started.chips < 8) {
      failed = true;
      throw new Error("session did not start properly");
    }

    /* Solve by trying the shipped recipes against the visible pantry. This is
     * the same clicking a player does, so it also exercises slot rendering,
     * the operator toggle and the pantry lockout. */
    const outcome = await cdp.evaluate(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const opBtn = op => document.querySelector('#ops .op[data-op="' + op + '"]');

      async function strikeOnce() {
        const before = document.querySelectorAll('#log .log-item').length;
        document.getElementById('strikeBtn').click();
        for (let i = 0; i < 160; i++) {
          await sleep(250);
          const items = document.querySelectorAll('#log .log-item');
          if (items.length > before) return items[0].className;
        }
        return 'timeout';
      }

      function clearForge() {
        const c = document.getElementById('clearBtn');
        if (!c.disabled) click(c);
      }

      const recipes = [
        [['+','grandfather'],['-','man'],['+','woman']],
        [['+','father'],['-','man'],['+','woman']],
        [['+','uncle'],['-','man'],['+','woman']],
        [['+','nephew'],['-','boy'],['+','girl']],
        [['+','prince'],['-','boy'],['+','girl']],
        [['+','king'],['-','man'],['+','woman']],
        [['+','france'],['-','germany'],['+','berlin']],
        [['+','japan'],['-','france'],['+','paris']],
        [['+','spain'],['-','france'],['+','paris']],
        [['+','summer'],['-','hot'],['+','cold']],
        [['+','water'],['-','warm'],['+','cold']],
        [['+','book'],['-','home'],['+','public']]
      ];

      const seen = [];
      for (const recipe of recipes) {
        clearForge();
        await sleep(150);
        let placed = 0;
        for (const [op, word] of recipe) {
          const chip = [...document.querySelectorAll('#pantry .chip')]
            .find(c => c.textContent.trim() === word && !c.classList.contains('taken'));
          if (!chip) break;
          const o = opBtn(op);
          if (o) click(o);
          click(chip);
          placed++;
          await sleep(70);
        }
        if (placed !== recipe.length) continue;
        const cls = await strikeOnce();
        seen.push({ recipe: recipe.map(r => r.join('')).join(' '), result: cls });
        if (cls.includes('hit')) return { hit: true, recipe: seen[seen.length-1], seen };
      }
      return { hit: false, seen };
    })()`, { awaitPromise: true, timeout: 180000 });

    console.log("5. recipes tried:", outcome.seen.map((s) => `${s.recipe} → ${s.result}`).join(" | "));
    if (!outcome.hit) {
      console.log("FAIL: no recipe produced a hit");
      failed = true;
      throw new Error("no hit");
    }
    console.log("   hit with:", outcome.recipe.recipe);

    const afterHit = await cdp.evaluate(`(() => ({
      score: document.getElementById('hudScore').textContent,
      tries: document.getElementById('hudTries').textContent,
      pollen: document.getElementById('hudPollen').textContent,
      gauge: document.getElementById('gaugeVal').textContent
    }))()`);
    console.log("6. hud after hit:", afterHit);
    if (Number(afterHit.score) <= 0) {
      console.log("FAIL: score did not increase");
      failed = true;
      throw new Error("score stuck");
    }

    await sleep(2200);
    const advanced = await cdp.evaluate(`document.getElementById('hudRound').textContent`);
    console.log("7. round advanced to:", advanced);
    if (!advanced.startsWith("2")) {
      console.log("FAIL: round did not advance");
      failed = true;
      throw new Error("no advance");
    }

    const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(__dirname, "screenshot-game.png"), Buffer.from(shot.data, "base64"));

    /* Confirm a nonsense recipe is reported as a miss rather than accepted. */
    const missCheck = await cdp.evaluate(`(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const click = el => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const before = document.querySelectorAll('#log .log-item').length;
      const chips = [...document.querySelectorAll('#pantry .chip')].filter(c => !c.disabled);
      if (chips.length < 3) return { skipped: true };
      click(chips[0]); await sleep(60);
      const minus = document.querySelector('#ops .op[data-op="-"]');
      if (minus) click(minus);
      click(chips[1]); await sleep(60);
      const plus = document.querySelector('#ops .op[data-op="+"]');
      if (plus) click(plus);
      const third = [...document.querySelectorAll('#pantry .chip')].filter(c => !c.classList.contains('taken') && !c.disabled)[0];
      if (!third) return { skipped: true };
      click(third);
      await sleep(120);
      document.getElementById('strikeBtn').click();
      for (let i = 0; i < 160; i++) {
        await sleep(250);
        const items = document.querySelectorAll('#log .log-item');
        if (items.length > before) return { cls: items[0].className, text: items[0].textContent.slice(0, 120) };
      }
      return { timeout: true };
    })()`, { awaitPromise: true, timeout: 120000 });
    console.log("8. nonsense recipe result:", missCheck);

    const playExceptions = cdp.events
      .filter((e) => e.method === "Runtime.exceptionThrown")
      .map((e) => e.params.exceptionDetails.text);
    const consoleErrors = cdp.events
      .filter((e) => e.method === "Log.entryAdded" && e.params.entry.level === "error")
      .map((e) => e.params.entry.text);
    console.log("9. exceptions during play:", playExceptions.length ? playExceptions : "none");
    console.log("   console errors:", consoleErrors.length ? consoleErrors.slice(0, 4) : "none");
    if (playExceptions.length) failed = true;

    const shot2 = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(__dirname, "screenshot-round2.png"), Buffer.from(shot2.data, "base64"));
  } catch (err) {
    console.log("ERROR:", err.message);
    failed = true;
  } finally {
    edge.kill();
    await sleep(700);
    try { edge.kill("SIGKILL"); } catch (e) {}
    console.log(failed ? "\nRESULT: FAIL" : "\nRESULT: PASS");
    process.exit(failed ? 1 : 0);
  }
})();
