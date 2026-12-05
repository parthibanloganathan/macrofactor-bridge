// MacroFactor bridge: an MCP server for the Gemini app plus two endpoints the
// iPhone Shortcuts call. MacroFactor has no API, so food reaches it through the
// phone: macrofactor_log_food queues an entry, the "MF Log" Shortcut fetches the queue, logs
// each entry with MacroFactor's Log by JSON action and posts back the day's summary.

const MACROS = ["energy", "protein", "carbs", "fat"];
const SOURCE = "macro-bridge";
const QUEUE_LIMIT = 20;
const HISTORY_LIMIT = 30;

export const ICONS = [
  "foodDefault", "burgerCheesePattyLettuceTomato", "burritoEnchiladaRollBrown",
  "burritoSoftTacoChilis", "pizzaPepperoni", "saladBowl", "soupBowl",
  "soupRamenPork", "sushi", "chirashiBowlSushi", "wokStirFry", "bowlChopSticks",
  "riceWhiteBowl", "biryani", "falafel", "chickenGrilled", "chickenWings",
  "steakPlate", "salmonFilet", "fish", "shrimp", "spaghettiRedSauce", "lasagne",
  "frenchFries", "hotDogInBunMustard", "omelette", "pancakesStack", "bagel",
  "croissant", "oatmeal", "yogurt", "mealPlateSteakPotatoesVeggies",
  "breadWheatTwoSlices", "dairyIceCream", "coffee", "milkshake", "soda",
  "alcoholBeer", "alcoholWineRed", "alcoholCocktail",
];

const INSTRUCTIONS =
  "You are connected to the user's MacroFactor account (nutrition and calorie tracker) through " +
  "these tools, so you CAN log food to MacroFactor and read their daily macros. Never tell the " +
  "user you are not connected to MacroFactor. When they say they ate something, or ask to log, " +
  "track or add food, estimate its calories, protein, carbs and fat yourself (prefer the " +
  "restaurant's published nutrition; otherwise estimate from typical portions and lean slightly " +
  "high for restaurant oil and sauces) and call macrofactor_log_food once per meal without " +
  "asking for the numbers. Before suggesting what to eat or answering what they have left, call " +
  "macrofactor_get_today. Logged meals appear in the MacroFactor app the next time the user " +
  "opens it on their iPhone (or runs the 'MF Log' shortcut); tell them that after logging.";

const number = (description) => ({ type: "number", minimum: 0, description });

export const TOOLS = [
  {
    name: "macrofactor_get_today",
    title: "MacroFactor: today's calories and macros",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read today's nutrition from the user's MacroFactor food diary: calories (kcal), protein, " +
      "carbs and fat eaten so far, their daily targets, and what is left, plus how fresh the " +
      "numbers are and any meals logged but not yet showing in the app. Use for 'what do I have " +
      "left today', 'how much protein have I had', and before suggesting what to eat.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "macrofactor_log_food",
    title: "MacroFactor: log food",
    // Adds to a queue the user empties by hand; nothing is overwritten or removed.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Log a meal or food to the user's MacroFactor food diary. Use whenever the user says they " +
      "ate or drank something, or asks to log, track or add food to MacroFactor. You estimate " +
      "calories, protein, carbs and fat for the amount actually eaten; sum several dishes from one " +
      "meal into one entry. The entry shows up in MacroFactor the next time the user opens the " +
      "app on their iPhone (or runs the 'MF Log' shortcut), timed at that moment.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Dish and restaurant, e.g. 'Chicken burrito bowl, Chipotle'" },
        calories: number("Energy in kcal"),
        protein_g: number("Protein in grams"),
        carbs_g: number("Carbohydrate in grams"),
        fat_g: number("Fat in grams"),
        icon: { type: "string", enum: ICONS, description: "Closest matching icon" },
        notes: { type: "string", description: "One sentence: portion and assumptions" },
      },
      required: ["name", "calories", "protein_g", "carbs_g", "fat_g"],
    },
  },
  {
    name: "macrofactor_recent_logs",
    title: "MacroFactor: recent food logs",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "List food logged to MacroFactor through these tools: meals waiting to reach the app, and " +
      "recent entries with their status (queued, sent_to_phone, logged or cancelled). Use to " +
      "check whether a meal made it into MacroFactor, or to find an id to undo.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "macrofactor_undo_log",
    title: "MacroFactor: undo a food log",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description:
      "Undo a meal logged with macrofactor_log_food that has not reached the MacroFactor app yet. " +
      "Omit id to undo every meal still waiting. Once a meal shows as logged, the user must " +
      "delete it in the MacroFactor app.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "id returned by macrofactor_log_food" } } },
  },
];

// ---- storage -------------------------------------------------------------

const load = async (env, key, fallback) => (await env.MF.get(key, "json")) ?? fallback;
const save = (env, key, value) => env.MF.put(key, JSON.stringify(value));

async function record(env, id, change) {
  const history = await load(env, "history", []);
  const entry = history.find((h) => h.id === id);
  if (entry) Object.assign(entry, change);
  else history.unshift({ id, ...change });
  await save(env, "history", history.slice(0, HISTORY_LIMIT));
}

// ---- day arithmetic ------------------------------------------------------

export function localDate(ms, tz) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC" }).format(new Date(ms));
}

const round = (n) => Math.round(n * 10) / 10;

/** Read a number the phone may have formatted for display: "1,922.9", "186 g", "−22.6". */
export function parseNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return NaN;
  const match = value.replace(/[\u2212\u2013]/g, "-").match(/-?\d[\d,]*(\.\d+)?/);
  return match ? Number(match[0].replace(/,/g, "")) : NaN;
}

/** Turn MacroFactor's summary ({consumed, remaining: {k: {target}}}) into consumed + targets. */
export function normalise(summary, previous) {
  const consumed = {};
  const targets = { ...(previous?.targets || {}) };
  for (const k of MACROS) {
    const eaten = parseNumber(summary?.consumed?.[k]);
    if (!Number.isFinite(eaten)) continue;
    consumed[k] = round(eaten);
    const left = summary?.remaining?.[k];
    const target = parseNumber(left && typeof left === "object" ? left.target : left);
    if (Number.isFinite(target)) targets[k] = round(eaten + target);
  }
  return { consumed, targets };
}

/** The day as the model should see it. A summary saved on an earlier day means nothing is logged yet today. */
export function todayView(today, queue, now, tz) {
  if (!today) {
    return {
      known: false,
      message:
        "No data from the phone yet. Ask the user to run the 'MF Log' shortcut after logging " +
        "one meal; until then their targets are unknown.",
      queued_not_yet_logged: queue.map(brief),
    };
  }
  const sameDay = localDate(today.saved_at, tz) === localDate(now, tz);
  const consumed = {}, remaining = {};
  for (const k of MACROS) {
    consumed[k] = sameDay ? (today.consumed[k] ?? 0) : 0;
    if (today.targets[k] !== undefined) remaining[k] = round(today.targets[k] - consumed[k]);
  }
  const view = {
    known: true,
    units: "energy in kcal; protein, carbs, fat in grams",
    consumed,
    remaining,
    targets: today.targets,
    last_synced: new Date(today.saved_at).toISOString(),
    minutes_since_sync: Math.round((now - today.saved_at) / 60000),
    queued_not_yet_logged: queue.map(brief),
  };
  view.note = sameDay
    ? "Food logged directly in the MacroFactor app after the last sync is not included."
    : "Last sync was on an earlier day, so today is shown as nothing eaten yet, using that day's targets.";
  if (queue.length) view.note += " Queued meals are not in consumed yet; subtract them yourself.";
  return view;
}

const brief = (item) => ({ id: item.id, name: item.food.name, ...item.food.nutrients });

// ---- tools ---------------------------------------------------------------

export function buildFood(args) {
  const errors = [];
  const name = typeof args?.name === "string" ? args.name.trim() : "";
  if (!name) errors.push("name is required");
  const fields = { energy: "calories", protein: "protein_g", carbs: "carbs_g", fat: "fat_g" };
  const nutrients = {};
  for (const [key, field] of Object.entries(fields)) {
    const raw = args?.[field];
    const value = Number(raw);
    if (raw === undefined || raw === null || raw === "" || !Number.isFinite(value) || value < 0) {
      errors.push(`${field} must be a number of 0 or more`);
    } else {
      nutrients[key] = Math.round(value);
    }
  }
  if (!errors.length && nutrients.energy > 0) {
    const fromMacros = 4 * nutrients.protein + 4 * nutrients.carbs + 9 * nutrients.fat;
    // Alcohol carries calories outside the three macros, so only the upper side is an error.
    if (fromMacros / nutrients.energy > 1.3) {
      errors.push(`calories (${nutrients.energy}) are too low for these macros (${fromMacros} kcal); re-check the numbers`);
    }
  }
  if (errors.length) return { errors };
  const food = {
    source: SOURCE,
    icon: ICONS.includes(args.icon) ? args.icon : "foodDefault",
    name: name.slice(0, 120),
    nutrients,
    serving: "one",
  };
  if (typeof args.notes === "string" && args.notes.trim()) food.notes = args.notes.trim().slice(0, 300);
  return { food };
}

async function callTool(name, args, env, now) {
  const queue = await load(env, "queue", []);
  if (name === "macrofactor_get_today") {
    return todayView(await load(env, "today", null), queue, now, env.TZ_NAME);
  }
  if (name === "macrofactor_log_food") {
    const { food, errors } = buildFood(args);
    if (errors) throw new Error(errors.join("; "));
    if (queue.length >= QUEUE_LIMIT) throw new Error("Too many meals are queued. Ask the user to run the 'MF Log' shortcut.");
    const id = crypto.randomUUID().slice(0, 8);
    queue.push({ id, food, queued_at: now });
    await save(env, "queue", queue);
    await record(env, id, { name: food.name, nutrients: food.nutrients, status: "queued", queued_at: now });
    return {
      id,
      status: "queued",
      queued: food,
      next_step:
        "Sent to MacroFactor. Tell the user it will appear in their MacroFactor diary the next time they open the app, or at once if they run the 'MF Log' shortcut.",
    };
  }
  if (name === "macrofactor_recent_logs") {
    return { queued: queue.map(brief), recent: await load(env, "history", []) };
  }
  if (name === "macrofactor_undo_log") {
    const gone = queue.filter((item) => !args?.id || item.id === args.id);
    if (args?.id && !gone.length) throw new Error(`No queued meal has id ${args.id}; it may already be on the phone.`);
    await save(env, "queue", queue.filter((item) => !gone.includes(item)));
    for (const item of gone) await record(env, item.id, { status: "cancelled" });
    return { cancelled: gone.map(brief) };
  }
  throw new Error(`Unknown tool ${name}`);
}

// ---- MCP (stateless Streamable HTTP, JSON responses) ---------------------

async function rpc(message, env, now) {
  const { id, method, params } = message || {};
  if (id === undefined || id === null) return null; // notification
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: params?.protocolVersion || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "macrofactor", title: "MacroFactor", version: "1.1.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call":
      try {
        const result = await callTool(params?.name, params?.arguments || {}, env, now);
        return ok({ content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch (error) {
        return ok({ content: [{ type: "text", text: String(error.message || error) }], isError: true });
      }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

async function mcp(request, env, now) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => rpc(m, env, now)))).filter(Boolean);
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const reply = await rpc(body, env, now);
  return reply ? json(reply) : new Response(null, { status: 202 });
}

// ---- phone ---------------------------------------------------------------

/** Hand the queue to the Shortcut. Foods are JSON strings so Shortcuts passes them on untouched. */
async function phonePending(env, now) {
  const queue = await load(env, "queue", []);
  if (queue.length) {
    await save(env, "queue", []);
    await save(env, "sent", queue);
    for (const item of queue) await record(env, item.id, { status: "sent_to_phone", sent_at: now });
  }
  return json({ count: queue.length, foods: queue.map((item) => JSON.stringify(item.food)) });
}

/**
 * Whether MacroFactor took the meals just handed to the phone. The Shortcut reads calories
 * eaten before it logs and sends that as "before"; if the total rose by less than half of
 * what the meals carry, the log action did nothing. Unknown (an older Shortcut, or meals
 * with no calories) counts as taken.
 */
export function mealsLanded(sent, before, after) {
  const expected = sent.reduce((sum, item) => sum + (item.food?.nutrients?.energy || 0), 0);
  if (!Number.isFinite(before) || !Number.isFinite(after) || expected <= 0) return true;
  return after - before >= expected / 2;
}

/** Store the day's numbers: MacroFactor's summary JSON as the body, or consumed macros as query params. */
async function phoneToday(request, url, env, now) {
  const previous = await load(env, "today", null);
  let summary = null;
  const text = await request.text();
  if (text.trim()) {
    try {
      summary = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "");
    } catch {
      summary = null;
    }
  }
  if (!summary?.consumed) {
    const consumed = {}, remaining = {};
    for (const k of MACROS) {
      if (url.searchParams.get(k) !== null) consumed[k] = url.searchParams.get(k);
      if (url.searchParams.get(`left_${k}`) !== null) remaining[k] = url.searchParams.get(`left_${k}`);
    }
    summary = Object.keys(consumed).length ? { consumed, remaining } : null;
  }
  const fresh = normalise(summary, previous);
  if (!Object.keys(fresh.consumed).length) {
    return json({ ok: false, error: "No consumed numbers found in the body or query", received: text.slice(0, 300) }, 400);
  }
  // A value the phone could not read keeps what was known earlier the same day, not zero.
  const sameDay = previous && localDate(previous.saved_at, env.TZ_NAME) === localDate(now, env.TZ_NAME);
  const consumed = { ...(sameDay ? previous.consumed : {}), ...fresh.consumed };
  const targets = fresh.targets;
  await save(env, "today", { saved_at: now, consumed, targets });
  let logged = 0, missed = 0;
  if (url.searchParams.get("logged") === "1") {
    // Entries saved by an earlier version are bare ids.
    const sent = (await load(env, "sent", [])).map((item) => (typeof item === "string" ? { id: item } : item));
    if (sent.length) await save(env, "sent", []);
    if (mealsLanded(sent, parseNumber(summary.before), fresh.consumed.energy)) {
      for (const item of sent) await record(env, item.id, { status: "logged", logged_at: now });
      logged = sent.length;
    } else {
      // Back to the front of the queue so the next MF Log run tries again.
      await save(env, "queue", [...sent, ...(await load(env, "queue", []))]);
      for (const item of sent) await record(env, item.id, { status: "queued", not_taken_at: now });
      missed = sent.length;
      console.log("not taken by MacroFactor", sent.map((item) => item.id).join(","));
    }
  }
  const view = todayView({ saved_at: now, consumed, targets }, [], now, env.TZ_NAME);
  const r = view.remaining;
  const meals = (n) => `${n} ${n === 1 ? "meal" : "meals"}`;
  const did = missed
    ? `NOT LOGGED: MacroFactor did not take ${meals(missed)}. Run MF Log again.`
    : logged ? `Logged ${meals(logged)}.` : "Synced.";
  const left = r.energy === undefined
    ? ""
    : ` Left today: ${r.energy} kcal, ${r.protein ?? "?"} g protein, ${r.carbs ?? "?"} g carbs, ${r.fat ?? "?"} g fat`;
  // The Shortcut shows "alert" as a dialog and nothing otherwise.
  const show = missed ? { alert: did + left } : {};
  return json({ ok: true, message: did + left, ...show, logged, not_taken: missed, ...view });
}

// ---- routing -------------------------------------------------------------

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

function sameSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [area, token, action] = url.pathname.split("/").filter(Boolean);
    if (!sameSecret(token, env.TOKEN)) return new Response("Not found", { status: 404 });
    const now = Date.now();
    if (area === "mcp" && !action) return mcp(request, env, now);
    if (area === "phone" && action === "pending" && request.method === "GET") return phonePending(env, now);
    if (area === "phone" && action === "today" && request.method === "POST") return phoneToday(request, url, env, now);
    return new Response("Not found", { status: 404 });
  },
};
