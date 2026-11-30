"""System instructions sent to Gemini, and the request bodies built from them."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = "macro-bridge"
API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
API_REVISION = "2026-05-20"

# A short, restaurant-relevant subset of MacroFactor's 340 icons. Fewer choices
# means fewer invalid picks; validate.py still checks against the full list.
ICONS = [
    "foodDefault", "burgerCheesePattyLettuceTomato", "burritoEnchiladaRollBrown",
    "burritoSoftTacoChilis", "pizzaPepperoni", "saladBowl", "soupBowl",
    "soupRamenPork", "sushi", "chirashiBowlSushi", "wokStirFry", "bowlChopSticks",
    "riceWhiteBowl", "biryani", "falafel", "chickenGrilled", "chickenWings",
    "steakPlate", "salmonFilet", "fish", "shrimp", "spaghettiRedSauce", "lasagne",
    "frenchFries", "hotDogInBunMustard", "omelette", "pancakesStack", "bagel",
    "croissant", "oatmeal", "yogurt", "mealPlateSteakPotatoesVeggies",
    "breadWheatTwoSlices", "dairyIceCream", "coffee", "milkshake", "soda",
    "alcoholBeer", "alcoholWineRed", "alcoholCocktail",
]

FOOD_SHAPE = (
    '{"source": "%s", "icon": "<one icon>", "name": "<dish, restaurant>", '
    '"nutrients": {"energy": <kcal>, "protein": <g>, "carbs": <g>, "fat": <g>}, '
    '"serving": "one", "llmPrompt": "<the user\'s words>", '
    '"notes": "<one sentence: portion and assumptions>"}' % SOURCE
)

COMMON = (
    "Numbers are plain JSON numbers, whole, for the amount actually eaten "
    "(scale for partial portions or extras the user mentions). energy is kcal; "
    "protein, carbs and fat are grams. Prefer the restaurant's published "
    "nutrition when it exists; otherwise estimate from typical portions at that "
    "kind of restaurant, and lean slightly high for restaurant oil and sauces. "
    "icon must be exactly one of: " + ", ".join(ICONS) + ". "
    "Reply with ONLY the JSON object: no prose, no markdown, no code fences. "
    "Do not use double quotes inside any string value."
)

LOG_MEAL = (
    "You estimate nutrition for meals so they can be logged in a food tracker. "
    "The user describes what they ate. If they name a restaurant, use Google "
    "Maps to identify the specific place near their location and its menu. "
    "Return one JSON object shaped exactly like this: " + FOOD_SHAPE + " "
    "If several dishes are described, sum them into one entry and name it for "
    "the meal. " + COMMON
)

SUGGEST = (
    "You suggest meals the user can order right now at restaurants near their "
    "location, found with Google Maps, that fit the nutrition they have left "
    "today. The user message contains the current time and the last summary "
    "saved from their tracker: 'consumed' is what they have eaten and "
    "'remaining' is what is left against each goal (target, minimum, maximum; "
    "negative means exceeded). If the summary was saved on an earlier date than "
    "today, nothing has been logged today, so what is left equals consumed plus "
    "remaining target from that summary. Pick 4 specific orders from 4 different "
    "open restaurants within about a 15 minute walk or short drive. Each should "
    "fit within the remaining energy, prioritise hitting remaining protein, and "
    "leave room for a later meal if it is before 4pm. Return one JSON object "
    "whose keys are short menu labels and whose values are food objects. Label "
    "format: '<Restaurant>: <order> (<kcal> kcal, <protein>P <carbs>C <fat>F)'. "
    "Labels must not contain periods or double quotes. Each value is shaped "
    "exactly like this: " + FOOD_SHAPE + " with llmPrompt set to the order. "
    + COMMON
)


def body(system, user_input, lat=None, lng=None, model="gemini-3.5-flash-lite", grounded=True):
    """Request body for the Interactions API."""
    b = {"model": model, "store": False, "system_instruction": system, "input": user_input}
    if grounded:
        tool = {"type": "google_maps"}
        if lat is not None:
            tool["latitude"] = lat
            tool["longitude"] = lng
        b["tools"] = [tool]
    return b
