import json
import os
import plistlib
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import gen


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


class GeneratorTests(unittest.TestCase):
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
                                "https://w.example/phone/secret/today?logged=1",
                                "https://w.example/phone/secret/history"])
        mf = ids.index("com.sbs.diet.QuickAddFoodJSONIntent")
        repeats = [i for i, x in enumerate(ids) if x == "is.workflow.actions.repeat.each"]
        ifs = [i for i, x in enumerate(ids) if x == "is.workflow.actions.conditional"]
        self.assertTrue(ifs[0] < repeats[0] < mf < repeats[1] < ifs[1])
        self.assertIs(s.actions[mf]["WFWorkflowActionParameters"]["confirmParsing"], False)
        # MacroFactor's "Logged your food." card stays hidden.
        self.assertIs(s.actions[mf]["WFWorkflowActionParameters"]["ShowWhenRun"], False)
        # Calories eaten are read once before logging, so the server can tell whether the
        # meals landed. The sync sits after the If, so it runs even when nothing was queued.
        reads = [i for i, x in enumerate(ids) if x == "com.sbs.diet.GetNutritionStateAppIntent"]
        self.assertLess(reads[0], ifs[0])
        self.assertGreater(reads[1], ifs[1])
        self.assertEqual(self.states(s)[0], (None, "consumed"))
        self.assertEqual(self.totals_body(s)["before"], "1,922.9")
        self.assertNotIn("is.workflow.actions.exit", ids)
        self.assertEqual(s.plist()["WFWorkflowImportQuestions"], [])
        # Nothing is shown unless MacroFactor did not take a meal.
        self.assertTrue(ifs[2] < ids.index("is.workflow.actions.showresult") < ifs[3])
        self.assertEqual(len(ifs), 4)
        self.assertNotIn("is.workflow.actions.notification", ids)
        for i in ifs[::2]:  # every If is "has any value"
            self.assertEqual(s.actions[i]["WFWorkflowActionParameters"]["WFCondition"], 100)
        self.check_refs(s)

    def test_mf_log_reads_weight_and_nutrition_from_health_last(self):
        s = gen.mf_log("https://w.example/phone/secret")
        ids = [a["WFWorkflowActionIdentifier"] for a in s.actions]
        finds = [a["WFWorkflowActionParameters"] for a in s.actions
                 if a["WFWorkflowActionIdentifier"] == "is.workflow.actions.filter.health.quantity"]
        rows = [f["WFContentItemFilter"]["Value"]["WFActionParameterFilterTemplates"] for f in finds]
        self.assertEqual([r[0]["Values"]["Enumeration"]["Value"] for r in rows],
                         ["Weight", "Dietary Calories", "Protein", "Carbohydrates", "Total Fat"])
        self.assertEqual([f.get("WFHKSampleFilteringUnit") for f in finds], [None, "kcal", None, None, None])
        self.assertEqual([r[1]["Values"]["Number"] for r in rows], ["60", "14", "14", "14", "14"])
        # 1001 is "is in the last"; 1002 showed on the phone as "is today".
        self.assertEqual({r[1]["Operator"] for r in rows}, {1001})
        # Health comes after the meals are logged and the alert, and posts to /history.
        self.assertGreater(ids.index("is.workflow.actions.filter.health.quantity"),
                           ids.index("is.workflow.actions.showresult"))
        last = s.actions[-1]["WFWorkflowActionParameters"]
        self.assertEqual(last["WFURL"], "https://w.example/phone/secret/history")
        body = next(a["WFWorkflowActionParameters"]["WFTextActionText"]["Value"]["string"]
                    for a in s.actions if a["WFWorkflowActionParameters"].get("CustomOutputName") == "Health")
        self.assertIn("[weight dates]", body)
        self.assertIn("[fat values]", body)
        # Details are read inside the text, so an empty search cannot stop the run.
        self.assertNotIn("is.workflow.actions.properties.health.quantity", ids)
        self.check_refs(s)

    def test_totals_read_four_macros_eaten_and_remaining(self):
        s = gen.mf_log("https://w.example/phone/secret")
        body = self.totals_body(s)
        self.assertEqual(body.pop("before"), "1,922.9")
        self.assertEqual(self.states(s), [
            (None, "consumed"),  # the reading taken before logging
            (None, "consumed"), ("p", "consumed"), ("c", "consumed"), ("f", "consumed"),
            (None, "remainingToTarget"), ("p", "remainingToTarget"),
            ("c", "remainingToTarget"), ("f", "remainingToTarget")])
        self.assertEqual(sorted(body), ["consumed", "remaining"])
        for section in body.values():
            self.assertEqual(section, dict.fromkeys(["energy", "protein", "carbs", "fat"], "1,922.9"))
        for a in s.actions:  # each reads today's live state, not a previous step's JSON
            self.assertNotIn("input", a["WFWorkflowActionParameters"])


if __name__ == "__main__":
    unittest.main()
