# MacroFactor Bridge

Talk to the Gemini app about food and have it land in [MacroFactor](https://macrofactorapp.com): "I had the chicken pita at Miznon, log it", "what do I have left today?", "what can I get near me that fits?".

MacroFactor has no public API, so this bridge uses the two official doors it does have: its Apple Shortcuts actions. A small MCP server gives Gemini tools to call, and an iPhone Shortcut carries data between the server and MacroFactor.

Not affiliated with MacroFactor or Stronger By Science. You need your own MacroFactor subscription.

## How it works

```
 Gemini app ──MCP──▶ Cloudflare Worker ◀──HTTPS── "MF Log" Shortcut ──▶ MacroFactor
 (estimates the       (queue of meals,             (on your iPhone)      Log by JSON
  meal, calls tools)   today's totals)                                   Get Nutrition State
```

- **Logging.** Gemini estimates calories and macros and calls `macrofactor_log_food`. The server queues the entry. When **MF Log** runs on the phone (automatically when you open or close MacroFactor, or from the home-screen icon), it fetches everything queued and logs each entry with MacroFactor's `Log by JSON` action.
- **Reading.** Every MF Log run, including the automatic one whenever you open or close MacroFactor, reads today's eaten and remaining calories, protein, carbs and fat with MacroFactor's `Get Nutrition State` action and posts them to the server. Gemini reads them with `macrofactor_get_today`.
- **History.** MacroFactor's Shortcuts actions cover only today, so each MF Log run also reads the last 60 days of weight and 14 days of calories, protein, carbs and fat from Apple Health (MacroFactor writes both there) and posts them to the server. Gemini reads them with `macrofactor_get_weight` and `macrofactor_get_history`.

### Tools Gemini gets

| Tool | What it does |
|---|---|
| `macrofactor_get_today` | Eaten, remaining and targets for today, how fresh they are, and anything queued |
| `macrofactor_log_food` | Log one meal to MacroFactor (name, kcal, protein, carbs, fat, optional icon and notes) |
| `macrofactor_recent_logs` | What is queued, plus recent history with each entry's status |
| `macrofactor_undo_log` | Undo a logged meal before it reaches the MacroFactor app |
| `macrofactor_get_weight` | Scale weigh-ins, a smoothed trend weight, and the change per week over 7 and 28 days |
| `macrofactor_get_history` | Calories and macros for each of the past days (up to 14), with the average of complete days |

## What you need

- An iPhone with MacroFactor and the Shortcuts app
- MacroFactor connected to Apple Health (MacroFactor → Settings → Integrations), writing nutrition and weight, for the weight and history tools
- A Mac (the Shortcut file is signed with the macOS `shortcuts` command) with Python 3.9+ and Node 20+
- A free Cloudflare account
- A Gemini plan that allows custom MCP connectors (Google AI Pro or Ultra at the time of writing), or any other MCP client that takes a remote server URL

## Setup

### Setting it up with a coding agent

You can hand this README to a coding agent on your Mac. It can do the terminal work: install, create the storage, deploy, set the secrets, build the Shortcut file, and run the check in step 1. These parts need you:

- `npx wrangler login` opens a browser for you to approve.
- Getting the Shortcut file onto the iPhone and adding it (step 2), and tapping Allow the first time it runs.
- Pasting the connector URL into Gemini (step 3).
- Creating the automation on the iPhone (step 4).

Tell the agent to keep the token out of the chat and out of git. The commands below read it from a file for that reason.

### 1. Deploy the server

```bash
cd server
npm install
npx wrangler login
npx wrangler kv namespace create MF      # prints an id
```

`server/wrangler.toml` ships with the author's storage id, which will not work on your account. Replace the `id` value on the existing `[[kv_namespaces]]` entry with the one just printed. If wrangler offers to add the entry to the config for you, say no; a second `MF` entry breaks the deploy. Also set `TZ_NAME` to your IANA timezone (it decides when "today" rolls over). Then:

```bash
mkdir -p ~/.config/macro-bridge
python3 -c "import secrets; print(secrets.token_urlsafe(32))" > ~/.config/macro-bridge/server_token
chmod 600 ~/.config/macro-bridge/server_token

npx wrangler deploy                      # prints https://macrofactor-bridge.<you>.workers.dev
npx wrangler secret put TOKEN < ~/.config/macro-bridge/server_token
```

If this is your first Worker, `wrangler deploy` asks you to pick a `workers.dev` subdomain. That is the `<you>` in the URLs below.

Check it. Wait a few seconds after setting the secret, then:

```bash
curl -s -X POST "https://macrofactor-bridge.<you>.workers.dev/mcp/$(cat ~/.config/macro-bridge/server_token)" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

It should print JSON naming four tools. A 404 means the token in the URL does not match the `TOKEN` secret, or the secret has not taken effect yet.

The token is the only access control. It sits in the URL path, so anyone holding the full URL can read your totals and queue food. Treat the URLs below like passwords.

### 2. Build and install the Shortcut

```bash
cd ..
python3 gen.py --server=https://macrofactor-bridge.<you>.workers.dev/phone/$(cat ~/.config/macro-bridge/server_token)
```

This writes `dist/MF Log.shortcut` with your server URL baked in (`dist/` is git-ignored for that reason). AirDrop it to the iPhone and add it. Optionally add MF Log to the home screen for a manual run: long-press it in Shortcuts → Add to Home Screen.

The first time the Shortcut runs, iOS asks whether it may contact your server and use MacroFactor. Choose Always Allow so the automatic runs are not interrupted by the question. It also asks to read Weight, Dietary Energy, Protein, Carbohydrates and Total Fat from Health; turn them all on. Run MF Log once by hand from the Shortcuts app so these questions come up there, not during an automatic run.

Two more switches are needed for the weight and history tools, or the run stops with a dialog:

- "No Samples Found": Shortcuts has no access to that Health type. In the Health app, tap your profile picture → Apps → Shortcuts → Turn On All. If a type is not listed there, open MF Log for editing and pick the type again in its Find Health Samples step, which makes Shortcuts ask for it.
- "This action is trying to share N Health items, which is not allowed": in Settings → Apps → Shortcuts → Advanced, turn on **Allow Sharing Large Amounts of Data**.

If you redeploy under a different URL or change the token, run `gen.py` again and replace the Shortcut on the phone, then re-pick it in the automation (step 4).

### 3. Connect Gemini

In gemini.google.com: Settings → Connectors → **+ Custom**, and paste

```
https://macrofactor-bridge.<you>.workers.dev/mcp/<your token>
```

Run MF Log once so the server has your targets, then ask Gemini what you have left today.

### 4. Log and sync automatically when you open or close MacroFactor

Installing the Shortcut is not enough on its own; it only runs when something starts it. This automation runs MF Log whenever you open or leave MacroFactor, so queued meals are logged and totals reach the server with no taps. Personal automations cannot be installed from a file, so add the trigger by hand:

1. Open Shortcuts and go to **Automation**. On older iOS versions it is a tab at the bottom. On newer ones, tap the back arrow at the top left of "All Shortcuts" to reach the main list, then Automation.
2. Tap **+** → **App** → choose **MacroFactor**.
3. Tick both **Is Opened** and **Is Closed**.
4. Choose **Run Immediately**, not Run After Confirmation.
5. Pick **MF Log** as the shortcut to run.

To check it, change something in MacroFactor, leave the app, and ask Gemini what you have left. `macrofactor_get_today` should report totals a few seconds old. MF Log shows nothing when it runs, not even MacroFactor's "Logged your food." card, unless MacroFactor did not take a meal.

Without this automation, meals are logged only when you run MF Log yourself, and changes you make directly in MacroFactor (logging by hand, deleting an entry) do not reach Gemini until then.

## Using it

- "I had a chicken burrito bowl at Chipotle with rice and black beans. Log it." → Gemini estimates and queues it → it is logged the next time you open or leave MacroFactor, or at once if you tap the MF Log icon.
- Queue several meals and one MF Log run logs them all.
- "What do I have left today?" / "What can I order near me that fits?"

## Limits

- Entries are logged at the moment MF Log runs. MacroFactor's action cannot backdate.
- MF Log logs without MacroFactor's confirm screen; you have already seen the numbers in the chat. Delete a wrong entry in the app.
- MacroFactor's log action can finish without adding anything. MF Log reads calories eaten before and after logging; if the total did not rise, it shows "NOT LOGGED" and the meal stays queued for the next run.
- Gemini asks you to allow a tool call before it runs. We found no setting in the Gemini app to turn that off.
- Weight and past days come from Apple Health, so they are only as complete as what MacroFactor writes there. The trend weight is a smoothed average computed on the server (10% a day toward each weigh-in), close to but not MacroFactor's own trend. MacroFactor's expenditure estimate is not available to Shortcuts.
- Daily totals add up every nutrition sample in Health. If another app also writes food to Health, its entries are counted too.
- Gemini sees totals as of the last MF Log run. `macrofactor_get_today` reports how old they are.
- Targets are derived as eaten + remaining-to-goal. If the last sync was on an earlier day, today is shown as nothing eaten against that day's targets.
- The estimates are the model's. Published restaurant nutrition is used when the model finds it; otherwise it is a judgment call.
- MacroFactor's private backend is deliberately not used. It has been closed to third-party clients since May 2026, and using it would break their terms.

## Development

```bash
python3 -m unittest discover -s tests    # Shortcut generator
cd server && npm test                    # MCP server
```

- To test a deployed server from a script, send a normal `User-Agent`. Cloudflare rejects Python's default one (`Python-urllib`) with error 1010 before the request reaches the Worker. `curl` is fine.
- `server/src/bridge.js` is the whole server: a stateless MCP endpoint (JSON-RPC over HTTP, no SDK) plus `/phone/<token>/pending` and `/phone/<token>/today`. State lives in one KV namespace.
- `gen.py` writes the Shortcut as a property list and signs it. The MacroFactor action parameters were read from MacroFactor's [published spec](https://github.com/MacroFactor/apple-shortcuts) and from a Shortcut built on the phone.

## Credits

- [MacroFactor/apple-shortcuts](https://github.com/MacroFactor/apple-shortcuts) for the `Log by JSON` spec.
- [chaotix345/macrofactor-mcp](https://github.com/chaotix345/macrofactor-mcp) for showing that the Shortcuts route works as an MCP write path and that `Get Nutrition State` exists.
