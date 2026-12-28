# Vectorsmith

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

A word-forging puzzle where the recipes are embedding arithmetic, evaluated live.

**Play:** https://baimoyan2005.github.io/vectorsmith/

You are given a hidden target word and a hint. Your forge accepts up to three
words with `+` and `−`. Pick the ingredients, press **Strike**, and the page
embeds the whole pantry, does the signed vector arithmetic in your browser, and
ranks the result. Land the target at the top and you keep the round.

The classic demonstration is the first thing the game teaches:
`uncle − man + woman` lands on `aunt`.

## Why this is not a word-guessing game

Nothing is precomputed. Every strike sends the round's pantry to
`POST /v1/embeddings` on Pollinations and compares the resulting vector against
every candidate with cosine similarity. Two consequences:

- **The answer key lives in the model, not in the repo.** If a model revision
  moves a neighbourhood, the game says a different word — and the forge log
  shows you what it landed on and how far the target was. You are never told
  you were wrong when the arithmetic was right.
- **Several recipes can win.** `father − son + daughter` also lands on `mother`,
  because it means the same thing. The scorer accepts it, because it is true.

## How a round works

| Step | What happens |
|---|---|
| Hint shown | The target stays masked as `?????` |
| Pick ingredients | Words come from the round's pantry; the target is removed from it so you cannot pick the answer |
| Choose operators | `+` or `−` applies to the next word you pick |
| Strike | One embeddings call for pantry + your words, then local cosine ranking |
| Verdict | **hit** if the target ranks first and clears 0.42; **near** above 0.30; otherwise **miss** |
| Reveal | Costs one attempt and unmasks the target — for when a hint is ambiguous |

A session is six rounds, one from each of the first two puzzles in each of three
difficulty tiers. Score falls with the number of attempts, so a clean first
strike is worth 100.

## Running it

It is a static site. Any file server works:

```bash
python3 -m http.server 8791
# then open http://127.0.0.1:8791/
```

You need a Pollinations account with a little Quest balance. The page uses
[Polli Connect](https://github.com/pollinations/pollinations/blob/main/BRING_YOUR_OWN_POLLEN.md)
so each player pays from their own balance, with a spending cap they approve.

For local testing you can skip the OAuth round trip and pass a secret key
directly:

```
http://127.0.0.1:8791/?key=sk_yourkey
```

The key is read once, kept in memory, and removed from the address bar
immediately. Do not ship a build that relies on this.

## Checking the puzzle book

Every puzzle ships with the margin it had when it was written. `margin` is the
gap between the target's similarity and the runner-up's. Puzzles under 0.05 were
dropped, because neighbourhood orderings drift between model revisions and a
thin margin would make a correct answer look wrong.

```bash
POLLI_KEY=sk_... node verify-puzzles.js
```

It reproduces the scoring path exactly — embed the pantry, do the arithmetic,
rank the pantry minus the used ingredients — and fails if any puzzle's target
stops ranking first. Run it when the embedding model changes; swap a broken
puzzle out rather than loosening the threshold.

## Files

| File | Purpose |
|---|---|
| `index.html` | Markup for the intro, board, log and report |
| `styles.css` | All styling; light and dark via `prefers-color-scheme` |
| `puzzles.js` | The puzzle book and the axis each one turns on |
| `app.js` | Connection, embeddings calls, ranking, scoring, rendering |
| `verify-puzzles.js` | Node check that the book still holds against the live model |
| `e2e-test.js` | Headless Edge run through a full solve over CDP |

`e2e-test.js` drives the real page against the real API:

```bash
POLLI_KEY=sk_... node e2e-test.js
```

It asserts a clean load, a solvable round, a moving score, an advanced round
counter, and no uncaught exceptions.

## Cost

One strike embeds the whole pantry plus your ingredients — 12 to 16 short words,
roughly 20 tokens. The header shows a running estimate; the dashboard is the
authoritative number. A full six-round session costs a fraction of a cent.

## Licence

MIT. See `LICENSE`.
