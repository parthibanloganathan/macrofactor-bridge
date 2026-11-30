"""Check JSON against MacroFactor's Log by JSON spec, and pull JSON out of model replies."""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))


def _lines(name):
    with open(os.path.join(HERE, name)) as f:
        return {line.strip() for line in f if line.strip()}


ICONS = _lines("icons.txt")
NUTRIENTS = _lines("nutrients.txt")
REQUIRED = ("source", "icon", "name", "nutrients", "serving")
# Same pattern the Shortcut's Match Text action uses.
JSON_OBJECT = re.compile(r"\{[\s\S]*\}")


def extract_json(text):
    """Return the outermost {...} in a model reply, parsed. Raises ValueError."""
    m = JSON_OBJECT.search(text or "")
    if not m:
        raise ValueError("no JSON object in reply: %r" % (text or "")[:200])
    return json.loads(m.group(0))


def output_text(response):
    """Concatenate text blocks from every step of an Interactions API response."""
    out = []
    for step in response.get("steps", []):
        for block in step.get("content") or []:
            if isinstance(block, dict) and "text" in block:
                out.append(block["text"])
    return "".join(out)


def food_errors(food):
    """List of problems that would make MacroFactor reject or mis-log this food."""
    if not isinstance(food, dict):
        return ["food is not an object"]
    errs = ["missing %s" % k for k in REQUIRED if k not in food]
    if "icon" in food and food["icon"] not in ICONS:
        errs.append("unknown icon %r" % food["icon"])
    if not isinstance(food.get("name", ""), str) or not food.get("name", "x").strip():
        errs.append("empty name")
    nutrients = food.get("nutrients")
    if isinstance(nutrients, dict):
        for key in ("energy", "protein", "carbs", "fat"):
            if key not in nutrients:
                errs.append("nutrients missing %s" % key)
        for key, value in nutrients.items():
            if key not in NUTRIENTS:
                errs.append("unknown nutrient %r" % key)
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                errs.append("nutrient %s is not a number: %r" % (key, value))
            elif value < 0:
                errs.append("nutrient %s is negative" % key)
        if not errs:
            macro_kcal = 4 * nutrients["protein"] + 4 * nutrients["carbs"] + 9 * nutrients["fat"]
            if nutrients["energy"] > 0 and not 0.7 <= macro_kcal / nutrients["energy"] <= 1.3:
                errs.append("energy %s does not match macros (%s kcal)" % (nutrients["energy"], macro_kcal))
    elif "nutrients" in food:
        errs.append("nutrients is not an object")
    serving = food.get("serving")
    if "serving" in food and serving not in ("one", "per100Grams", "per100ML") and not isinstance(serving, dict):
        errs.append("invalid serving %r" % (serving,))
    return errs


def menu_errors(menu):
    """Problems with a What Can I Eat reply: {label: food, ...}."""
    if not isinstance(menu, dict) or not menu:
        return ["menu is not a non-empty object"]
    errs = []
    for label, food in menu.items():
        if "." in label:
            errs.append("label contains a period (breaks Shortcuts key lookup): %r" % label)
        errs += ["%s: %s" % (label, e) for e in food_errors(food)]
    return errs
