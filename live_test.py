#!/usr/bin/env python3
"""Run both prompts against the live Gemini API and validate what comes back.

    python3 live_test.py [--no-grounding] [--model=NAME]

Reads the key from ~/.config/macro-bridge/gemini_api_key. Uses a fixed downtown
San Francisco location, not yours.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

import gen
import prompts
import validate

KEY_FILE = os.path.expanduser("~/.config/macro-bridge/gemini_api_key")
LAT, LNG = (float(x) for x in gen.STUB_LOCATION)


def call(body, key, tries=4):
    data = json.dumps(body).encode()
    for attempt in range(tries):
        req = urllib.request.Request(prompts.API_URL, data=data, headers={
            "x-goog-api-key": key, "Content-Type": "application/json",
            "Api-Revision": prompts.API_REVISION})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            message = json.load(e).get("error", {}).get("message", "")
            if e.code == 503 and attempt < tries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            raise SystemExit("HTTP %d: %s" % (e.code, message[:300]))


def main(argv):
    grounded = "--no-grounding" not in argv
    model = next((a.split("=", 1)[1] for a in argv if a.startswith("--model=")), "gemini-3.5-flash-lite")
    key = open(KEY_FILE).read().strip()
    failed = False

    for meal in (gen.STUB_MEAL, "half a large pepperoni pizza and a pint of IPA at Tony's Pizza Napoletana",
                 'the "lunch special" pad thai w/ tofu, ate about 2/3'):
        start = time.time()
        clean = "".join(" " if c in '"\\' or ord(c) < 32 else c for c in meal)
        response = call(prompts.body(prompts.LOG_MEAL, clean, LAT, LNG, model, grounded), key)
        food = validate.extract_json(validate.output_text(response))
        errs = validate.food_errors(food)
        failed = failed or bool(errs)
        print("%s  %.1fs  %s" % ("FAIL" if errs else "ok  ", time.time() - start, meal))
        print("      ", food.get("name"), food.get("icon"), food.get("nutrients"), errs or "")

    start = time.time()
    summary = "".join(" " if c == '"' else c for c in "Saved: Nov 30, 2026 at 1:05 PM\n" + gen.STUB_SUMMARY)
    user = "Now: Nov 30, 2026 at 6:10 PM. Last summary from my tracker: " + summary
    response = call(prompts.body(prompts.SUGGEST, user, LAT, LNG, model, grounded), key)
    menu = validate.extract_json(validate.output_text(response))
    errs = validate.menu_errors(menu)
    failed = failed or bool(errs)
    print("%s  %.1fs  suggestions (950 kcal, 85 g protein left)" % ("FAIL" if errs else "ok  ", time.time() - start))
    for label in menu:
        print("      ", label)
    for e in errs:
        print("       !", e)
    print("step types seen:", sorted({s.get("type") for s in response.get("steps", [])}))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
