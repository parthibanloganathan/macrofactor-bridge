// MacroFactor bridge: an MCP server for the Gemini app plus two endpoints the
// iPhone Shortcuts call. MacroFactor has no API, so food reaches it through the
// phone: log_food queues an entry, the "MF Log" Shortcut fetches the queue, logs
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
  "This server is the user's MacroFactor food tracker. Use get_today to see what they have " +
  "eaten and what is left today before suggesting meals. To log a meal, estimate its " +
  "calories, protein, carbs and fat yourself (prefer the restaurant's published nutrition; " +
  "otherwise estimate from typical portions and lean slightly high for restaurant oil and " +
  "sauces), then call log_food once per meal. log_food only queues the entry: it reaches " +
  "MacroFactor when the user runs the 'MF Log' shortcut on their iPhone, so tell them to tap " +
  "the notification or run that shortcut. Do not say a meal is logged until get_today or " +
  "get_pending_logs shows it landed.";

const number = (description) => ({ type: "number", minimum: 0, description });

export const TOOLS = [
  {
    name: "get_today",
    title: "Today's nutrition",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "What the user has eaten today and what is left against their MacroFactor targets " +
      "(kcal and grams of protein, carbs, fat), how fresh those numbers are, and any meals " +
      "queued but not yet logged on the phone. Call this before suggesting what to eat.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "log_food",
    title: "Queue a meal",
    // Adds to a queue the user empties by hand; nothing is overwritten or removed.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description:
      "Queue one meal for MacroFactor with nutrition you estimated for the amount actually " +
      "eaten. Sum several dishes into one entry. It is logged when the user runs the " +
      "'MF Log' shortcut on their iPhone, at that moment's time.",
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
    name: "get_pending_logs",
    title: "Pending food logs",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Meals queued and not yet fetched by the phone, plus recent history with each entry's " +
      "status: queued, sent_to_phone, logged or cancelled.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "cancel_pending_log",
    title: "Cancel a queued meal",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "Remove a queued meal before the phone fetches it. Omit id to cancel all queued meals.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "id from log_food" } } },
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

/** The device key from the URL the Bark app shows, e.g. https://api.day.app/<key>/Title/Body. */
export function barkTarget(barkUrl) {
  try {
    const url = new URL(barkUrl.trim());
    const key = url.pathname.split("/").filter(Boolean)[0];
    return key && key !== "push" ? { endpoint: `${url.origin}/push`, key } : null;
  } catch {
    return null;
  }
}

/**
 * Push a tap-to-log notification. Bark (free) opens a link when tapped, here the one that
 * runs the MF Log shortcut. Pushcut (paid) runs the shortcut set on its notification.
 * (ntfy.sh was tried first and refuses requests from Cloudflare's shared addresses.)
 */
async function notify(env, food) {
  const n = food.nutrients;
  const title = "Tap to log in MacroFactor";
  const text = `${food.name}: ${n.energy} kcal, ${n.protein}P ${n.carbs}C ${n.fat}F`;
  const bark = env.BARK_URL ? barkTarget(env.BARK_URL) : null;
  let target, body;
  if (bark) {
    target = bark.endpoint;
    body = { device_key: bark.key, title, body: text, url: "shortcuts://run-shortcut?name=MF%20Log", group: "MacroFactor" };
  } else if (env.PUSHCUT_WEBHOOK_URL) {
    target = env.PUSHCUT_WEBHOOK_URL;
    body = { title, text };
  } else {
    return false;
  }
  // One retry: a single dropped request should not cost the user their notification.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        console.log("push sent", food.name);
        return true;
      }
      console.log("push refused", attempt, response.status, (await response.text()).slice(0, 200));
    } catch (error) {
      console.log("push failed", attempt, String(error));
    }
  }
  return false;
}

async function callTool(name, args, env, now) {
  const queue = await load(env, "queue", []);
  if (name === "get_today") {
    return todayView(await load(env, "today", null), queue, now, env.TZ_NAME);
  }
  if (name === "log_food") {
    const { food, errors } = buildFood(args);
    if (errors) throw new Error(errors.join("; "));
    if (queue.length >= QUEUE_LIMIT) throw new Error("Too many meals are queued. Ask the user to run the 'MF Log' shortcut.");
    const id = crypto.randomUUID().slice(0, 8);
    queue.push({ id, food, queued_at: now });
    await save(env, "queue", queue);
    await record(env, id, { name: food.name, nutrients: food.nutrients, status: "queued", queued_at: now });
    const pushed = await notify(env, food);
    return {
      id,
      status: "queued",
      queued: food,
      next_step: pushed
        ? "A notification was sent to the user's iPhone. It is logged once they tap it."
        : "Ask the user to run the 'MF Log' shortcut on their iPhone. It is logged once they do.",
    };
  }
  if (name === "get_pending_logs") {
    return { queued: queue.map(brief), recent: await load(env, "history", []) };
  }
  if (name === "cancel_pending_log") {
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
        serverInfo: { name: "macrofactor-bridge", title: "MacroFactor", version: "1.0.0" },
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
  // The Shortcut shows "alert" as a dialog and "banner" as a notification, and nothing otherwise.
  const show = missed ? { alert: did + left } : logged ? { banner: did + left } : {};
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
