import assert from "node:assert/strict";
import test from "node:test";

import worker, { barkTarget, buildFood, normalise, parseNumber, todayView, TOOLS } from "../src/bridge.js";

const TOKEN = "t".repeat(32);

function env(extra = {}) {
  const store = new Map();
  return {
    TOKEN,
    TZ_NAME: "America/New_York",
    MF: {
      get: async (key, type) => (store.has(key) ? (type === "json" ? JSON.parse(store.get(key)) : store.get(key)) : null),
      put: async (key, value) => void store.set(key, value),
    },
    ...extra,
  };
}

const call = (e, path, init) => worker.fetch(new Request("https://x.test" + path, init), e);

async function tool(e, name, args = {}) {
  const response = await call(e, `/mcp/${TOKEN}`, {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const { result } = await response.json();
  return { isError: !!result.isError, text: result.content[0].text, data: result.isError ? null : JSON.parse(result.content[0].text) };
}

const BOWL = { name: "Chicken bowl, Chipotle", calories: 700, protein_g: 45, carbs_g: 70, fat_g: 25 };
const SUMMARY = {
  consumed: { energy: 1250, protein: 80, carbs: 130, fat: 45, fiber: 12 },
  remaining: {
    energy: { minimum: 800, target: 950, maximum: 1100 }, protein: { target: 85 },
    carbs: { target: 90 }, fat: { target: 25 },
  },
};

test("a wrong or missing token is a 404 everywhere", async () => {
  const e = env();
  for (const path of ["/mcp/nope", "/mcp", "/phone/nope/pending", "/", `/mcp/${TOKEN}x`]) {
    assert.equal((await call(e, path, { method: "POST", body: "{}" })).status, 404, path);
  }
  assert.equal((await call(env({ TOKEN: undefined }), "/mcp/undefined", { method: "POST", body: "{}" })).status, 404);
});

test("MCP handshake: initialize, notification, tools/list, unknown method, GET", async () => {
  const e = env();
  const post = (body) => call(e, `/mcp/${TOKEN}`, { method: "POST", body: JSON.stringify(body) });
  const init = await (await post({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } })).json();
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.ok(init.result.capabilities.tools);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const list = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  const unknown = await (await post({ jsonrpc: "2.0", id: 3, method: "resources/list" })).json();
  assert.equal(unknown.error.code, -32601);
  assert.equal((await call(e, `/mcp/${TOKEN}`, { method: "GET" })).status, 405);
  assert.equal((await call(e, `/mcp/${TOKEN}`, { method: "POST", body: "not json" })).status, 400);
});

test("buildFood makes a MacroFactor food and rejects bad numbers", () => {
  const { food } = buildFood({ ...BOWL, icon: "saladBowl", notes: " one bowl " });
  assert.deepEqual(food, {
    source: "macro-bridge", icon: "saladBowl", name: "Chicken bowl, Chipotle",
    nutrients: { energy: 700, protein: 45, carbs: 70, fat: 25 }, serving: "one", notes: "one bowl",
  });
  assert.equal(buildFood({ ...BOWL, icon: "tacoBell" }).food.icon, "foodDefault");
  assert.equal(buildFood({ ...BOWL, calories: "700" }).food.nutrients.energy, 700);
  assert.match(buildFood({ ...BOWL, calories: 200 }).errors[0], /too low for these macros/);
  assert.equal(buildFood({ name: " ", calories: -1, protein_g: "x", carbs_g: null }).errors.length, 5);
  // A pint of beer: most calories are alcohol, outside the three macros.
  assert.ok(buildFood({ name: "IPA", calories: 220, protein_g: 2, carbs_g: 18, fat_g: 0 }).food);
});

test("normalise derives targets, and a consumed-only update keeps earlier targets", () => {
  const first = normalise(SUMMARY, null);
  assert.deepEqual(first, {
    consumed: { energy: 1250, protein: 80, carbs: 130, fat: 45 },
    targets: { energy: 2200, protein: 165, carbs: 220, fat: 70 },
  });
  const later = normalise({ consumed: { energy: 1500, protein: 100 }, remaining: {} }, first);
  assert.deepEqual(later.targets, first.targets);
  assert.deepEqual(later.consumed, { energy: 1500, protein: 100 });
  assert.deepEqual(normalise(null, null), { consumed: {}, targets: {} });
});

test("todayView: same day, next day, and nothing synced", () => {
  const noon = Date.UTC(2026, 11, 1, 17); // 12:00 in New York
  const today = { saved_at: noon, ...normalise(SUMMARY, null) };
  const same = todayView(today, [], noon + 30 * 60000, "America/New_York");
  assert.deepEqual(same.remaining, { energy: 950, protein: 85, carbs: 90, fat: 25 });
  assert.equal(same.minutes_since_sync, 30);
  // 23:30 New York is already the next day in UTC but still the same local day.
  assert.equal(todayView(today, [], Date.UTC(2026, 11, 2, 4, 30), "America/New_York").consumed.energy, 1250);
  const next = todayView(today, [], noon + 24 * 3600000, "America/New_York");
  assert.deepEqual(next.consumed, { energy: 0, protein: 0, carbs: 0, fat: 0 });
  assert.deepEqual(next.remaining, today.targets);
  assert.match(next.note, /earlier day/);
  assert.equal(todayView(null, [], noon, "America/New_York").known, false);
});

test("log, fetch on the phone, post the summary: the entry ends up logged", async () => {
  const e = env();
  const bad = await tool(e, "log_food", { ...BOWL, calories: 100 });
  assert.ok(bad.isError);
  const logged = await tool(e, "log_food", BOWL);
  assert.equal(logged.data.status, "queued");
  assert.match(logged.data.next_step, /run the 'MF Log' shortcut/);
  await tool(e, "log_food", { ...BOWL, name: 'Side of "chips"' });

  const before = await tool(e, "get_today");
  assert.equal(before.data.known, false);
  assert.equal(before.data.queued_not_yet_logged.length, 2);

  const pending = await (await call(e, `/phone/${TOKEN}/pending`)).json();
  assert.equal(pending.count, 2);
  assert.equal(JSON.parse(pending.foods[1]).name, 'Side of "chips"');
  assert.deepEqual(JSON.parse(pending.foods[0]).nutrients, { energy: 700, protein: 45, carbs: 70, fat: 25 });
  assert.equal((await (await call(e, `/phone/${TOKEN}/pending`)).json()).count, 0);
  assert.deepEqual((await tool(e, "get_pending_logs")).data.recent.map((h) => h.status), ["sent_to_phone", "sent_to_phone"]);

  const posted = await (await call(e, `/phone/${TOKEN}/today?logged=1`, { method: "POST", body: JSON.stringify(SUMMARY) })).json();
  assert.equal(posted.message, "Logged 2 meals. Left today: 950 kcal, 85 g protein, 90 g carbs, 25 g fat");
  assert.deepEqual((await tool(e, "get_pending_logs")).data.recent.map((h) => h.status), ["logged", "logged"]);
  const after = await tool(e, "get_today");
  assert.deepEqual(after.data.remaining, { energy: 950, protein: 85, carbs: 90, fat: 25 });
  assert.deepEqual(after.data.queued_not_yet_logged, []);
});

test("meals MacroFactor did not take go back in the queue instead of being called logged", async () => {
  const e = env();
  const { data } = await tool(e, "log_food", BOWL);
  const today = (before) =>
    call(e, `/phone/${TOKEN}/today?logged=1`, { method: "POST", body: JSON.stringify({ ...SUMMARY, before }) }).then((r) => r.json());

  // Eaten calories are the same before and after the log action: nothing landed.
  assert.equal((await (await call(e, `/phone/${TOKEN}/pending`)).json()).count, 1);
  const missed = await today("1,250");
  assert.match(missed.message, /^NOT LOGGED: MacroFactor did not take 1 meal\. Run MF Log again\./);
  assert.equal(missed.not_taken, 1);
  assert.equal(missed.alert, missed.message);
  assert.equal(missed.banner, undefined);
  const pendingLogs = (await tool(e, "get_pending_logs")).data;
  assert.deepEqual(pendingLogs.queued.map((q) => q.id), [data.id]);
  assert.equal(pendingLogs.recent[0].status, "queued");

  // The retry: the total rose by the meal's 700 kcal.
  assert.equal((await (await call(e, `/phone/${TOKEN}/pending`)).json()).count, 1);
  const landed = await today("550");
  assert.match(landed.message, /^Logged 1 meal\./);
  assert.equal(landed.banner, landed.message);
  assert.equal(landed.alert, undefined);
  const quiet = await today("1,250");
  assert.equal(quiet.banner ?? quiet.alert, undefined);
  assert.equal((await tool(e, "get_pending_logs")).data.recent[0].status, "logged");
  assert.equal((await (await call(e, `/phone/${TOKEN}/pending`)).json()).count, 0);
});

test("today accepts query params and rejects an empty post", async () => {
  const e = env();
  const path = `/phone/${TOKEN}/today`;
  assert.equal((await call(e, path, { method: "POST" })).status, 400);
  assert.equal((await call(e, path, { method: "POST", body: "MacroFactor" })).status, 400);
  const r = await (await call(e, `${path}?energy=1250&protein=80&carbs=130&fat=45&left_energy=950&left_protein=85`, { method: "POST" })).json();
  assert.deepEqual(r.remaining, { energy: 950, protein: 85 });
  // A sync without targets keeps the ones already known.
  const again = await (await call(e, `${path}?energy=1500&protein=100`, { method: "POST" })).json();
  assert.deepEqual(again.remaining, { energy: 700, protein: 65 });
});

test("cancel removes one queued meal or all of them", async () => {
  const e = env();
  const a = await tool(e, "log_food", BOWL);
  await tool(e, "log_food", BOWL);
  assert.ok((await tool(e, "cancel_pending_log", { id: "missing" })).isError);
  assert.equal((await tool(e, "cancel_pending_log", { id: a.data.id })).data.cancelled.length, 1);
  assert.equal((await tool(e, "cancel_pending_log")).data.cancelled.length, 1);
  assert.equal((await (await call(e, `/phone/${TOKEN}/pending`)).json()).count, 0);
});

test("a notification is sent when a webhook is set, and failure to send does not fail the log", async () => {
  const realFetch = globalThis.fetch;
  const sent = [];
  const hook = "https://api.pushcut.io/secret/notifications/LogFood";
  try {
    globalThis.fetch = async (url, init) => (sent.push({ url, init }), new Response("ok"));
    const ok = await tool(env({ PUSHCUT_WEBHOOK_URL: hook }), "log_food", { ...BOWL, name: "Phở, Café" });
    assert.match(ok.data.next_step, /notification was sent/);
    assert.equal(sent[0].url, hook);
    assert.deepEqual(JSON.parse(sent[0].init.body), {
      title: "Tap to log in MacroFactor", text: "Phở, Café: 700 kcal, 45P 70C 25F",
    });
    for (const broken of [async () => { throw new Error("offline"); }, async () => new Response("no", { status: 429 })]) {
      globalThis.fetch = broken;
      const down = await tool(env({ PUSHCUT_WEBHOOK_URL: hook }), "log_food", BOWL);
      assert.equal(down.data.status, "queued");
      assert.match(down.data.next_step, /run the 'MF Log' shortcut/);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("numbers formatted for display are still read", () => {
  assert.equal(parseNumber("1,922.9"), 1922.9);
  assert.equal(parseNumber("186 g"), 186);
  assert.equal(parseNumber("\u221222.6"), -22.6);
  assert.equal(parseNumber("-16.8"), -16.8);
  assert.equal(parseNumber(47), 47);
  assert.ok(Number.isNaN(parseNumber("")));
  assert.ok(Number.isNaN(parseNumber(null)));
  assert.ok(Number.isNaN(parseNumber("MacroFactor")));
});

test("a sync with nothing sent says Synced, and takes values the Shortcut sends as text", async () => {
  const e = env();
  const body = { consumed: { energy: "1,922.9", protein: "186.6", carbs: "149.4", fat: "63.8" },
                 remaining: { energy: "228.1", protein: "\u221222.6", carbs: "115.6", fat: "-16.8" } };
  const r = await (await call(e, `/phone/${TOKEN}/today?logged=1`, { method: "POST", body: JSON.stringify(body) })).json();
  assert.equal(r.message, "Synced. Left today: 228.1 kcal, -22.6 g protein, 115.6 g carbs, -16.8 g fat");
  assert.deepEqual(r.targets, { energy: 2151, protein: 164, carbs: 265, fat: 47 });
  // One unreadable value must not wipe the rest.
  const partial = await (await call(e, `/phone/${TOKEN}/today`, { method: "POST", body: JSON.stringify({ consumed: { energy: "2000", protein: "" }, remaining: {} }) })).json();
  assert.deepEqual(partial.consumed, { energy: 2000, protein: 186.6, carbs: 149.4, fat: 63.8 });
});

test("Bark: the key is taken from the app's example URL and the tap runs MF Log", async () => {
  assert.deepEqual(barkTarget(" https://api.day.app/AbC123/Title/Body here?x=1\n"), { endpoint: "https://api.day.app/push", key: "AbC123" });
  assert.deepEqual(barkTarget("https://api.day.app/AbC123"), { endpoint: "https://api.day.app/push", key: "AbC123" });
  for (const bad of ["", "not a url", "https://api.day.app/", "https://api.day.app/push"]) assert.equal(barkTarget(bad), null, bad);
  const realFetch = globalThis.fetch;
  const sent = [];
  try {
    globalThis.fetch = async (url, init) => (sent.push({ url, body: JSON.parse(init.body) }), new Response("{}"));
    // Bark wins when both are configured.
    const e = env({ BARK_URL: "https://api.day.app/AbC123/hello", PUSHCUT_WEBHOOK_URL: "https://api.pushcut.io/s/notifications/LogFood" });
    const ok = await tool(e, "log_food", BOWL);
    assert.match(ok.data.next_step, /notification was sent/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "https://api.day.app/push");
    assert.equal(sent[0].body.device_key, "AbC123");
    assert.equal(sent[0].body.url, "shortcuts://run-shortcut?name=MF%20Log");
    assert.equal(sent[0].body.body, "Chicken bowl, Chipotle: 700 kcal, 45P 70C 25F");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("read tools are annotated read-only so clients can skip their confirmation prompt", () => {
  const readOnly = Object.fromEntries(TOOLS.map((t) => [t.name, t.annotations.readOnlyHint]));
  assert.deepEqual(readOnly, { get_today: true, log_food: false, get_pending_logs: true, cancel_pending_log: false });
});

test("a push that fails once is retried", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => (++calls === 1 ? new Response("busy", { status: 503 }) : new Response("{}"));
    const ok = await tool(env({ BARK_URL: "https://api.day.app/AbC123" }), "log_food", BOWL);
    assert.match(ok.data.next_step, /notification was sent/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
