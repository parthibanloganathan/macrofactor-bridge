import json
import os
import plistlib
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import gen
import prompts
import validate

GOOD = {"source": "macro-bridge", "icon": "saladBowl", "name": "Bowl, Chipotle",
        "nutrients": {"energy": 700, "protein": 45, "carbs": 70, "fat": 25}, "serving": "one"}


def refs(node):
    """Every action-output reference anywhere inside a parameter tree."""
    if isinstance(node, dict):
        if node.get("Type") == "ActionOutput":
            yield node["OutputUUID"]
        for v in node.values():
            yield from refs(v)
    elif isinstance(node, list):
        for v in node:
            yield from refs(v)


def request_text(shortcut, fill):
    """The request body an action list would send, with each variable replaced by fill."""
    for a in shortcut.actions:
        p = a["WFWorkflowActionParameters"]
        if p.get("CustomOutputName") == "Request":
            return p["WFTextActionText"]["Value"]["string"].replace(gen.OBJ, fill)
    raise AssertionError("no Request action")


class ValidateTests(unittest.TestCase):
    def test_good_food_passes(self):
        self.assertEqual(validate.food_errors(GOOD), [])

    def test_missing_and_bad_fields_are_reported(self):
        bad = dict(GOOD, icon="tacoBell", nutrients={"energy": "700", "protein": 45, "carbs": 70, "fat": 25})
        del bad["source"]
        errs = " ".join(validate.food_errors(bad))
        for expected in ("missing source", "unknown icon", "not a number"):
            self.assertIn(expected, errs)

    def test_energy_must_roughly_match_macros(self):
        bad = dict(GOOD, nutrients={"energy": 200, "protein": 45, "carbs": 70, "fat": 25})
        self.assertIn("does not match macros", " ".join(validate.food_errors(bad)))

    def test_extract_json_strips_fences_and_prose(self):
        reply = "Here you go:\n```json\n%s\n```\nEnjoy." % json.dumps(GOOD)
        self.assertEqual(validate.extract_json(reply), GOOD)
        with self.assertRaises(ValueError):
            validate.extract_json("I could not find that restaurant.")

    def test_output_text_skips_steps_without_content(self):
        response = {"steps": [{"type": "thought", "signature": "x"},
                              {"type": "model_output", "content": [{"type": "text", "text": "a"},
                                                                   {"type": "text", "text": "b"}]}]}
        self.assertEqual(validate.output_text(response), "ab")

    def test_menu_rejects_labels_with_periods(self):
        self.assertEqual(validate.menu_errors({"Chipotle: bowl (700 kcal, 45P 70C 25F)": GOOD}), [])
        self.assertTrue(validate.menu_errors({"St. Mark's: bowl": GOOD}))

    def test_prompt_icons_are_all_real(self):
        self.assertEqual([i for i in prompts.ICONS if i not in validate.ICONS], [])


class GeneratorTests(unittest.TestCase):
    def all_variants(self):
        for build in (gen.log_meal, gen.what_can_i_eat):
            for stub in (False, True):
                yield build(stub=stub)

    def test_every_reference_points_at_an_earlier_action(self):
        for s in self.all_variants():
            seen = set()
            for a in s.actions:
                p = a["WFWorkflowActionParameters"]
                for u in refs({k: v for k, v in p.items() if k != "UUID"}):
                    self.assertIn(u, seen, a["WFWorkflowActionIdentifier"])
                seen.add(p["UUID"])

    def test_request_body_is_valid_json_with_numeric_location(self):
        for s in self.all_variants():
            body = json.loads(request_text(s, "12.5"))
            tool = body["tools"][0]
            self.assertEqual(tool["type"], "google_maps")
            # Real variants get the filled variable; stub variants carry fixed coordinates.
            self.assertIsInstance(tool["latitude"], float)
            self.assertIsInstance(tool["longitude"], float)
            self.assertFalse(body["store"])

    def test_first_action_holds_the_key_and_feeds_the_header(self):
        s = gen.log_meal()
        first = s.actions[0]
        self.assertEqual(first["WFWorkflowActionIdentifier"], "is.workflow.actions.gettext")
        post = next(a for a in s.actions if a["WFWorkflowActionIdentifier"] == "is.workflow.actions.downloadurl")
        headers = post["WFWorkflowActionParameters"]["WFHTTPHeaders"]["Value"]["WFDictionaryFieldValueItems"]
        key_header = next(h for h in headers if h["WFKey"]["Value"]["string"] == "x-goog-api-key")
        self.assertEqual(list(refs(key_header)), [first["WFWorkflowActionParameters"]["UUID"]])
        self.assertEqual(s.plist()["WFWorkflowImportQuestions"][0]["ActionIndex"], 0)

    def test_macrofactor_action_matches_the_published_sample(self):
        for build in (gen.log_meal, gen.what_can_i_eat):
            mf = [a for a in build().actions
                  if a["WFWorkflowActionIdentifier"] == "com.sbs.diet.QuickAddFoodJSONIntent"]
            self.assertEqual(len(mf), 1)
            p = mf[0]["WFWorkflowActionParameters"]
            self.assertEqual(p["AppIntentDescriptor"], {
                "AppIntentIdentifier": "QuickAddFoodJSONIntent", "BundleIdentifier": "com.sbs.diet",
                "Name": "MacroFactor", "TeamIdentifier": "QWPVJ94SN8"})
            self.assertIs(p["confirmParsing"], True)
            self.assertEqual(len(list(refs(p["json"]))), 1)

    def test_stub_variants_have_no_macrofactor_or_prompts(self):
        for build in (gen.log_meal, gen.what_can_i_eat):
            ids = [a["WFWorkflowActionIdentifier"] for a in build(stub=True).actions]
            self.assertFalse([i for i in ids if i.startswith("com.sbs.diet")
                              or i in ("is.workflow.actions.ask", "is.workflow.actions.getcurrentlocation")])

    def test_unsafe_pattern_removes_what_would_break_the_body(self):
        # Python has no \p{Cc}; check the equivalent class so the intent is pinned.
        pattern = gen.UNSAFE.replace(r"\p{Cc}", r"\x00-\x1f\x7f")
        cleaned = re.sub(pattern, " ", 'the "big" one\\\nwith fries\t')
        json.loads('{"input": "%s"}' % cleaned)

    def check_refs(self, s):
        seen = set()
        for a in s.actions:
            p = a["WFWorkflowActionParameters"]
            for u in refs({k: v for k, v in p.items() if k != "UUID"}):
                self.assertIn(u, seen, a["WFWorkflowActionIdentifier"])
            seen.add(p["UUID"])
        plistlib.loads(plistlib.dumps(s.plist(), fmt=plistlib.FMT_BINARY))

    def states(self, s):
        return [(a["WFWorkflowActionParameters"].get("target", {}).get("value"),
                 a["WFWorkflowActionParameters"]["calculation"]) for a in s.actions
                if a["WFWorkflowActionIdentifier"] == "com.sbs.diet.GetNutritionStateAppIntent"]

    def totals_body(self, s):
        text = next(a["WFWorkflowActionParameters"]["WFTextActionText"]["Value"]["string"]
                    for a in s.actions
                    if a["WFWorkflowActionParameters"].get("CustomOutputName") == "Totals")
        return json.loads(text.replace(gen.OBJ, "1,922.9"))

    def test_mf_log_logs_each_food_then_always_syncs_totals(self):
        s = gen.mf_log("https://w.example/phone/secret")
        ids = [a["WFWorkflowActionIdentifier"] for a in s.actions]
        urls = [a["WFWorkflowActionParameters"]["WFURL"] for a in s.actions
                if a["WFWorkflowActionIdentifier"] == "is.workflow.actions.downloadurl"]
        self.assertEqual(urls, ["https://w.example/phone/secret/pending",
                                "https://w.example/phone/secret/today?logged=1"])
        mf = ids.index("com.sbs.diet.QuickAddFoodJSONIntent")
        repeats = [i for i, x in enumerate(ids) if x == "is.workflow.actions.repeat.each"]
        ifs = [i for i, x in enumerate(ids) if x == "is.workflow.actions.conditional"]
        self.assertTrue(ifs[0] < repeats[0] < mf < repeats[1] < ifs[1])
        self.assertIs(s.actions[mf]["WFWorkflowActionParameters"]["confirmParsing"], False)
        # Calories eaten are read once before logging, so the server can tell whether the
        # meals landed. The sync sits after the If, so it runs even when nothing was queued.
        reads = [i for i, x in enumerate(ids) if x == "com.sbs.diet.GetNutritionStateAppIntent"]
        self.assertLess(reads[0], ifs[0])
        self.assertGreater(reads[1], ifs[1])
        self.assertEqual(self.states(s)[0], (None, "consumed"))
        self.assertEqual(self.totals_body(s)["before"], "1,922.9")
        self.assertNotIn("is.workflow.actions.exit", ids)
        self.assertEqual(s.plist()["WFWorkflowImportQuestions"], [])
        # The result is a banner; only a meal MacroFactor did not take needs a tap.
        self.assertTrue(ifs[2] < ids.index("is.workflow.actions.showresult") < ifs[3] < ifs[4]
                        < ids.index("is.workflow.actions.notification") < ifs[5] < ifs[6])
        self.assertEqual(s.actions[ifs[4]]["WFWorkflowActionParameters"]["WFConditionalActionString"],
                         "Logged")
        self.assertEqual(s.actions[ifs[2]]["WFWorkflowActionParameters"]["WFConditionalActionString"],
                         "NOT LOGGED")
        self.check_refs(s)

    def test_totals_read_four_macros_eaten_and_remaining(self):
        for s in (gen.mf_log("https://w.example/phone/secret"), gen.mf_sync("https://w.example/phone/secret")):
            body = self.totals_body(s)
            before = [(None, "consumed")] if body.pop("before", None) else []
            self.assertEqual(self.states(s), before + [
                (None, "consumed"), ("p", "consumed"), ("c", "consumed"), ("f", "consumed"),
                (None, "remainingToTarget"), ("p", "remainingToTarget"),
                ("c", "remainingToTarget"), ("f", "remainingToTarget")])
            self.assertEqual(sorted(body), ["consumed", "remaining"])
            for section in body.values():
                self.assertEqual(section, dict.fromkeys(["energy", "protein", "carbs", "fat"], "1,922.9"))
            for a in s.actions:  # each reads today's live state, not a previous step's JSON
                self.assertNotIn("input", a["WFWorkflowActionParameters"])
            self.check_refs(s)

    def test_mf_sync_is_silent(self):
        urls = [a["WFWorkflowActionParameters"]["WFURL"] for a in gen.mf_sync("https://w.example/phone/s").actions
                if a["WFWorkflowActionIdentifier"] == "is.workflow.actions.downloadurl"]
        self.assertEqual(urls, ["https://w.example/phone/s/today"])  # never confirms meals
        ids = [a["WFWorkflowActionIdentifier"] for a in gen.mf_sync("https://w.example/phone/s").actions]
        self.assertFalse([i for i in ids if "show" in i or "alert" in i or "QuickAdd" in i])

    def test_plist_serialises(self):
        for s in self.all_variants():
            plistlib.loads(plistlib.dumps(s.plist(), fmt=plistlib.FMT_BINARY))


if __name__ == "__main__":
    unittest.main()
