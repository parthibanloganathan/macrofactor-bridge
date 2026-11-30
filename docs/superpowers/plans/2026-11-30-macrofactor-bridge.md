# MacroFactor Bridge Implementation Plan

**Goal:** Two iPhone Shortcuts that estimate restaurant meals with Gemini + Google Maps grounding, log them to MacroFactor, and suggest nearby meals that fit the day's remaining macros.

**Architecture:** No server. A Python generator (`gen.py`) writes each Shortcut as a property list and signs it with macOS `shortcuts sign`. Each Shortcut calls the Gemini Interactions API directly and passes the model's JSON to MacroFactor's official `Log by JSON` action (`com.sbs.diet.QuickAddFoodJSONIntent`), which shows its own confirm screen and returns today's summary.

**Tech stack:** Python 3.9 stdlib (`plistlib`, `unittest`, `urllib`), macOS `shortcuts` CLI, Gemini Interactions API (`POST /v1beta/interactions`, `Api-Revision: 2026-05-20`).

## Design (approved 2026-11-30)

- **Log Meal:** ask for a description, get location, call Gemini with the `google_maps` tool, extract the JSON object from the reply, hand it to `Log by JSON` with `confirmParsing` on, cache the returned summary, show what is left today.
- **What Can I Eat:** read the cached summary, get location, ask Gemini for 3-4 nearby orders that fit, pick one from a list, log it the same way.
- Approaches considered: Claude app + hosted MCP connector (rejected: server, tap-to-confirm notification); Gemini app's "Ask Gemini" action under the consumer subscription (rejected: returns an empty result to the Shortcut, tested on device); direct API key (chosen).

## Global constraints

- Food JSON must satisfy MacroFactor's spec (github.com/MacroFactor/apple-shortcuts): required `source`, `icon`, `name`, `nutrients`, `serving`; `energy` in kcal, macros in grams; `icon` from the published list; `source` is `macro-bridge`.
- No structured-output mode: the docs do not list Maps grounding among tools combinable with it, so the reply is parsed with a `{...}` regex.
- User text is stripped of `"`, `\` and control characters before it is placed in the request body.
- The API key lives only in the Shortcut (import question), never in this repo.

## Known limits

- Entries log at run time; no backdating.
- "What Can I Eat" reads the summary cached by the last Shortcut log. Food logged directly in the app since then is not reflected. Fix: swap in MacroFactor's own summary action once its identifier is known.

## Tasks

1. `prompts.py` + `validate.py`: system instructions and a validator for MacroFactorFood JSON. Test: `tests/test_validate.py`.
2. `gen.py`: build both Shortcut plists. Test: `tests/test_gen.py` (every variable reference resolves to an earlier action, MacroFactor descriptor exact, request body template is valid JSON once placeholders are filled).
3. `live_test.py`: run both prompts against the live API and validate the output.
4. Sign into `dist/`, import on the Mac with the MacroFactor action stubbed to check the non-MacroFactor steps, then hand off for the phone test.
