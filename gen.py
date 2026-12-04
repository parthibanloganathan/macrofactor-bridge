#!/usr/bin/env python3
"""Generate the Log Meal and What Can I Eat Shortcuts.

    python3 gen.py            # writes signed files to dist/
    python3 gen.py --stub     # also writes Mac-testable variants (no MacroFactor,
                              # no prompts, fixed location) to dist/stub/
    python3 gen.py --server=https://<worker>/phone/<token>
                              # writes dist/MF Log.shortcut for the MCP server instead
"""
import json
import os
import plistlib
import re
import subprocess
import sys
import uuid

import prompts

HERE = os.path.dirname(os.path.abspath(__file__))
OBJ = "￼"  # placeholder character Shortcuts uses for an inline variable
CACHE_PATH = "/macro-bridge/summary.txt"
MF = {
    "BundleIdentifier": "com.sbs.diet",
    "Name": "MacroFactor",
    "TeamIdentifier": "QWPVJ94SN8",
}
STUB_MEAL = "chicken burrito bowl at Chipotle with rice, black beans, cheese and salsa"
STUB_LOCATION = ("37.7897", "-122.4011")
STUB_SUMMARY = json.dumps({
    "consumed": {"energy": 1250, "protein": 80, "carbs": 130, "fat": 45},
    "remaining": {
        "energy": {"target": 950}, "protein": {"target": 85},
        "carbs": {"target": 90}, "fat": {"target": 25},
    },
})
# Strips characters that would break the JSON request body the text is placed in.
UNSAFE = r'["\\\p{Cc}]'


def ref(action_uuid, name, prop=None):
    """Reference to an earlier action's output, optionally one of its properties."""
    r = {"Type": "ActionOutput", "OutputUUID": action_uuid, "OutputName": name}
    if prop:
        r["Aggrandizements"] = [{"Type": "WFPropertyVariableAggrandizement", "PropertyName": prop}]
    return r


def attach(r):
    return {"Value": r, "WFSerializationType": "WFTextTokenAttachment"}


def tokens(*parts):
    """Text with inline variables. parts are strings or references."""
    s, attachments = "", {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            attachments["{%d, 1}" % (len(s.encode("utf-16-le")) // 2)] = p
            s += OBJ
    return {"Value": {"string": s, "attachmentsByRange": attachments},
            "WFSerializationType": "WFTextTokenString"}


def dict_field(pairs):
    items = [{"WFItemType": 0, "WFKey": tokens(k), "WFValue": tokens(*v)} for k, v in pairs]
    return {"Value": {"WFDictionaryFieldValueItems": items},
            "WFSerializationType": "WFDictionaryFieldValue"}


def template(body, fills):
    """Serialise a request body, swapping @@NAME@@ sentinels for references.

    A sentinel that is a whole JSON string and whose fill is marked bare
    (name ends with _NUM) loses its quotes so it lands as a JSON number.
    """
    text = json.dumps(body, ensure_ascii=True)
    text = re.sub(r'"@@(\w+_NUM)@@"', r"@@\1@@", text)
    parts = []
    for i, chunk in enumerate(re.split(r"@@(\w+)@@", text)):
        parts.append(fills[chunk] if i % 2 else chunk)
    return [p for p in parts if p != ""]


class Shortcut:
    def __init__(self, ask_for_key=True):
        self.actions = []
        self.ask_for_key = ask_for_key

    def add(self, identifier, name=None, **params):
        """Append an action; returns a reference to its output."""
        u = str(uuid.uuid4()).upper()
        params["UUID"] = u
        if name:
            params["CustomOutputName"] = name
        self.actions.append({"WFWorkflowActionIdentifier": identifier,
                             "WFWorkflowActionParameters": params})
        return ref(u, name or identifier)

    def text(self, name, *parts):
        return self.add("is.workflow.actions.gettext", name, WFTextActionText=tokens(*parts))

    def clean(self, name, source):
        return self.add("is.workflow.actions.text.replace", name, WFInput=tokens(source),
                        WFReplaceTextFind=UNSAFE, WFReplaceTextReplace=" ",
                        WFReplaceTextRegularExpression=True)

    def value(self, name, source, key, kind="Value"):
        params = {"WFInput": attach(source), "WFGetDictionaryValueType": kind}
        if kind == "Value":
            params["WFDictionaryKey"] = tokens(key) if not isinstance(key, str) else key
        return self.add("is.workflow.actions.getvalueforkey", name, **params)

    def location(self, stub):
        if stub:
            return STUB_LOCATION
        loc = self.add("is.workflow.actions.getcurrentlocation", "Current Location")
        return (ref(loc["OutputUUID"], loc["OutputName"], "Latitude"),
                ref(loc["OutputUUID"], loc["OutputName"], "Longitude"))

    def ask_gemini(self, key, system, input_fills, input_text, lat, lng, model, grounded):
        """POST to Gemini and return a reference to the JSON object text in the reply."""
        body = prompts.body(system, input_text, "@@LAT_NUM@@", "@@LNG_NUM@@", model, grounded)
        fills = dict(input_fills, LAT_NUM=lat, LNG_NUM=lng)
        request = self.text("Request", *template(body, fills))
        response = self.add(
            "is.workflow.actions.downloadurl", "Gemini Response",
            WFURL=prompts.API_URL, WFHTTPMethod="POST", ShowHeaders=True,
            WFHTTPHeaders=dict_field([
                ("x-goog-api-key", [key]),
                ("Content-Type", ["application/json"]),
                ("Api-Revision", [prompts.API_REVISION]),
            ]),
            WFHTTPBodyType="File", WFRequestVariable=attach(request))
        # The answer is the last step (after any thought and tool steps). Shortcuts
        # returns nothing when asked for a key across a list of dictionaries, so
        # take that one step and loop over its text blocks explicitly.
        steps = self.value("Steps", response, "steps")
        last = self.add("is.workflow.actions.getitemfromlist", "Last Step", WFInput=attach(steps),
                        WFItemSpecifier="Last Item")
        content = self.value("Content", last, "content")
        group = str(uuid.uuid4()).upper()
        self.add("is.workflow.actions.repeat.each", GroupingIdentifier=group, WFControlFlowMode=0,
                 WFInput=attach(content))
        self.value(None, {"Type": "Variable", "VariableName": "Repeat Item"}, "text")
        texts = self.add("is.workflow.actions.repeat.each", "Repeat Results",
                         GroupingIdentifier=group, WFControlFlowMode=2)
        reply = self.add("is.workflow.actions.text.combine", "Reply", text=attach(texts),
                         WFTextSeparator="Custom", WFTextCustomSeparator="")
        found = self.add("is.workflow.actions.text.match", "Food JSON",
                         WFMatchTextPattern=r"\{[\s\S]*\}", text=tokens(reply))
        # No JSON back (quota error, outage, refusal): say why instead of logging nothing.
        group = str(uuid.uuid4()).upper()
        self.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=0,
                 WFCondition=101, WFInput={"Type": "Variable", "Variable": attach(found)})
        self.add("is.workflow.actions.showresult",
                 Text=tokens("Gemini did not return a meal. Its reply:\n", response))
        self.add("is.workflow.actions.exit")
        self.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
        return found, response

    def log(self, food_json, stub):
        """Log by JSON (MacroFactor confirms on screen), cache and show what is left."""
        # A dictionary picked from the menu becomes JSON text here; plain text passes through.
        food_text = self.text("Food Text", food_json)
        if stub:  # no MacroFactor on the Mac
            summary = self.text("Summary", STUB_SUMMARY)
        else:
            summary = self.add(
                "com.sbs.diet.QuickAddFoodJSONIntent", "Summary",
                AppIntentDescriptor=dict(MF, AppIntentIdentifier="QuickAddFoodJSONIntent"),
                confirmParsing=True, json=tokens(food_text))
        cache = self.text("Cache", "Saved: ", {"Type": "CurrentDate"}, "\n", summary)
        self.add("is.workflow.actions.documentpicker.save", "Saved File", WFInput=attach(cache),
                 WFAskWhereToSave=False, WFFileDestinationPath=CACHE_PATH, WFSaveFileOverwrite=True)
        d = self.add("is.workflow.actions.detect.dictionary", "Summary Dictionary",
                     WFInput=attach(summary))
        left = [self.value("%s left" % k, d, "remaining.%s.target" % k)
                for k in ("energy", "protein", "carbs", "fat")]
        shown = ["Logged. Left today: ", left[0], " kcal, ", left[1], " g protein, ",
                 left[2], " g carbs, ", left[3], " g fat"]
        if stub:  # also show what would have been logged
            shown += ["\nFOOD: ", food_text]
        self.add("is.workflow.actions.showresult", Text=tokens(*shown))

    def api_key(self):
        return self.text("Gemini API Key", "")

    def plist(self):
        return {
            "WFWorkflowActions": self.actions,
            "WFWorkflowClientVersion": "3218.0.4.100",
            "WFWorkflowMinimumClientVersion": 900,
            "WFWorkflowMinimumClientVersionString": "900",
            "WFWorkflowHasOutputFallback": False,
            "WFWorkflowHasShortcutInputVariables": False,
            "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59735,
                               "WFWorkflowIconStartColor": 946986751},
            "WFWorkflowImportQuestions": [{
                "ActionIndex": 0, "Category": "Parameter", "DefaultValue": "",
                "ParameterKey": "WFTextActionText",
                "Text": "Paste your Gemini API key (from Google AI Studio)",
            }] if self.ask_for_key else [],
            "WFWorkflowInputContentItemClasses": [],
            "WFWorkflowOutputContentItemClasses": [],
            "WFQuickActionSurfaces": [],
            "WFWorkflowTypes": [],
        }


def log_meal(stub=False, model="gemini-3.5-flash-lite", grounded=True):
    s = Shortcut()
    key = s.api_key()
    if stub:
        said = s.text("Meal", STUB_MEAL)
    else:
        said = s.add("is.workflow.actions.ask", "Meal", WFInputType="Text",
                     WFAskActionPrompt="What did you eat, and where?")
    meal = s.clean("Clean Meal", said)
    lat, lng = s.location(stub)
    food, _ = s.ask_gemini(key, prompts.LOG_MEAL, {"MEAL": meal}, "@@MEAL@@", lat, lng, model, grounded)
    s.log(food, stub)
    return s


def what_can_i_eat(stub=False, model="gemini-3.5-flash-lite", grounded=True):
    s = Shortcut()
    key = s.api_key()
    cached = s.add("is.workflow.actions.documentpicker.open", "Cached Summary",
                   WFGetFilePath=CACHE_PATH, WFFileErrorIfNotFound=False, WFShowFilePicker=False)
    group = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=0,
          WFCondition=101, WFInput={"Type": "Variable", "Variable": attach(cached)})
    s.add("is.workflow.actions.alert", WFAlertActionTitle="No targets yet",
          WFAlertActionMessage="Run Log Meal once first so I know your goals for the day.",
          WFAlertActionCancelButtonShown=False)
    s.add("is.workflow.actions.exit")
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
    summary = s.clean("Clean Summary", cached)
    lat, lng = s.location(stub)
    menu_json, _ = s.ask_gemini(
        key, prompts.SUGGEST, {"NOW": {"Type": "CurrentDate"}, "SUMMARY": summary},
        "Now: @@NOW@@. Last summary from my tracker: @@SUMMARY@@", lat, lng, model, grounded)
    menu = s.add("is.workflow.actions.detect.dictionary", "Menu", WFInput=attach(menu_json))
    labels = s.value("Labels", menu, None, kind="All Keys")
    if stub:  # no one to tap; take the first suggestion
        chosen = s.add("is.workflow.actions.getitemfromlist", "Chosen", WFInput=attach(labels))
    else:
        chosen = s.add("is.workflow.actions.choosefromlist", "Chosen", WFInput=attach(labels),
                       WFChooseFromListActionPrompt="Tap one to log it now, or cancel")
    food = s.value("Chosen Food", menu, chosen)
    s.log(food, stub)
    return s


# MacroFactor's Get Nutrition State action, as read from a Shortcut built on the phone.
# Calories is the action's default, so it carries no "target" parameter.
MF_NUTRIENTS = {
    "energy": None,
    "protein": ("p", "Protein", "square.grid.3x3.fill"),
    "carbs": ("c", "Carbs", "laurel.leading"),
    "fat": ("f", "Fat", "button.roundedtop.horizontal.fill"),
}


def nutrition_state(s, nutrient, calculation):
    """One number from MacroFactor for today: calculation is consumed or remainingToTarget."""
    params = {"AppIntentDescriptor": dict(MF, AppIntentIdentifier="GetNutritionStateAppIntent"),
              "calculation": calculation}
    if MF_NUTRIENTS[nutrient]:
        code, title, symbol = MF_NUTRIENTS[nutrient]
        params["target"] = {"value": code, "identifier": code, "title": {"key": title},
                            "subtitle": {"key": title}, "symbol": {"systemName": symbol}}
    return s.add("com.sbs.diet.GetNutritionStateAppIntent", "Consumed or Remaining", **params)


def post_totals(s, server, before=None):
    """Read today's eaten and remaining macros from MacroFactor and send them to the server.

    before is calories eaten as read ahead of logging; the server compares it with the
    total read here to tell whether MacroFactor took the meals.
    """
    parts = ['{"before":"', before, '","consumed":{'] if before else ['{"consumed":{']
    for section, calculation in (("consumed", "consumed"), ("remaining", "remainingToTarget")):
        for i, nutrient in enumerate(MF_NUTRIENTS):
            # Sent as text: the server reads numbers however the phone formats them.
            parts += ['%s"%s":"' % ("," if i else "", nutrient),
                      nutrition_state(s, nutrient, calculation), '"']
        parts.append('},"remaining":{' if section == "consumed" else "}}")
    totals = s.text("Totals", *parts)
    # Only MF Log confirms meals. A plain sync must not mark meals another run is still logging.
    url = server + ("/today?logged=1" if before else "/today")
    return s.add("is.workflow.actions.downloadurl", "Server Reply", WFURL=url,
                 WFHTTPMethod="POST", WFHTTPBodyType="File", WFRequestVariable=attach(totals))


def mf_log(server):
    """Log every meal queued by the MCP server in MacroFactor, then sync the day's totals.

    server is the Worker's phone URL including the secret, e.g.
    https://name.account.workers.dev/phone/<token>
    """
    s = Shortcut(ask_for_key=False)
    pending = s.add("is.workflow.actions.downloadurl", "Pending", WFURL=server + "/pending",
                    WFHTTPMethod="GET")
    foods = s.value("Foods", pending, "foods")
    before = nutrition_state(s, "energy", "consumed")
    group = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=0,
          WFCondition=100, WFInput={"Type": "Variable", "Variable": attach(foods)})
    loop = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.repeat.each", GroupingIdentifier=loop, WFControlFlowMode=0,
          WFInput=attach(foods))
    # The server sends each food as JSON text, so it reaches MacroFactor untouched.
    s.add("com.sbs.diet.QuickAddFoodJSONIntent", "Summary",
          AppIntentDescriptor=dict(MF, AppIntentIdentifier="QuickAddFoodJSONIntent"),
          confirmParsing=False, json=tokens({"Type": "Variable", "VariableName": "Repeat Item"}))
    s.add("is.workflow.actions.repeat.each", GroupingIdentifier=loop, WFControlFlowMode=2)
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
    reply = post_totals(s, server, before)
    message = s.value("Message", reply, "message")
    # A meal MacroFactor did not take stops and says so. A logged meal is a banner that needs
    # no tap. A run with nothing queued shows nothing, so the app automation stays quiet.
    group = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=0,
          WFCondition=99, WFConditionalActionString="NOT LOGGED",
          WFInput={"Type": "Variable", "Variable": attach(message)})
    s.add("is.workflow.actions.showresult", Text=tokens(message))
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=1)
    inner = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.conditional", GroupingIdentifier=inner, WFControlFlowMode=0,
          WFCondition=99, WFConditionalActionString="Logged",
          WFInput={"Type": "Variable", "Variable": attach(message)})
    s.add("is.workflow.actions.notification", WFNotificationActionTitle="MacroFactor",
          WFNotificationActionBody=tokens(message), WFNotificationActionSound=False)
    s.add("is.workflow.actions.conditional", GroupingIdentifier=inner, WFControlFlowMode=2)
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
    return s


def mf_sync(server):
    """Send today's totals to the server and show nothing: for the app-close automation."""
    s = Shortcut(ask_for_key=False)
    post_totals(s, server)
    return s


def write(shortcut, name, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    unsigned = os.path.join(out_dir, name + ".unsigned.shortcut")
    signed = os.path.join(out_dir, name + ".shortcut")
    with open(unsigned, "wb") as f:
        plistlib.dump(shortcut.plist(), f, fmt=plistlib.FMT_BINARY)
    result = subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", unsigned,
                             "--output", signed], capture_output=True, text=True)
    if result.returncode != 0 or not os.path.exists(signed):
        raise SystemExit("signing %s failed: %s" % (name, result.stderr.strip()))
    os.remove(unsigned)
    return signed


def main(argv):
    grounded = "--no-grounding" not in argv
    model = next((a.split("=", 1)[1] for a in argv if a.startswith("--model=")), "gemini-3.5-flash-lite")
    dist = os.path.join(HERE, "dist")
    server = next((a.split("=", 1)[1] for a in argv if a.startswith("--server=")), None)
    if server:  # the MCP route needs only this one Shortcut
        print(write(mf_log(server.rstrip("/")), "MF Log", dist))
        print(write(mf_sync(server.rstrip("/")), "MF Sync", dist))
        return
    print(write(log_meal(model=model, grounded=grounded), "Log Meal", dist))
    print(write(what_can_i_eat(model=model, grounded=grounded), "What Can I Eat", dist))
    if "--stub" in argv:
        stub = os.path.join(dist, "stub")
        print(write(log_meal(True, model, grounded), "MB Test Log Meal", stub))
        print(write(what_can_i_eat(True, model, grounded), "MB Test What Can I Eat", stub))


if __name__ == "__main__":
    main(sys.argv[1:])
