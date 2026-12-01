# Spec: how keybr's guided lesson teaches

Written before the keeb implementation, per `AGENTS.md` ("Clones and 'like X' apps: write
`docs/spec.md` with the original's actual algorithm"). This is a description of behaviour, read out of
[keybr.com](https://github.com/aradzie/keybr.com) at `master` on 2026-11-09. keybr is **AGPL-3.0**, so
nothing here is a copy of their code, data or wording: keeb reimplements the algorithm from this
document, and our corpus stays the MIT one described in `scripts/make-corpus.ts`.

Where I read it:

| File | What it decides |
| --- | --- |
| [keybr-lesson/lib/guided.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/guided.ts) | which letters are in the lesson, which one is focused, which words get generated |
| [keybr-lesson/lib/key.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/key.ts) | `LessonKey`: included / forced / focused, and the two confidences |
| [keybr-lesson/lib/target.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/target.ts) | `confidence = goal time-per-key / measured time-per-key` |
| [keybr-lesson/lib/settings.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/settings.ts) | the five guided knobs and their defaults |
| [keybr-result/lib/keystats.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-result/lib/keystats.ts) | how `bestTimeToType` is accumulated |
| [keybr-phonetic-model/lib/phoneticmodel.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/phoneticmodel.ts) | word generation from the n-gram table |
| [keybr-phonetic-model/lib/transitiontable.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/transitiontable.ts) | the table shape: context segment → next letter + frequency |
| [keybr-phonetic-model/lib/filter.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/filter.ts) | `codePoints` (allowed) + `focusedCodePoint` (mandatory) |
| [keybr-phonetic-model/lib/letter.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/letter.ts) | `frequencyOrder` / `weightedFrequencyOrder` |
| [keybr-phonetic-model/lib/censor.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/censor.ts) + [blacklist/](https://github.com/aradzie/keybr.com/tree/master/packages/keybr-phonetic-model/lib/blacklist) | runtime rejection of words the model invents |
| [keybr-generators/lib/generate-languages.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-generators/lib/generate-languages.ts) | how the model is trained off a frequency dictionary |
| [keybr-lesson/lib/dictionary.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/dictionary.ts) | real-word lookup by allowed letters and by focused letter |
| [keybr-lesson/lib/text/words.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/text/words.ts) · [text/fragment.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-lesson/lib/text/fragment.ts) | dedupe, capitals/punctuation, line length |

## 1. One lesson object, recomputed after every result

`update(keyStatsMap)` is a pure function of (settings, keyboard, stats). It returns a set of
`LessonKey`s, each flagged included / forced / focused. Nothing is remembered between calls: the whole
curriculum is re-derived from the history of results, so a lesson can never get stuck in a state the
numbers do not justify. `generate(lessonKeys, rng)` then turns that set into text.

keeb equivalent: `ladder(r, stats, targetCpm)` and `lesson(...)` are already pure and are recomputed at
every run boundary in `src/lesson/engine.ts`. That shape survives; only the rules inside change.

## 2. Letter order: frequency first, keyboard as a setting

`#getLetters()` sorts the model's letters into teaching order.

- default — `Letter.frequencyOrder`: by that letter's corpus frequency, descending; ties by code point.
  Frequencies come from the trained table, not from a hand-written list. The corpus is plain letters, so
  non-letter characters a layer contributes are ranked by `SYMBOL_ORDER` instead — see §14.3.
- `guided.keyboardOrder = true` — `Letter.weightedFrequencyOrder(letters, keyboard.weight)`, where
  `Keyboard.getCodePoints` gives weight **1 to home-row characters, 2 to top-row characters, 1000 to
  everything else**, and the sort keeps frequency as the tie-break. So keyboard order is not a fixed
  finger path: it is "the cheapest row first, most frequent letter within that row first".

There is no starting group of nine. The letters a learner begins with are simply the first six in that
order — in keeb's corpus that comes out as `e a s r t n` — enough letters to make words possible, which is
the actual reason a course needs a starting group. The six are a consequence of the data, not a constant:
`START_SIZE` says how many, and `frequencyOrder()` in `src/lesson/model.ts` says which.

## 3. Which letters are in the lesson

```text
minSize = 6
maxSize = minSize + round((letters.length - minSize) * guided.alphabetSize)   // alphabetSize ∈ [0,1], default 0
```

Then, walking the letters **in teaching order** and starting from an empty set:

| Condition, checked in this order                                | Action                                                                                             |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| fewer than `minSize` letters included                          | **include** — guarantee the alphabet floor                                                         |
| fewer than `maxSize` letters included                          | **force** — include, and mark it `isForced`                                                        |
| this letter's own `bestConfidence >= 1`                        | **include** — a letter you were once fast on is never taken away                                   |
| `recoverKeys` is **false** (default): every included letter's `bestConfidence >= 1` | **include** — the next letter arrives only when all the ones you already have have *each* been at goal at some point |
| `recoverKeys` is **true**: every included letter's *current* `confidence >= 1` | **include** — same gate, measured now instead of ever                                              |
| otherwise                                                      | leave it out; keep walking                                                                         |

Three properties worth naming, because they are the whole design:

1. **One at a time.** After the floor of six, the gate is checked against the included set *as it grows*,
   so a letter admitted by row 4 of the table immediately fails row 4's condition for the next letter —
   until that letter itself has been at goal. Letters arrive singly, in order.
2. **Unlock on best, not on now.** With the default, a letter that once hit goal confidence stops
   blocking, even if today's average has slipped. `recoverKeys` is the switch to the pessimistic version.
3. **No deadlocks.** The rule has nothing to do with rows, columns or fingers, so a letter that no word
   can be built from cannot stall the ladder: it is simply the weakest letter below target, which is
   exactly the letter the next section makes the learner practise.

`alphabetSize` is a "how much of the board do you want to be given at once" knob for people who want
letters forced in ahead of mastery. With the default 0, `maxSize == minSize` and the force branch is
unreachable.

## 4. Confidence, and "best" confidence

- `timeToType` — the key's smoothed time per stroke, in ms. It is an EMA with α = 0.1 (`makeFilter(0.1)`)
  over per-session aggregates, so one session moves it a tenth of the way.
- `bestTimeToType` — `min` of every `timeToType` that key has ever had, updated whenever a session record
  arrives with a positive time. It is monotone non-increasing: a key never loses its best.
- `confidence = speedToTime(targetSpeed) / timeToType = (60000 / targetCpm) / timeToType`, and
  `bestConfidence` is the same formula on `bestTimeToType`. `null` when there is no measurement, and
  `null` compares as 0 — an untouched key is never confident.

Note the unit: keybr's `targetSpeed` is **characters** per minute (default 175), and its own docs convert
to words by dividing by 5. This is already keeb's convention (`targetCpm`, `CHARS_PER_WORD`), so no
translation is needed.

Only "the key was measured this session" feeds `best`: an unmeasurable interval is skipped, not stored as
0. keeb has the same trap already documented in `src/stats/stats.ts` (`hasTiming`), so `bestMs16` must be
carried forward untouched by a stroke that produced no observation.

**keeb amendment — the trust floor (`TRUST_SAMPLES`, 32).** keeb has no session aggregate to earn `best`
from: the EMA updates per keystroke, and a brand-new key's first timed stroke *is* its whole mean (the cold
seed). Measured consequence: one lucky interval on a just-handed-out letter made it "at goal" permanently,
which stopped it blocking the next letter, and the ladder fired a letter per line in cascade. So `best` may
not be claimed before the mean has two alpha horizons of strokes behind it: `observe()` writes `bestMs16`
only once `samples >= TRUST_SAMPLES` (the first crossing records the mean as it stands then, and later
strokes may only lower it), and the legacy no-field fallback reads the mean only for a record that is
already trusted. A key under the floor claims nothing — on screen, on the wire (`keyStats` writes 0, and
`statsFrom` materialises a claim only for a trusted legacy record), and in the ladder (`bestConfidence`
returns 0).

## 5. The focused key

```text
weakest = included letters with confidenceOf(key) < 1, sorted ascending by confidenceOf
if (weakest.length) focus(weakest[0])
```

where `confidenceOf` is `bestConfidence` by default and `confidence` under `recoverKeys`. Exactly one
letter is focused, it is always a letter the learner already has, and it is the one that has never been
good enough. Focus is cleared if that letter gets excluded again.

The focused letter is not just a label. It is passed to the word generator as a **hard constraint**:
`new Filter(includedLetters, focusedLetter)` means every generated word, and every real word chosen from
the dictionary, contains it. The keyboard highlights it, and the lesson UI names it. So "practise the
weakest key" is not advice inside the lesson; it _is_ the lesson.

## 6. Word generation: the phonetic model

The model is a letter n-gram table trained on a word-frequency dictionary
(`generate-languages.ts`):

- `new TransitionTableBuilder(4, [space, ...alphabet])` — order 4, i.e. the last **3** symbols predict the
  next. Space is a symbol in the alphabet and stands for both word-start and word-end; two spaces in a row
  collapse to one.
- Each word contributes `count` passes over the chain (`normalizeCounts` first rescales counts so the
  rarest kept word is 1). Words shorter than 3 characters are not trained on at all.
- The dictionary is the top 10 000 words by count.
- Frequencies are then scaled per segment to sum to 255 and stored in bytes; a segment with no data is
  empty, which the generator treats as a dead end.

`nextWord(filter)` at runtime
([phoneticmodel.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/phoneticmodel.ts)):

1. Seed the word from `PrefixList`. If a letter is focused, walk the table to collect every prefix of
   length 1..3 that **contains** the focused letter and only allowed letters, and start from one of those
   at random; if none exist, start from the focused letter alone. With no focus, start from nothing.
2. Ask the table for the continuation of the last 3 symbols. Drop any candidate that is not an allowed
   letter (space is exempt from the filter — it is how a word ends).
3. Boost space by `1.3 ^ word.length` so longer words are progressively more likely to stop.
4. Sample a weighted next symbol. Space ⇒ the word is finished.
5. Dead end, or longer than 10 characters ⇒ restart from a new prefix, up to 5 attempts; after that the
   partial word is returned as-is.
6. A word shorter than 3 is not allowed to end: the space candidate is dropped until `minLength`.

The result is pronounceable gibberish — `rasen`, `tesha`, `nidar` — which is the point: the shape of
English keeps the lesson readable while the letter set stays exactly the unlocked one. Real English words
cannot be offered at 6 letters in any quantity (`rain`, `near`, `nears`, `saner` is about the whole list),
which is why keybr's default text is generated rather than selected.

keeb adaptation: our table is trained at **order 3** (last 2 symbols predict next) because our corpus is
4 000 words, not 10 000 with counts, and at order 4 most contexts would be empty. Missing contexts back
off to the 1-symbol context, then to the letter frequencies — and so does a context that offers nothing but
locked letters, which is the same dead end from the learner's side. Same generator loop.

Two things keybr gets from a 10 000-word dictionary with counts, we add explicitly (`phonotactics.ts`):

- **A prefix list, weighted by rank.** A generated word starts from the opening of a real corpus word
  (length 1..3, every letter unlocked, the focused letter inside it), so its first two or three letters are
  ones English actually opens a word with. Where a required letter lands inside the word is the model's
  business: dropping it into a slot picked at random is what produced `zdial` and `hcone`.
- **A phonotactic gate.** The corpus's own consonant runs — onsets, codas, and the prefixes of onsets, so a
  half-built cluster is not cut off — decide what the chain may add next and what it may stop at. A medial
  run may split into one syllable closing and the next opening (`-mp` + `-pr-`, as in `impress`). A doubled
  letter is legal exactly when the corpus doubles it: `ll`, `ee`, `tt` yes, `ii`, `uu`, `ww` no. Refusing
  every double was a rule the language does not have, and it pushed the model towards shapes nobody can
  read out loud.

## 7. Real words as a setting

`guided.naturalWords` (default **true** in keybr) selects the source of words:

- **off** → the phonetic model, above.
- **on** → `dictionary.find(filter)`, which is: every word in the index that (a) is built only from
  allowed letters and (b) — when a letter is focused — contains it, taken through a per-letter inverted
  index so the focused-letter list is found directly. Cut to 1 000 candidates.
- If that yields fewer than 15 words, top the list up with generated pseudo-words. If it yields none, use
  the literal `"?"` as a word rather than emitting an empty line.

That fallback is the answer to "the learner has 6 keys and wants real words": they get the handful of real
ones plus model words of the same letter set, instead of a blank screen.

keeb deviation: our default is **off** (generated). Michael's brief is generated words first, real words as
the opt-in, and it keeps the first screen honest about which keys are in play.

## 8. From a word stream to a line of text

- `uniqueWords` — if the generator repeats the previous word, try again, up to 3 attempts, then accept it.
  Repetition is the thing that makes a generated lesson feel broken.
- `mangledWords` — with probability `capitals` capitalise the word; with probability `punctuators` attach
  a weighted-random punctuation mark (`,` `.`, `!`, `?`, `;`, `:`, `'`, `"`, `-`); a hyphen joins two
  generated words. Defaults are 0 and 0, so the plain lesson is lowercase letters and spaces.
- `generateFragment` — keep appending words (each repeated `repeatWords` times, default 1) until the line
  reaches `100 + 100 * lesson.length` characters. Default line: about 100 characters, i.e. ~15 words.
- Space is always the separator, so the space bar is in every lesson from the first key.

## 9. Keeping the words clean

Two layers, because a probabilistic model can produce a word nobody trained it to intend.

1. **The dictionary**
   ([generate-languages.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-generators/lib/generate-languages.ts)):
   lowercase everything, keep only words the language's own character test accepts, drop duplicates, keep
   the top 10 000 by count, and require length ≥ 3 for the model (`> 2` for the word list). That single
   length rule is what removes the `don`, `isn`, `oh`, `ok`, `id`, `ha` fragments a raw subtitle dump is
   full of.
2. **The censor**
   ([blacklist/blacklist.ts](https://github.com/aradzie/keybr.com/blob/master/packages/keybr-phonetic-model/lib/blacklist/blacklist.ts)):
   at generation time, `nextWord` loops until the word is not in a per-language blacklist — ~525 English
   entries, stored character-scrambled (`scramble.ts`, an affine permutation) so the list does not read as
   a block of profanity in the repository. Model _training_ is not filtered; only output is.

keeb does the same two layers, with the plaintext list in `scripts/make-corpus.ts` (our repo has no
scanning problem to solve) plus a runtime rejector over the same roots for generated words. Our corpus
needs rules keybr does not: the source dump is TV subtitles, so contraction fragments (`don`, `didn`,
`gonna`, `outta`), interjections (`oh`, `uh`, `yeah`, `dude`) and lowercased names (`god`, `john`,
`mike`) all appear as "words".

## 10. Settings, side by side

| keybr (`guided.*`)                     | default         | keeb equivalent                                          |
| -------------------------------------- | --------------- | ---------------------------------------------------------- |
| — (hard-coded `minSize = 6`)           | 6               | `START_SIZE` in `src/lesson/ladder.ts`                   |
| `keyboardOrder`                        | false           | `keyboardOrder` — teach by row cost, then frequency      |
| `alphabetSize`                         | 0               | not implemented; no letters are forced in ahead of mastery |
| `recoverKeys`                          | false           | not implemented; keeb unlocks on best confidence, always   |
| `naturalWords`                         | true            | `realWords`, default **false**                           |
| `targetSpeed`                          | 175 cpm         | `targetCpm` (Settings → goal wpm × 5)                  |
| `length`                               | 0 (≈100 chars) | `WORDS_PER_LINE`                                         |
| `capitals` / `punctuators` / `repeatWords` | 0 / 0 / 1     | not implemented                                          |

The two switches keeb adds live in the per-layout `Settings` (`src/data/store.ts`) and in the
`app.thatsit.typing.settings` record, so they follow the learner between devices. What is deliberately not
there is the set of unlocked letters: that is a verdict about this learner's numbers, and storing it would
put a second, storable answer next to the one `ladder()` derives from stats that also sync.

The record's rules on a device that signs in and on a device that reloads differ on purpose:

- a **fresh login** (the OAuth redirect callback) adopts immediately — layout, goal, switches and
  progress under the adopted layout — because that is the moment the learner wants the account to be on
  screen. The adopt happens before the progress fold, so the record merges under the layout it selects.
  One exception: a device that carries local stats for the layout it opened on does not adopt — an
  adopt onto the record's layout would strand those numbers behind a board the device may never select
  again. The device keeps its own layout and progress, and the record still folds into it.
- a **plain reload** never adopts settings, so a reload cannot yank the board mid-typing; progress still
  folds under the layout on screen.

## 11. What keeb changes, and why

| keybr                                                  | keeb                                       | reason                                                                                                                     |
| ------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| per-session sample list, EMA recomputed client-side  | `bestMs16` stored in the key stat          | we store one aggregate per key, not a sample list; a `min` still merges across devices without double-counting anything |
| letters keyed by code point                            | letters keyed by **key id**, resolved through `Resolved.byChar` | geometry × keymap are separate: on a Colemak-DH board the lesson must teach positions, and `q` means a different finger depending on the keymap |
| full 104-key keyboard                                  | the keys this layout teaches (`key.taught`) | a Corne has no number row to order                                         |
| space is a symbol in the n-gram alphabet               | space is a separator, always allowed        | our keystrokes are attributed to a key id; the space bar appears in every line and proves nothing about the rest of the board (same reason `ladder.ts` already refuses to let it gate an unlock) |
| `Lesson` object held across a session, `update()` on each result | `ladder()` recomputed at each run boundary | unchanged in spirit; a line is the unit that exists in keeb                                  |
| focused letter drawn in the lesson header              | focus shown on the line, the keyboard and the progress list | one of our rules is "never convey state by colour alone", so focus needs a shape as well                     |

## 12. Behaviour this spec must be testable against

1. A learner with no practice at all gets exactly the 6 most frequent letters of the corpus, and the same
   6 again after a reload.
2. With `keyboardOrder` on, the first letters are the home row in frequency order, and no lower-row
   letter precedes an upper-row one.
3. The 7th letter arrives only when each of the letters already in the lesson has been at goal at some
   point; two letters never arrive in one run.
4. A letter whose current speed has dropped below goal but whose best was above it does **not** block the
   next letter, and is not the focus.
5. `focus` is the included letter with the lowest best confidence; with no data it is the first letter of
   the order; it is `undefined` only when every included letter has been at goal.
6. Every word in a generated line contains the focused letter and uses only unlocked letters.
7. Every unlocked letter appears in the line within a bounded number of runs, so no unlocked letter can
   sit unfocused and unpractised forever. A line forces every unlocked letter missing from its
   words, and forces the focused letter into those words too.
8. Generated words are pronounceable: every one contains a vowel, opens and closes its syllables with
   clusters the corpus itself uses, doubles a letter only where the corpus doubles it, and is not in the
   blocked list.
9. With `realWords` on, words come from the corpus; when fewer than 15 fit the unlocked letters, generated
   words top the list up instead of the screen going blank.
10. The corpus contains no profanity, no contraction fragment, no interjection and no proper name, and the
    same check runs over generated output.
11. A stroke with no measurable interval changes `samples` but never `bestMs16`.
11b. A key under the trust floor (`TRUST_SAMPLES` strokes) claims no `best`, however fast one stroke was:
    `bestConfidence` is 0, nothing is written to `bestMs16`, and the wire form carries no claim. Once the
    floor is met the claim is earned and stays monotone (§4).
12. Merging a progress record with itself does not change `bestMs16` (min is idempotent) and does not
    double `samples`.
13. The readout shows live session accuracy as `acc` = (chars − errors) / chars × 100, rounded to one
    decimal; it is hidden (null) before a session opens, after it closes, or while the session has typed
    0 chars.
14. The history panel shows per-day accuracy as `100 − errPct`; a day with sessions but no characters
    plots no accuracy point (acc = 0).
15. A finished line stays on screen with its letter states preserved (typed = dark, missed = red) until the
    learner presses space or Enter to start the next line. No "Line done" prompt is shown. Any other key on a
    finished line does nothing (no stat, no error). This is a keeb deviation from keybr: keybr flows straight
    into the next run, keeb holds the finished line so the learner controls the pace.
16. On a layered board the key the lesson is asking for is outlined in its layer's colour (the base layer
    uses the primary), the layer character on it renders enlarged at full opacity while its sibling glyphs
    dim, and the key that opens the layer wears a dashed ring in the same colour -- plus one `hold <layer>
    · <key>, press <char>` line under the board (§14). None of this exists on a built-in board, which
    draws exactly the markup it drew before layers did. One later amendment rides on every board: control
    names print as keycap symbols (Enter "⏎", Backspace "⌫") because the words never fitted a
    thumb (§14.4); "same markup" means same structure, not the same word in an old label.

## 13. Daily time goal (not from keybr)

The day belongs to keeb, not to the clone, so it is specified here rather than against keybr's code:

1. Today's minutes are keystroke time: each gap between consecutive keystrokes counts, capped at 10
   seconds, and so does at most a cap's worth of the silence after the last one. Idle with the tab open
   is never practice, and the bar stalls within ten seconds of the fingers leaving the keyboard.
2. The minutes come from a local daily tally (`daily` store), never from the synced session rows: a
   signed-out device has no session rows, and the bar must read correctly before any sync has run.
   The two sources are deliberately not merged, so a session charged to the tally is not also counted
   from the repo.
3. The bar shows the open session's keystroke time immediately, so it moves while typing and freezes
   at the cap when typing stops; the closed part is charged once, at `SessionRecorder.end()`, whether or
   not it reaches a repo. The fold lands in memory before the write is attempted, so a tab torn down
   mid-write still shows the minutes. The synced session record still carries the full span — the
   history chart's speed maths needs the wall clock, and only the day tally uses the capped sum.
4. The goal in minutes lives in a browser-wide localStorage slot, not in the per-layout settings —
   the tally it measures is device-wide — and never on the wire: `settingsRecord` keeps carrying
   exactly the fields it carried before. 0 hides the bar.
5. The keyboard visibility is the same kind of slot: a browser-wide localStorage key
   (`keeb:keyboardVisible`), never on the wire, never per-layout — it is a display preference, not
   a curriculum one. It hides the board (focus ring, active key and route light on it) and the
   layer hint line together; the readout, the line, the daily bar and the aside's progress rows
   stay. The shipped default is visible, and any unrecognised stored value answers visible.
6. The tally keeps 7 local calendar days and the bar reads only today, so a stale row cannot stack a
   second charge onto a session already counted. `chargeDaily` reads, folds and writes in one IndexedDB
   transaction, so a second tab's charge is added to, never overwritten by, this one's wholesale write.

## 14. Layered keymaps (not from keybr)

A MoErgo keycap export can carry more than one layer. What keeb does with the extra layers:

1. Import keeps every layer. `keymapFromKeycap` returns the file's own layer indices in `layers` (each
   indexing its characters by key id, `&trans` contributing nothing) and the layer-opening keys in
   `layerKeys`, found through `&lt`/`&mo`/`&df` bindings including custom hold-tap behaviours declared in
   `custom_defined_behaviors`. A modifier wrapper is read by what it types: an `LS`/`RS` wrapper yields
   the shifted character (`&kp LS(N9)` is "(", the shift being the point; capitals rejoin their letter's
   route, and `SINGLE_QUOTE` is the same key as `SQT`), while a control wrapper anywhere in the chain --
   `LC`, `LG`, `LA` -- is a shortcut that types nothing: no character, no route (`&kp LG(Q)` quits an
   app; it must never teach "q"). A hold-tap's tap half names its key too: `&lt 1 RET` makes that
   thumb an Enter key on the board and in the hint, whatever the shipped geometry labels it -- and the
   full name travels in the shared layout record, unclipped. A layer that only opens (an all-shortcut
   Fn) is kept for its ring's label.
2. One route per character. Each typable character is taught at exactly one (key, layer): taught rows
   beat untaught, then the shortest reach from the home row, then the lower layer, then the file's own
   order. Digits therefore live on the nav layer at home-row positions, not on the number row they share
   the character with. The route's key id is `keyId` on the base layer and `keyId.<layer>` above it --
   and that suffix is the stat id, so a letter and a digit on the same plastic keep separate numbers and
   every figure stored before layers keeps meaning the same thing.
3. The ladder teaches layer characters after the alphabet: candidates are the taught base letters (as
   always) plus every character whose route is on a layer. Inside that band the order is measured, not
   code-point: `SYMBOL_ORDER` (`scripts/make-symbols.ts`, character counts over CC BY-SA Wikipedia
   extracts, generated not hand-edited) ranks what written English actually prints — comma and
   period first — and characters the sample never printed (a glyph no source page used —
   routes are single characters, so there is nothing else to rank) keep the
   code-point order at the very tail. Inside a line they appear as their own
   one-character words, the focused one at least twice, and a weak route earns an extra appearance.
   Words are still spelled only from letters -- a layer character cannot be spelled.
4. Every layer's character prints on the same keycap, colour-coded (`--chart-2/3/4` by layer index, never
   `--chart-1`, which competes with the lit key's `--primary`), with a legend row naming each colour.
   A key that opens a layer wears that layer's colour on its own outline (the route light and the struck
   fill win when both would apply). Control names shrink to keycap symbols on the face -- Enter draws
   "⏎" and Backspace "⌫" -- while the hint line and the stats keep spelling them out.
   The route light is an outline, never a fill: the fill lane stays reserved for the key that was just
   struck (§12.16), so the struck-key contract from §12 is unchanged. Keycaps draw with a gutter: every
   face is inset 4 units from its cell, so neighbours never touch, and the focus and way-there rings sit
   8 units in -- inside the face, not across the channel. A space is the space bar on every
   layer: layer `SPACE` bindings route nowhere and draw nothing.

## 15. Orphaned layout data (not from keybr)

Deleting a layout file deletes the layout row — never the numbers. A stats or settings row whose
`geometry+keymap` pair no longer resolves is orphaned: the app cannot show it, but it is not data the
learner typed away. The settings dialog offers a repair for it, in the same layout-files group:

1. On every layout mutation (import, remove, adopt) and at boot, the page scans the stats and settings
   stores and lists every key whose geometry or keymap no longer exists (shipped or imported). Each
   orphan row shows the raw key and a board and a keymap selector — defaulting to the current
   selection, and the learner's pick is kept across renders. A pick that points at a board or keymap
   which no longer exists falls back to the current selection. Folds are serialized: while any fold is
   in flight, every row's button is disabled and a fold that is already running makes the next call a
   no-op, so two folds can never race on the same target. A fold failure keeps the row and the pick,
   and says so in the dialog.
2. Folding one rewrites its stats into the chosen board+keymap pair: the target's own numbers and the
   orphan's both survive a merge (`mergeAll`), so nothing that was ever typed is lost, and the orphan
   rows are deleted afterwards. The merge, the settings carry and the orphan deletes happen in one
   transaction, so a failure cannot split a fold across two states. An empty merge writes no stats
   row. The orphan's settings row is carried over only when the target has no settings row of its own —
   a live settings row is never overwritten by a deleted layout's. The carried row is rewritten to name
   the target.
3. The merge is local. The PDS record for the deleted layout and the sync bookkeeping
   (`progressSeen` / `progressRkeys`) are never re-pointed, never deleted — the remote records stay
   exactly as they are, so a re-import or a sync that finds them behaves the same way it did before.

## 16. Diagnostics export (not from keybr)

The settings dialog's account group carries a **Copy diagnostics** button. It builds a JSON snapshot of
what this browser holds and puts it on the clipboard, with no typed text anywhere in it — no letter or
word the learner typed is carried in the snapshot, and no layout name is carried either — so a learner
can paste it into a bug report without leaking what they typed. Every entry is a key, a count or a
stamp, except each layouts row, which also carries one of two fixed kind labels (`geometry` /
`keymap`). The snapshot has exactly six fields:

1. `generatedAt` — the copy time, in ms since the epoch.
2. `stats` — one row per stats key in the store, with its letter-row count, total samples and total
   errors, and `lastUpdated: null`. A stats row carries no timestamp today, so that field is honestly
   null rather than invented.
3. `settings` — one row per settings key, `lastUpdated: null` for the same reason.
4. `history` — one row per layout the history store holds sessions for, with session count, total
   chars and ms, and `lastUpdated` from the newest session's `atMs` (0 for a session whose rkey does
   not parse).
5. `layouts` — every geometry and keymap the app can select (shipped and imported), with key counts.
   Names are deliberately absent: layout ids (`go60`, `qwerty`, …) are the keys. One caveat: an
   imported layout's id is derived from its filename — `import:<slug>`, hyphens for anything that is
   not a word character — so the slug may carry the words of the file that was uploaded (a file
   named `hymnal-page.json` surfaces as `import:hymnal-page`). That is the id, nothing beyond it,
   and the whole point of the field being there.
6. `sync` — the bookkeeping row: `lastPull`, `settingsLocalAt`, outbox length, `progressSeen` as
   letter-row counts per layout, and the raw `progressRkeys` / `layoutRkeys` maps.

The button is offline-safe: it reads IndexedDB only and works signed out. A failure (a blocked
clipboard, a store that rejects) is reported as a line in the dialog, never as an exception escaping
the render path.

## 17. Layout pairings (not from keybr)

The settings dialog lists every layout pairing the device knows — every local stats/settings key plus every layout and progress record the PDS holds, merged by key — with the usage that is associated with it, so a learner can see which pairing is the one keeping pace.

1. **Usage.** Usage is the local stats samples when a local stats row exists — the PDS progress record holds exactly the bytes this device pushed, so summing the two counts this device's own strokes twice — otherwise the PDS progress record's samples. A pairing whose local stats, settings and history rows are all gone is skipped outright: its only remaining evidence is stale PDS records that are not the learner's to act on. Session counts are shown as context (from the fresh pull only — the local history cache is a copy of the same records) but never counted — a session's chars are the same strokes as the cumulative progress record, and counting both would double-count the same work.
2. **The most-used rule.** The pairing with the highest usage wins; a tie breaks to the row that appears first in report order (usage descending, then key ascending); if no pairing has any usage, nothing is marked. The most-used pairing is never deleted.
3. **The delete contract.** A non-most-used, non-active pairing offers a Delete button. The confirm sheet, before any deletion runs, shows, per pairing: local rows (stats, settings, history count, and whether each of the board and map files goes or stays) and the exact PDS rkeys that will be deleted (layout record, progress record, session rkeys from a fresh pull). Deleting a pairing removes: the local stats/settings/history rows; the PDS progress record and the PDS session records; and the bookkeeping (progressSeen, progressRkeys, layoutRkeys and the outbox) so a later pull does not resurrect the deleted records. The most-used and active pairings are never deleted. A pairing does not own its halves: a key is `<geometry>+<keymap>` and either half can be shared on its own (`shared:<rkey>+import:<file>`). A shared board or keymap file is deleted only when no other known pairing — the one on screen included — uses that half; the shared layout's PDS record is deleted only when neither half of any other pairing names it and the fresh pull holds it; an imported or shipped half is never deleted. Two pairings on one shared board are labelled by both halves so they read differently.
4. **Publishing carries the local work forward.** Publishing a layout moves the local pairing's stats and settings into the adopted layout's identity (`shared:<rkey>+shared:<rkey>`) — moved, not duplicated — then selects the adopted layout with a fresh load, ends the live session under the adopted pairing so its record lands in the shared pairing, and syncs: the carried settings record (shared ids, carried values) and any queued sessions land under the shared pairing. The carry also purges everything the sync bookkeeping knows about the local pairing (its outbox rows are rewritten to the shared identity; its progress-rkey and progress-seen entries are dropped; its layout-rkey is kept, so publishing the same local pairing again rewrites the one layout record and merges the new numbers into the shared row instead of minting a duplicate) and deletes its cached history rows, and stamps the settings memory so the trailing sync pushes the carried settings — the PDS records themselves are never deleted automatically; the explicit per-confirm deletion path is the only PDS delete. A later pull must never show progress for the local pairing again. Carried numbers are pushed as the shared pairing's progress record at publish even when no session was open. Republishing an already-shared layout is a no-carry republish: the local stats and settings are left alone, the carry is skipped, and only the settings record and (non-empty) session records are pushed under the shared pairing.

`test/pairings.test.ts` pins 1–3, `test/account.test.ts`'s publish block pins 4.
