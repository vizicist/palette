# Evaluating random patches

In **Global** parameters, choose **global.interestalgorithm** to set what
**Rand Seek** looks for. All six algorithms judge visual output. Sound is
excluded from the score. The same **global.interestlevel** applies to every
mode. Higher values are more selective. The factory setting is 0.80.

You can change both settings beside **Rand One** on any parameter page with
Rand buttons. Use the dropdown to choose the algorithm and the **Level**
slider to set the threshold. During **Rand Seek**, changing the algorithm
tests the same candidate again. Moving the slider changes the threshold
used when the current test finishes.

| Algorithm | What earns a high score | Optional first check | Full test |
| --- | --- | ---: | ---: |
| **painting** (default) | A visible mark that follows the cursor closely, even with a sparse brush | 1.35 s | 5.4 s |
| **color** | Strong colors with varied hues, harmonious combinations and balanced detail | 1.35 s | 5.4 s |
| **geometry** | Reflections or rotations, clear edges and balanced shapes | 1.35 s | 5.4 s |
| **motion** | Marks that remain visible and keep changing after the finger lifts | 0.675 s | 5.7 s |
| **multitouch** | Both fingers independently affect the image while held down together | 1.275 s | 5.1 s |
| **discovery** | A visually rich, responsive result with settings different from saved Patch presets | 1.275 s | 8.1 s |

These are the programmed waits. Display capture, processing and polling add
some time. The full test includes the first check.

In the Visual and Effect parameter lists, **Rand Seek** tries up to ten
candidates and keeps the first that passes. If none pass, the last draw stays
active. Press **Rand Seek** again to stop on the current settings.
**Rand One** applies one candidate without scoring it. In other categories
both buttons apply one draw.

When a candidate passes or you press **Rand Seek** again to stop early,
Palette suggests an unused name based on the current colors, shapes or
active effects. Choose **Save Visual Preset** or **Save
Effect Preset** for the current category, or **Save Full Patch** to include
the other settings on the pad. In all-pads mode, the source is pad A.
**Edit Name** opens the keyboard. **Don’t Save** keeps the settings live
without writing a file. These saves never replace an existing preset.

`global.randeffectcount` controls how many distinct effect plugins a random
patch uses (0–10, default 3). Each selected plugin is enabled in one effect bank.
Effects held on with **R** disabled keep their slots, even at zero. The
remaining slots are filled from the available plugin types.

The recent built-in effect additions, including Invert RGB, participate in
this selection pool. Their controls have explicit Rand ranges while preserving
their full manual ranges and bypassed startup defaults. Particle System uses
16–64 particles, 0.8–3.5-second lifetimes, and automatic spawning. Black-background
switches stay off and Stripper's background alpha stays transparent during Rand.

For a complete random patch, randomize Visual and Sound as well as Effect.
Visual uses Palette's configured Rand ranges and current shape choices. Sound
selects a registered synth and controller style, then randomizes ordered MIDI
pitch and velocity ranges. Both are saved with the effects in each accepted
patch. Synthetic visual evaluation is silent; saved patches have sound enabled.

String parameter definitions can include a `randchoices` array to restrict Rand
to a subset of their valid options. The list must be nonempty and contain valid,
distinct strings. It enables randomization even if `randmax` is omitted. Without
`randchoices`, the existing string Rand rules apply; a nonempty `randmax` still
pins a specific value. Manual choices and preset loading keep the full enum.

`visual.shape` currently uses `"randchoices": ["line", "circle", "square", "triangle"]`.

## How the tests work

By default, Rand Seek evaluates all four strokes. Enable
**global.interestquickreject** in Global parameters to let the first
stroke screen out candidates with no detectable response or
whose score would still fall short even with perfect remaining strokes.
In all-pads mode, this first check uses pad A. A promising candidate
continues with the remaining three strokes. Only a full test can pass.
Discovery compares the saved library during the remaining strokes, so
only unusually long scans add time.

`global.interest_eval` returns an evaluation ID and draws four controlled strokes at separated positions,
covering horizontal and vertical movement in both directions. For each cursor
position, the evaluator captures background motion before moving
the cursor and then captures the response. It measures how much visible change
is concentrated around the new stroke segment, subtracting the overlap that
fullscreen animation would receive by chance. The existing cursor scale and
offset settings are included when predicting the position on the output monitor.
Each stroke starts with cleared patch graphics so persistent marks from a prior
test cannot hide the new response. In all-pads mode each pad gets one stroke
or one pair of strokes.

New marks can be light or dark. Fading earlier marks and independent background
motion are discounted. Sparse, controllable brush marks can pass without filling
the screen with texture. Randomly placed output, fixed central animation, and
fullscreen flashes score poorly.

Painting uses the original brightness-based score for each sample,
`response × localization × (0.90 + 0.10 × appearance)`, averaged across
the twelve samples. The other modes use RGB captures at 128 × 128 pixels.
They discount idle motion and measure contrast, edge detail, the distribution
of visual weight across the screen and excessive high-frequency noise.
These are estimates of visual appeal. A person may prefer a different result.

Color measures the variety of saturated hues and the fit to analogous,
complementary and triadic palettes. Geometry tests horizontal and vertical
reflection and quarter- and half-turn symmetry after removing the mean color.
Motion and Discovery sample the output again 225 ms and 750 ms after each release.
It measures how much of the mark survives and whether it continues to change
across both intervals. Multitouch alternates two fingers moving along
separated paths, giving each pair the weaker finger's score.

Discovery combines all of those measurements with the distance to the
nearest saved Patch. Presets have no rendered previews, so this is an
estimate using Visual and active Effect settings. A change to sound or
a bypassed effect earns no novelty. A duplicate earns zero. For all pads,
the nearest distances are averaged. The search reads saved files without
loading them onto the pads.

After two passes and two failures in Discovery, visual features that scored
higher in accepted results get a little more weight. Each weight changes by
at most 25% before normalization. This uses automatic results from the current
engine session. A new Discovery threshold starts a fresh history. No captured
images are saved, and parameter draws remain random.

## API and setup

`global.interest_score` reports the evaluation ID, `algorithm`, `score`,
`appearance`, `painting`, `visual`, `level` and `accepted`. The `visual` object
reports the new measurements, with zeroes for untested features. Only
completed Discovery tests report `novelty`. A quick rejection returns
`accepted: false`, a score of zero and an `earlyRejection` reason.
Quick rejections do not affect Discovery's adaptive weights.
`global.interest_cancel` stops the evaluation identified by its `evaluation` argument.

The threshold ranges from 0 to 1. A score of zero always fails. Use
`accepted` for batch evaluation so the same rule applies as in the GUI.

Use `global.interestmonitor` to select the actual Resolume output monitor. The
comparison assumes that output fills the monitor and uses Palette's normal
coordinate orientation. For batch evaluation, disable attract mode, silence and
clear the other pads, and evaluate each candidate. Confirm initial passes with a
second test, then restore the previous state afterward. Save only candidates
that pass both tests, using the next unused `!!!X001`,
`!!!X002`, and so on, with three digits and leading zeroes. Existing saved patches
are not automatically re-evaluated.
