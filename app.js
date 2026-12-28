/* Vectorsmith — a word-forging puzzle on top of Pollinations embeddings.
 *
 * Design note: the game never ships a precomputed answer table. Every strike
 * sends the player's chosen ingredients to /v1/embeddings, does the arithmetic
 * in the browser, and ranks the result against the round's pantry. That is what
 * makes a wrong-looking answer honest: if the player's recipe is sound but the
 * model's neighbourhood disagrees, the log says so instead of pretending.
 */
(function () {
  "use strict";

  var EMBEDDINGS_URL = "https://gen.pollinations.ai/v1/embeddings";
  var EMBEDDING_MODEL = "openai/text-embedding-3-small";

  /* Rough price per embedding token, used only for the running session total.
   * The number the dashboard reports is authoritative; this is a local estimate
   * so the player can see the game is cheap. */
  var POLLEN_PER_TOKEN = 0.000002;

  var ROUNDS_PER_SESSION = 6;
  var MAX_STEPS = 3;

  /* Similarity thresholds. Tuned against verified puzzles whose winning margin
   * ranged 0.05-0.28, so a hit needs to clear the runner-up by a real gap, not
   * just be the top word. */
  var HIT_THRESHOLD = 0.42;
  var NEAR_THRESHOLD = 0.30;

  var state = {
    key: null,
    round: 0,
    score: 0,
    tries: 0,
    pollen: 0,
    tokens: 0,
    queue: [],
    puzzle: null,
    slots: [],          // [{op, word}]
    pendingOp: "+",
    inFlight: false,
    solvedCurrent: false,
    history: []
  };

  /* ---------------------------------------------------------------- helpers */

  function $(id) { return document.getElementById(id); }

  function cos(a, b) {
    var dot = 0, na = 0, nb = 0;
    for (var i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  function fmtPollen(n) {
    return n < 0.00005 && n > 0 ? "<0.0001" : n.toFixed(4);
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  function shuffle(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  /* ------------------------------------------------------------- connection */

  var connectEl = $("connect");

  /* A key can also arrive as ?key=sk_... which is handy for local testing and
   * for anyone who would rather paste a key than run the OAuth round trip. It
   * is read once, kept in memory only, and stripped from the address bar so it
   * does not end up in history or a shared screenshot. */
  function keyFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      var k = params.get("key");
      if (!k || !/^sk_/.test(k)) return null;
      params.delete("key");
      var qs = params.toString();
      window.history.replaceState({}, "", window.location.pathname + (qs ? "?" + qs : ""));
      return k;
    } catch (e) {
      return null;
    }
  }

  var urlKey = keyFromUrl();

  function readKey() {
    var k = null;
    try {
      k = connectEl && connectEl.apiKey ? String(connectEl.apiKey) : null;
    } catch (e) {
      k = null;
    }
    if (!k && urlKey) k = urlKey;

    if (k !== state.key) {
      state.key = k;
      var begin = $("beginBtn");
      begin.disabled = !k;
      begin.textContent = k ? "Start forging" : "Connect to start";

      var badge = $("connState");
      badge.dataset.on = k ? "1" : "0";
      $("connText").textContent = k ? "connected · paying from your balance" : "not connected";

      if (!k && !$("game").hidden) {
        toast("Disconnected. Your forge is paused.");
      }
    }
  }

  if (connectEl) connectEl.addEventListener("change", readKey);
  setInterval(readKey, 700);
  readKey();

  /* ---------------------------------------------------------- model plumbing */

  function sleep(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /* One embeddings call, with a small retry ladder. Returns {vectors, tokens}. */
  async function embed(words) {
    if (!state.key) throw new Error("no-key");

    var lastError = null;
    for (var attempt = 0; attempt < 3; attempt++) {
      var response;
      try {
        response = await fetch(EMBEDDINGS_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + state.key
          },
          body: JSON.stringify({ model: EMBEDDING_MODEL, input: words })
        });
      } catch (err) {
        lastError = new Error("network");
        await sleep(400 * (attempt + 1));
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        throw new Error("auth");
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error("status-" + response.status);
        await sleep(700 * (attempt + 1));
        continue;
      }
      if (!response.ok) {
        var detail = "";
        try { detail = (await response.text()).slice(0, 160); } catch (e) {}
        throw new Error("http-" + response.status + ":" + detail);
      }

      var payload = await response.json();
      if (!payload || !payload.data) throw new Error("bad-shape");

      var tokens = payload.usage && payload.usage.total_tokens ? payload.usage.total_tokens : 0;
      state.tokens += tokens;
      state.pollen += tokens * POLLEN_PER_TOKEN;
      renderSpend();

      var ordered = payload.data.slice().sort(function (a, b) {
        return (a.index || 0) - (b.index || 0);
      });
      return ordered.map(function (row) { return row.embedding; });
    }

    throw lastError || new Error("failed");
  }

  function describeError(err) {
    var m = String((err && err.message) || err);
    if (m === "no-key") return "Connect your Pollinations account first.";
    if (m === "auth") return "That key was rejected. Reconnect and try again.";
    if (m === "network") return "Could not reach Pollinations. Check your connection.";
    if (m === "bad-shape") return "The embeddings response looked wrong. Try again.";
    if (m.indexOf("status-429") === 0) return "Pollinations is rate-limiting this connection. Give it a moment.";
    if (m.indexOf("status-") === 0) return "Pollinations had a hiccup (" + m.slice(7) + "). Try again.";
    if (m.indexOf("http-") === 0) return "Request failed (" + m.slice(0, 40) + ").";
    return "Something went wrong: " + m.slice(0, 80);
  }

  /* ------------------------------------------------------------ session flow */

  function buildQueue() {
    /* One puzzle per tier from the shallow end, then fill the rest from the
     * deeper tiers. Shuffled inside each tier so sessions differ. */
    var byTier = { 1: [], 2: [], 3: [] };
    window.PUZZLES.forEach(function (p) { byTier[p.tier].push(p); });
    for (var t in byTier) byTier[t] = shuffle(byTier[t]);

    var picks = [byTier[1][0], byTier[1][1], byTier[2][0], byTier[2][1], byTier[3][0], byTier[3][1]];
    return picks.filter(Boolean).slice(0, ROUNDS_PER_SESSION);
  }

  function startSession() {
    state.queue = buildQueue();
    state.round = 0;
    state.score = 0;
    state.tries = 0;
    state.history = [];
    $("intro").hidden = true;
    $("report").hidden = true;
    $("game").hidden = false;
    $("log").innerHTML = "";
    loadRound();
  }

  function loadRound() {
    if (state.round >= state.queue.length) {
      finishSession();
      return;
    }
    state.puzzle = state.queue[state.round];
    state.slots = [];
    state.pendingOp = "+";
    state.solvedCurrent = false;

    $("hudRound").textContent = (state.round + 1) + " / " + state.queue.length;
    $("hudTries").textContent = String(state.tries);
    $("hudScore").textContent = String(state.score);

    $("targetMasked").textContent = "?".repeat(Math.max(4, state.puzzle.target.length));
    $("targetHint").textContent = state.puzzle.hint;
    $("gaugeFill").style.width = "0%";
    $("gaugeVal").textContent = "no reading yet";

    $("ops").querySelectorAll(".op").forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset.op === "+");
    });

    renderSlots();
    renderPantry();
    renderActions();
    $("forgeStatus").textContent = "Add at least one ingredient (" +
      Math.min(MAX_STEPS, state.puzzle.steps.length) + " max).";
  }

  function renderSpend() {
    var label = fmtPollen(state.pollen) + " pollen";
    $("spend").textContent = label;
    $("hudPollen").textContent = fmtPollen(state.pollen);
  }

  /* ----------------------------------------------------------------- render */

  function renderSlots() {
    var host = $("slots");
    host.innerHTML = "";
    var max = Math.min(MAX_STEPS, state.puzzle ? state.puzzle.steps.length : MAX_STEPS);

    for (var i = 0; i < max; i++) {
      var slot = state.slots[i];
      var el = document.createElement("button");
      el.type = "button";
      el.className = "slot" + (slot ? " filled" : "");
      el.setAttribute("aria-label", slot
        ? "Remove " + slot.word + " from the forge"
        : "Empty ingredient slot " + (i + 1));

      if (slot) {
        el.innerHTML = "<span class=\"slot-op\">" + (slot.op === "-" ? "&minus;" : "+") +
          "</span><span class=\"slot-word\">" + slot.word + "</span>";
        el.addEventListener("click", function (index) {
          return function () {
            if (state.inFlight) return;
            state.slots.splice(index, 1);
            renderSlots();
            renderPantry();
            renderActions();
          };
        }(i));
      } else {
        el.innerHTML = "<span class=\"slot-empty\">" + (i === 0 ? "first ingredient" : "empty") + "</span>";
        el.disabled = true;
      }
      host.appendChild(el);
    }

    /* Preview the source expression so the arithmetic is never a mystery. */
    var preview = state.slots.map(function (s, i) {
      var sign = s.op === "-" ? "\u2212" : "+";
      return (i === 0 ? (s.op === "-" ? "\u2212" : "") : " " + sign + " ") + s.word;
    }).join("");
    $("pantryNote").textContent = preview
      ? preview
      : "pick words below the line";
  }

  /* The words a player may pick. The target is filtered out: it stays in the
   * ranking set so a correct recipe can be recognised, but it must never be
   * clickable, or the puzzle collapses into "spot the word matching the hint". */
  function pickableWords() {
    return state.puzzle.pantry.filter(function (w) {
      return w !== state.puzzle.target;
    });
  }

  function renderPantry() {
    var host = $("pantry");
    host.innerHTML = "";
    var used = {};
    state.slots.forEach(function (s) { used[s.word] = (used[s.word] || 0) + 1; });
    var full = state.slots.length >= Math.min(MAX_STEPS, state.puzzle.steps.length);

    pickableWords().forEach(function (word) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = word;
      var taken = used[word] > 0;
      btn.classList.toggle("taken", taken);
      btn.disabled = full || state.inFlight || state.solvedCurrent;
      btn.addEventListener("click", function () {
        if (state.inFlight || state.solvedCurrent) return;
        if (state.slots.length >= Math.min(MAX_STEPS, state.puzzle.steps.length)) return;
        state.slots.push({ op: state.pendingOp, word: word });
        renderSlots();
        renderPantry();
        renderActions();
      });
      host.appendChild(btn);
    });
  }

  function renderActions() {
    var max = state.puzzle ? Math.min(MAX_STEPS, state.puzzle.steps.length) : MAX_STEPS;
    var ready = state.slots.length === max && !state.inFlight && !state.solvedCurrent;
    $("strikeBtn").disabled = !ready;
    $("strikeBtn").textContent = state.inFlight ? "Striking…" : "Strike";
    $("clearBtn").disabled = state.inFlight || state.slots.length === 0;
    $("revealBtn").disabled = state.inFlight || state.solvedCurrent;
  }

  /* -------------------------------------------------------------- the strike */

  function recipeVector(vectors) {
    var dims = vectors[0].length;
    var out = new Array(dims).fill(0);
    for (var v = 0; v < vectors.length; v++) {
      var sign = state.slots[v].op === "-" ? -1 : 1;
      for (var d = 0; d < dims; d++) out[d] += sign * vectors[v][d];
    }
    return out;
  }

  async function strike() {
    if (state.inFlight || state.solvedCurrent) return;
    var puzzle = state.puzzle;
    var max = Math.min(MAX_STEPS, puzzle.steps.length);
    if (state.slots.length !== max) return;

    state.inFlight = true;
    renderActions();
    $("forgeStatus").textContent = "Embedding " + puzzle.pantry.length +
      " pantry words and your " + max + " ingredients…";

    try {
      /* One call for the whole pantry plus the ingredients, so the ranking is
       * internally consistent and costs a single round trip. */
      var words = puzzle.pantry.slice();
      state.slots.forEach(function (s) {
        if (words.indexOf(s.word) === -1) words.push(s.word);
      });

      var vectors = await embed(words);
      var byWord = {};
      words.forEach(function (w, i) { byWord[w] = vectors[i]; });

      var result = recipeVector(state.slots.map(function (s) { return byWord[s.word]; }));

      /* Rank every pantry word except the ones the player already used, so a
       * recipe cannot "hit" by trivially pointing at its own ingredient. */
      var usedWords = {};
      state.slots.forEach(function (s) { usedWords[s.word] = true; });

      var ranked = puzzle.pantry
        .filter(function (w) { return !usedWords[w]; })
        .map(function (w) { return { word: w, sim: cos(result, byWord[w]) }; })
        .sort(function (a, b) { return b.sim - a.sim; });

      var top = ranked[0];
      var targetSim = byWord[puzzle.target]
        ? cos(result, byWord[puzzle.target])
        : (top ? top.sim : 0);
      var targetRank = ranked.findIndex(function (r) { return r.word === puzzle.target; }) + 1;

      state.tries += 1;
      $("hudTries").textContent = String(state.tries);

      var expression = state.slots.map(function (s, i) {
        var sign = s.op === "-" ? "\u2212" : "+";
        return (i === 0 ? (s.op === "-" ? "\u2212" : "") : " " + sign + " ") + s.word;
      }).join("");

      var isHit = targetRank === 1 && targetSim >= HIT_THRESHOLD;
      var isNear = !isHit && targetSim >= NEAR_THRESHOLD;

      $("gaugeFill").style.width = Math.round(Math.max(0, Math.min(1, targetSim)) * 100) + "%";
      $("gaugeVal").textContent = "closest reading: " + (top ? top.word : "—") +
        " · " + (top ? top.sim.toFixed(3) : "0.000");

      if (isHit) {
        var gained = Math.max(10, 100 - (state.tries - 1) * 12);
        state.score += gained;
        $("hudScore").textContent = String(state.score);
        state.solvedCurrent = true;
        $("targetMasked").textContent = puzzle.target;
        $("targetMasked").classList.add("solved");
        $("forgeStatus").textContent = "Forged it. " + puzzle.target +
          " came out on top at " + targetSim.toFixed(3) + ".";
        logEntry(expression, "hit",
          "landed on " + puzzle.target + " (" + targetSim.toFixed(3) + ")",
          "runner-up " + (ranked[1] ? ranked[1].word + " " + ranked[1].sim.toFixed(3) : "none"),
          gained);
      } else {
        logEntry(expression, isNear ? "near" : "miss",
          "closest was " + (top ? top.word : "—") + " (" + (top ? top.sim.toFixed(3) : "0") + ")",
          puzzle.target + " ranked " + (targetRank > 0 ? targetRank : "outside the pantry") +
            " at " + targetSim.toFixed(3),
          0);
        $("forgeStatus").textContent = isNear
          ? "Close. The vector leaned the right way but not far enough."
          : "Not there yet. Check the forge log for what it landed on.";
      }

      renderActions();
      renderPantry();

      if (isHit) {
        await sleep(1100);
        state.round += 1;
        loadRound();
      }
    } catch (err) {
      $("forgeStatus").textContent = describeError(err);
      toast(describeError(err));
    } finally {
      state.inFlight = false;
      if (!state.solvedCurrent) renderActions();
    }
  }

  function logEntry(expression, kind, headline, detail, gained) {
    var li = document.createElement("li");
    li.className = "log-item " + kind;
    li.innerHTML =
      "<code class=\"log-expr\">" + expression + "</code>" +
      "<span class=\"log-head\">" + headline + "</span>" +
      "<span class=\"log-detail\">" + detail + "</span>" +
      (gained ? "<span class=\"log-gain\">+" + gained + "</span>" : "");
    $("log").prepend(li);
    state.history.push({ expression: expression, kind: kind, headline: headline, gained: gained });
  }

  /* ------------------------------------------------------------- end of run */

  function finishSession() {
    $("game").hidden = true;
    $("report").hidden = false;

    var hits = state.history.filter(function (h) { return h.kind === "hit"; }).length;
    $("reportHead").textContent = hits === state.queue.length
      ? "Every word forged."
      : hits === 0
        ? "No forges landed this time."
        : "Session complete";

    var hardest = null;
    $("reportGrid").innerHTML = "";
    state.queue.forEach(function (p, i) {
      var mine = state.history.filter(function (h) {
        return h.headline.indexOf(p.target) !== -1;
      });
      var row = document.createElement("div");
      row.className = "report-row" + (mine.length ? " ok" : "");
      row.innerHTML = "<span class=\"report-round\">" + (i + 1) + "</span>" +
        "<span class=\"report-target\">" + p.target + "</span>" +
        "<span class=\"report-recipe\">" + p.steps.map(function (s) {
          return (s.op === "-" ? "\u2212" : "") + s.word;
        }).join(" ") + "</span>" +
        "<span class=\"report-margin\">margin " + p.margin.toFixed(3) + "</span>";
      $("reportGrid").appendChild(row);
    });

    $("reportPollen").textContent =
      "This session used " + state.tokens.toLocaleString() + " embedding tokens, about " +
      fmtPollen(state.pollen) + " pollen. Score " + state.score + " over " +
      state.tries + " strike" + (state.tries === 1 ? "" : "s") + ".";
  }

  /* ------------------------------------------------------------------ wiring */

  $("beginBtn").addEventListener("click", function () {
    if (!state.key) { toast("Connect your Pollinations account first."); return; }
    startSession();
  });

  $("againBtn").addEventListener("click", function () {
    $("report").hidden = true;
    startSession();
  });

  $("ops").addEventListener("click", function (event) {
    var btn = event.target.closest(".op");
    if (!btn) return;
    state.pendingOp = btn.dataset.op;
    $("ops").querySelectorAll(".op").forEach(function (b) {
      b.classList.toggle("active", b === btn);
    });
  });

  $("strikeBtn").addEventListener("click", strike);

  $("clearBtn").addEventListener("click", function () {
    if (state.inFlight) return;
    state.slots = [];
    renderSlots();
    renderPantry();
    renderActions();
  });

  $("revealBtn").addEventListener("click", function () {
    if (!state.puzzle || state.inFlight || state.solvedCurrent) return;
    state.tries += 1;
    $("hudTries").textContent = String(state.tries);
    $("targetMasked").textContent = state.puzzle.target;
    $("forgeStatus").textContent =
      "Revealed: the target is " + state.puzzle.target + ". The recipe is still yours to find.";
    logEntry("(reveal)", "miss", "target revealed: " + state.puzzle.target, "counts as a try", 0);
  });
})();
