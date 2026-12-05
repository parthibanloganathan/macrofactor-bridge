#!/usr/bin/env python3
"""Generate the MF Log Shortcut for the iPhone.

    python3 gen.py --server=https://<worker>/phone/<token>

Writes the signed file to dist/MF Log.shortcut with the server URL baked in.
"""
import os
import plistlib
import subprocess
import sys
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
OBJ = "￼"  # placeholder character Shortcuts uses for an inline variable
MF = {
    "BundleIdentifier": "com.sbs.diet",
    "Name": "MacroFactor",
    "TeamIdentifier": "QWPVJ94SN8",
}


def ref(action_uuid, name):
    """Reference to an earlier action's output."""
    return {"Type": "ActionOutput", "OutputUUID": action_uuid, "OutputName": name}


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


class Shortcut:
    def __init__(self):
        self.actions = []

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

    def value(self, name, source, key):
        return self.add("is.workflow.actions.getvalueforkey", name, WFInput=attach(source),
                        WFGetDictionaryValueType="Value", WFDictionaryKey=key)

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
            "WFWorkflowImportQuestions": [],
            "WFWorkflowInputContentItemClasses": [],
            "WFWorkflowOutputContentItemClasses": [],
            "WFQuickActionSurfaces": [],
            "WFWorkflowTypes": [],
        }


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


def post_totals(s, server, before):
    """Read today's eaten and remaining macros from MacroFactor and send them to the server.

    before is calories eaten as read ahead of logging; the server compares it with the
    total read here to tell whether MacroFactor took the meals.
    """
    parts = ['{"before":"', before, '","consumed":{']
    for section, calculation in (("consumed", "consumed"), ("remaining", "remainingToTarget")):
        for i, nutrient in enumerate(MF_NUTRIENTS):
            # Sent as text: the server reads numbers however the phone formats them.
            parts += ['%s"%s":"' % ("," if i else "", nutrient),
                      nutrition_state(s, nutrient, calculation), '"']
        parts.append('},"remaining":{' if section == "consumed" else "}}")
    totals = s.text("Totals", *parts)
    return s.add("is.workflow.actions.downloadurl", "Server Reply", WFURL=server + "/today?logged=1",
                 WFHTTPMethod="POST", WFHTTPBodyType="File", WFRequestVariable=attach(totals))


# MacroFactor has no Shortcuts action for weight or past days, but it writes both to
# Apple Health. Each entry: section name sent to the server, Shortcuts' name for the Health
# type, days, unit. Names and unit are as read from a Shortcut that works on the phone:
# the picker shows "Dietary Energy" but stores "Dietary Calories", and with the shown name
# the step finds nothing.
HEALTH = [
    ("weight", "Weight", 60, None),
    ("energy", "Dietary Calories", 14, "kcal"),
    ("protein", "Protein", 14, None),
    ("carbs", "Carbohydrates", 14, None),
    ("fat", "Total Fat", 14, None),
]

# Dates go out as ISO 8601 so the server need not read the phone's locale.
ISO_DATE = [{"Type": "WFDateFormatVariableAggrandizement", "WFDateFormatStyle": "ISO 8601",
             "WFISO8601IncludeTime": True}]


def health_samples(s, label, days, unit=None):
    """Find Health Samples of one type started in the last `days` days."""
    extra = {"WFHKSampleFilteringUnit": unit} if unit else {}
    rows = [
        {"Bounded": True, "Operator": 4, "Property": "Type", "Removable": False,
         "Values": {"Enumeration": {"Value": label,
                                    "WFSerializationType": "WFStringSubstitutableState"}}},
        # Date operators: 1001 "is in the last" (Number of Unit; 16 is days), 1002 "is today".
        {"Bounded": True, "Operator": 1001, "Property": "Start Date", "Removable": False,
         "Values": {"Number": str(days), "Unit": 16}},
    ]
    return s.add("is.workflow.actions.filter.health.quantity", label + " Samples",
                 WFContentItemFilter={
                     "Value": {"WFActionParameterFilterPrefix": 1,
                               "WFContentPredicateBoundedDate": False,
                               "WFActionParameterFilterTemplates": rows},
                     "WFSerializationType": "WFContentPredicateTableTemplate"}, **extra)


def detail(samples, prop, *extra):
    """One detail of every sample, read inside the text: one line per sample.

    Read this way, not with Get Details of Health Sample, so a type with no samples
    gives empty text instead of stopping the Shortcut with "No samples found".
    """
    return dict(samples, Aggrandizements=[
        {"Type": "WFPropertyVariableAggrandizement", "PropertyName": prop}, *extra])


def post_health(s, server):
    """Send weight and daily nutrition from Apple Health as plain text, one section a type:

        [weight]          unit of each sample, one per line
        ...
        [weight values]
        ...
        [weight dates]
        ...
    """
    parts = []
    for key, label, days, unit in HEALTH:
        samples = health_samples(s, label, days, unit)
        parts += ["[%s]\n" % key, detail(samples, "Unit"),
                  "\n[%s values]\n" % key, detail(samples, "Value"),
                  "\n[%s dates]\n" % key, detail(samples, "Start Date", *ISO_DATE), "\n"]
    body = s.text("Health", *parts)
    s.add("is.workflow.actions.downloadurl", "Health Reply", WFURL=server + "/history",
          WFHTTPMethod="POST", WFHTTPBodyType="File", WFRequestVariable=attach(body))


def mf_log(server):
    """Log every meal queued by the MCP server in MacroFactor, then sync the day's totals.

    server is the Worker's phone URL including the secret, e.g.
    https://name.account.workers.dev/phone/<token>
    """
    s = Shortcut()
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
    # ShowWhenRun off hides MacroFactor's "Logged your food." card, which otherwise pops
    # up over the app every time the automation logs a meal.
    s.add("com.sbs.diet.QuickAddFoodJSONIntent", "Summary",
          AppIntentDescriptor=dict(MF, AppIntentIdentifier="QuickAddFoodJSONIntent"),
          confirmParsing=False, ShowWhenRun=False,
          json=tokens({"Type": "Variable", "VariableName": "Repeat Item"}))
    s.add("is.workflow.actions.repeat.each", GroupingIdentifier=loop, WFControlFlowMode=2)
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
    reply = post_totals(s, server, before)
    # The server sends "alert" only when MacroFactor did not take a meal. Every other run
    # shows nothing, so the app automation stays quiet. The If uses "has any value", the one
    # condition an untyped value allows.
    alert = s.value("Alert", reply, "alert")
    group = str(uuid.uuid4()).upper()
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=0,
          WFCondition=100, WFInput={"Type": "Variable", "Variable": attach(alert)})
    s.add("is.workflow.actions.showresult", Text=tokens(alert))
    s.add("is.workflow.actions.conditional", GroupingIdentifier=group, WFControlFlowMode=2)
    # Last, so a Health problem cannot stop meals from being logged.
    post_health(s, server)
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
    server = next((a.split("=", 1)[1] for a in argv if a.startswith("--server=")), None)
    if not server:
        raise SystemExit("usage: python3 gen.py --server=https://<worker>/phone/<token>")
    print(write(mf_log(server.rstrip("/")), "MF Log", os.path.join(HERE, "dist")))


if __name__ == "__main__":
    main(sys.argv[1:])
