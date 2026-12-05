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
  "macrofactor_get_today. For weight, weight trend or rate of loss/gain call macrofactor_get_weight; " +
  "for past days, weekly averages or adherence call macrofactor_get_history. Logged meals appear in the MacroFactor app the next time the user " +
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
  {
    name: "macrofactor_get_weight",
    title: "MacroFactor: weight and trend",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read the user's scale weight entries from MacroFactor (via Apple Health) with a smoothed " +
      "trend weight and how fast it is changing per week over the last 7 and 28 days. Use for " +
      "'what do I weigh', 'how is my weight trending', 'am I losing weight', 'how fast am I " +
      "cutting'. Covers up to the last 60 days.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 60, description: "Days of weigh-ins to list (default 30)" } },
    },
  },
  {
    name: "macrofactor_get_history",
    title: "MacroFactor: past days of calories and macros",
    annotations: { readOnlyHint: true, openWorldHint: false },
    description:
      "Read the user's calories, protein, carbs and fat for each of the past days from their " +
      "MacroFactor food diary (via Apple Health), with the average of complete days and their " +
      "current targets. Use for 'how did I eat this week', 'my average calories', 'did I hit " +
      "protein', 'what did I eat yesterday' (totals only, not individual foods). Up to 14 days.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 14, description: "Days including today (default 7)" } },
    },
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

// ---- Apple Health history ------------------------------------------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The local day (YYYY-MM-DD) of a date the phone sent: ISO 8601, or "Dec 4, 2026 at 8:00 AM". */
export function dayOf(text, tz) {
  const s = String(text || "").trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? localDate(ms, tz) : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (month < 0) return null;
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/**
 * Read the Health text MF Log posts: for each type a "[type]" section of units, a
 * "[type values]" section and a "[type dates]" section, one line per sample.
 */
export function parseHealth(text, tz) {
  const sections = {};
  let current = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    const head = line.match(/^\[([a-z]+)( values| dates)?\]$/);
    if (head) {
      current = head[1] + (head[2] || " units");
      sections[current] = [];
    } else if (current && line) {
      sections[current].push(line);
    }
  }
  const out = {};
  for (const key of ["weight", ...MACROS]) {
    const values = sections[`${key} values`] || [];
    const dates = sections[`${key} dates`] || [];
    const samples = [];
    // Lists of different lengths cannot be paired, so that type is read as empty.
    if (values.length === dates.length) values.forEach((v, i) => {
      const value = parseNumber(v), day = dayOf(dates[i], tz);
      if (Number.isFinite(value) && day) samples.push({ day, value });
    });
    out[key] = { unit: (sections[`${key} units`] || [])[0] || null, samples };
  }
  return out;
}

/** Daily totals for the four macros and the day's average scale weight. */
export function summariseHealth(parsed) {
  const nutrition = {};
  for (const k of MACROS) {
    for (const { day, value } of parsed[k]?.samples || []) {
      nutrition[day] ??= {};
      nutrition[day][k] = round((nutrition[day][k] || 0) + value);
    }
  }
  const byDay = {};
  for (const { day, value } of parsed.weight?.samples || []) (byDay[day] ??= []).push(value);
  const weights = Object.keys(byDay).sort().map((day) => ({
    date: day,
    weight: round(byDay[day].reduce((a, b) => a + b, 0) / byDay[day].length),
  }));
  return {
    weight_unit: parsed.weight?.unit || null,
    energy_unit: parsed.energy?.unit || null,
    weights,
    nutrition,
  };
}

const dayNumber = (day) => Date.parse(day + "T00:00:00Z") / 86400000;

/**
 * A smoothed weight per weigh-in: an exponential moving average that moves 10% of the
 * way to each day's weight, more after a gap. It evens out water swings the way trend
 * weight does, but it is not MacroFactor's own trend.
 */
export function weightTrend(weights) {
  let trend = null, last = null;
  return weights.map(({ date, weight }) => {
    if (trend === null) trend = weight;
    else trend += (1 - 0.9 ** (dayNumber(date) - dayNumber(last))) * (weight - trend);
    last = date;
    return { date, weight, trend: round(trend) };
  });
}

/** Change in trend per week between the latest weigh-in and the one nearest `days` before it. */
function ratePerWeek(series, days) {
  if (series.length < 2) return null;
  const end = series[series.length - 1];
  const target = dayNumber(end.date) - days;
  const start = series.reduce((best, p) =>
    Math.abs(dayNumber(p.date) - target) < Math.abs(dayNumber(best.date) - target) ? p : best);
  const span = dayNumber(end.date) - dayNumber(start.date);
  return span >= 3 ? round(((end.trend - start.trend) / span) * 7) : null;
}

const NO_HEALTH =
  "No Apple Health data from the phone yet. Ask the user to run the 'MF Log' shortcut once " +
  "by hand and allow it to read Weight, Dietary Energy, Protein, Carbohydrates and Total Fat.";

export function weightView(history, days, now, tz) {
  if (!history) return { known: false, message: NO_HEALTH };
  const from = dayNumber(localDate(now, tz)) - days;
  const series = weightTrend(history.weights);
  const shown = series.filter((p) => dayNumber(p.date) > from);
  const latest = series[series.length - 1];
  return {
    known: true,
    unit: history.weight_unit,
    latest_scale_weight: latest ? { date: latest.date, weight: latest.weight } : null,
    trend_weight: latest?.trend ?? null,
    change_per_week: { last_7_days: ratePerWeek(series, 7), last_28_days: ratePerWeek(series, 28) },
    weigh_ins: shown,
    last_synced: new Date(history.saved_at).toISOString(),
    note:
      "From Apple Health, which MacroFactor writes scale weights to. trend is a smoothed " +
      "average computed here (it evens out day-to-day water swings), close to but not the " +
      "same as MacroFactor's trend weight; change_per_week uses it. MacroFactor's " +
      "expenditure is not available.",
  };
}

export function historyView(history, today, days, now, tz) {
  if (!history) return { known: false, message: NO_HEALTH };
  const todayDay = localDate(now, tz);
  const dates = [];
  for (let i = days - 1; i >= 0; i--) dates.push(localDate(now - i * 86400000, tz));
  const rows = dates.map((date) => {
    const n = history.nutrition[date] || {};
    const row = { date };
    for (const k of MACROS) row[k] = n[k] ?? 0;
    if (date === todayDay) row.partial = true;
    if (!Object.keys(n).length) row.nothing_logged = true;
    return row;
  });
  const full = rows.filter((r) => !r.partial && !r.nothing_logged);
  const average = {};
  for (const k of MACROS) average[k] = full.length ? round(full.reduce((a, r) => a + r[k], 0) / full.length) : null;
  return {
    known: true,
    units: `energy in ${history.energy_unit || "kcal"}; protein, carbs, fat in grams`,
    days: rows,
    average_of_complete_days: average,
    complete_days: full.length,
    current_targets: today?.targets ?? null,
    last_synced: new Date(history.saved_at).toISOString(),
    note:
      "Daily totals from Apple Health, which MacroFactor writes logged food to. Today is " +
      "partial; days with nothing_logged are left out of the average. Targets are today's, " +
      "not each past day's.",
  };
}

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
  if (name === "macrofactor_get_weight") {
    return weightView(await load(env, "health", null), clampDays(args?.days, 30, 60), now, env.TZ_NAME);
  }
  if (name === "macrofactor_get_history") {
    const days = clampDays(args?.days, 7, 14);
    return historyView(await load(env, "health", null), await load(env, "today", null), days, now, env.TZ_NAME);
  }
  throw new Error(`Unknown tool ${name}`);
}

function clampDays(value, fallback, max) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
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

/** Store weight and daily nutrition read from Apple Health. An empty read keeps what was there. */
async function phoneHealth(request, env, now) {
  const summary = summariseHealth(parseHealth(await request.text(), env.TZ_NAME));
  const days = Object.keys(summary.nutrition).length;
  if (!summary.weights.length && !days) {
    return json({ ok: false, error: "No Health samples could be read" }, 400);
  }
  await save(env, "health", { saved_at: now, ...summary });
  return json({ ok: true, weigh_ins: summary.weights.length, nutrition_days: days });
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
    if (area === "phone" && action === "history" && request.method === "POST") return phoneHealth(request, env, now);
    return new Response("Not found", { status: 404 });
  },
};
