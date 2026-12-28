/* Vectorsmith puzzle book.
 *
 * Every `target` below was verified against a live openai/text-embedding-3-small
 * call: the given ingredients put the target at rank 1 among the whole pantry,
 * and the margin over the runner-up is recorded in `margin`. Puzzles whose
 * margin was under 0.05 were dropped, because neighbourhood orderings drift a
 * little between model revisions and a thin margin would make a correct answer
 * look wrong to a player.
 *
 * `margin` is not used by the game; it documents how much room each puzzle has.
 * If a future model change breaks a puzzle, re-run `verify-puzzles.js` and swap
 * it out rather than loosening the scoring.
 *
 * `pantry` is the list of words the player may pick AND the candidate set the
 * result is ranked against. The target is deliberately listed here - it has to
 * be, because it is what the ranking is scored on - but app.js hides it from
 * the clickable pantry so the answer can never be picked by eye.
 */
window.PUZZLES = [
  {
    id: "gm",
    tier: 1,
    target: "grandmother",
    hint: "One generation up, and across the gender line.",
    margin: 0.276,
    steps: [
      { op: "+", word: "grandfather" },
      { op: "-", word: "man" },
      { op: "+", word: "woman" }
    ],
    pantry: [
      "grandfather", "grandmother", "mother", "father", "aunt", "uncle",
      "man", "woman", "boy", "girl", "brother", "sister", "nurse"
    ]
  },
  {
    id: "mother",
    tier: 1,
    target: "mother",
    hint: "The same move as before, one generation closer.",
    margin: 0.232,
    steps: [
      { op: "+", word: "father" },
      { op: "-", word: "man" },
      { op: "+", word: "woman" }
    ],
    pantry: [
      "father", "mother", "son", "daughter", "child", "adult",
      "man", "woman", "boy", "girl", "uncle", "aunt", "nephew"
    ]
  },
  {
    id: "aunt",
    tier: 1,
    target: "aunt",
    hint: "The classic demonstration, spelled out for you.",
    margin: 0.101,
    steps: [
      { op: "+", word: "uncle" },
      { op: "-", word: "man" },
      { op: "+", word: "woman" }
    ],
    pantry: [
      "uncle", "aunt", "nephew", "niece", "cousin", "brother",
      "man", "woman", "boy", "girl", "mother", "father", "son"
    ]
  },
  {
    id: "niece",
    tier: 1,
    target: "niece",
    hint: "A sibling's child, flipped across the gender axis.",
    margin: 0.179,
    steps: [
      { op: "+", word: "nephew" },
      { op: "-", word: "boy" },
      { op: "+", word: "girl" }
    ],
    pantry: [
      "nephew", "niece", "cousin", "aunt", "uncle", "brother",
      "boy", "girl", "son", "daughter", "child", "baby", "sister"
    ]
  },
  {
    id: "princess",
    tier: 2,
    target: "princess",
    hint: "Royalty, one rank along the feminine line.",
    margin: 0.218,
    steps: [
      { op: "+", word: "prince" },
      { op: "-", word: "boy" },
      { op: "+", word: "girl" }
    ],
    pantry: [
      "prince", "princess", "king", "queen", "duke", "duchess",
      "boy", "girl", "man", "woman", "child", "adult", "crown"
    ]
  },
  {
    id: "queen",
    tier: 2,
    target: "queen",
    hint: "The throne, but not the same occupant.",
    margin: 0.151,
    steps: [
      { op: "+", word: "king" },
      { op: "-", word: "man" },
      { op: "+", word: "woman" }
    ],
    pantry: [
      "king", "queen", "prince", "princess", "man", "woman",
      "boy", "girl", "throne", "crown", "castle", "royal", "lord"
    ]
  },
  {
    id: "paris",
    tier: 2,
    target: "paris",
    hint: "Country minus country, plus capital, lands on a capital.",
    margin: 0.278,
    steps: [
      { op: "+", word: "france" },
      { op: "-", word: "germany" },
      { op: "+", word: "berlin" }
    ],
    pantry: [
      "france", "germany", "paris", "berlin", "madrid", "spain",
      "italy", "rome", "europe", "city", "capital", "tower", "river"
    ]
  },
  {
    id: "tokyo",
    tier: 2,
    target: "tokyo",
    hint: "Same shape as Paris, other direction east.",
    margin: 0.284,
    steps: [
      { op: "+", word: "japan" },
      { op: "-", word: "france" },
      { op: "+", word: "paris" }
    ],
    pantry: [
      "japan", "france", "paris", "tokyo", "berlin", "germany",
      "asia", "europe", "city", "capital", "sakura", "tower", "island"
    ]
  },
  {
    id: "madrid",
    tier: 2,
    target: "madrid",
    hint: "Spain is to France as Tokyo is to Paris? Not quite — keep the same pivot.",
    margin: 0.160,
    steps: [
      { op: "+", word: "spain" },
      { op: "-", word: "france" },
      { op: "+", word: "paris" }
    ],
    pantry: [
      "spain", "france", "paris", "madrid", "tokyo", "berlin",
      "italy", "rome", "europe", "city", "capital", "flamenco", "port"
    ]
  },
  {
    id: "winter",
    tier: 3,
    target: "winter",
    hint: "A season, pushed from the warm end to the cold end.",
    margin: 0.051,
    steps: [
      { op: "+", word: "summer" },
      { op: "-", word: "hot" },
      { op: "+", word: "cold" }
    ],
    pantry: [
      "summer", "winter", "spring", "autumn", "hot", "cold",
      "warm", "cool", "season", "snow", "sun", "rain", "ice"
    ]
  },
  {
    id: "ice",
    tier: 3,
    target: "ice",
    hint: "Water with the warmth taken back out.",
    margin: 0.105,
    steps: [
      { op: "+", word: "water" },
      { op: "-", word: "warm" },
      { op: "+", word: "cold" }
    ],
    pantry: [
      "water", "ice", "steam", "vapour", "warm", "cold",
      "hot", "cool", "liquid", "solid", "snow", "fire", "glass"
    ]
  },
  {
    id: "library",
    tier: 3,
    target: "library",
    hint: "Books, moved out of the house and into the commons.",
    margin: 0.196,
    steps: [
      { op: "+", word: "book" },
      { op: "-", word: "home" },
      { op: "+", word: "public" }
    ],
    pantry: [
      "book", "library", "home", "public", "school", "museum",
      "store", "office", "art", "music", "shelf", "reading", "town"
    ]
  }
];

/* Which pantry word counts as the pivot for each puzzle, i.e. the word that
 * gets subtracted. The game does not need this, but the explainer at the end
 * of a round names the transformation in a sentence, and the sentence differs
 * depending on whether the pivot was a gender, an age, or a place axis. */
window.PUZZLE_AXES = {
  gm: "gender",
  mother: "gender",
  aunt: "gender",
  niece: "gender",
  princess: "gender",
  queen: "gender",
  paris: "place",
  tokyo: "place",
  madrid: "place",
  winter: "temperature",
  ice: "temperature",
  library: "privateness"
};
