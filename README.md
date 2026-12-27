# Home Assistant for Iva
[Русская версия](README.ru.md) · [MIT license](LICENSE)
Current version: `0.2.0`
## What the plugin does
Ask Iva in Telegram to read a sensor, control a device, edit a script or find out why an automation stopped. Iva uses the permissions you choose. Start with a question such as “What is the kitchen temperature?” and compare the answer with the sensor in Home Assistant (HA).
- A **tool** is an operation an AI model can request. Iva’s **Tool Broker** lists the available tools, runs a requested tool and returns its result. The name comes from the [`ToolBroker` class](https://github.com/smixs/iva-agent/blob/main/packages/iva-core/src/tool-broker.ts). Your model needs to support tool calls. [Iva’s architecture notes](https://github.com/smixs/iva-agent/blob/main/docs/adr/0035-token-economy-lazy-mcp-codemode-preflight.md) explain how Iva presents tools to models.
- An **API** lets programs exchange data. The plugin uses the [HA REST API](https://developers.home-assistant.io/docs/api/rest/) for requests such as reading sensors. It uses [WebSocket](https://developers.home-assistant.io/docs/api/websocket/) to read the entity registry (which entities belong to which devices) and records of individual runs. It reads and saves scripts and automations through the built-in HA editor’s API.
## What runs and where data goes
Iva loads the [skill](skills/home-assistant/SKILL.md), a set of instructions for the model, and runs the plugin code in its own process. Opening the plugin settings runs a connection check with Node.js. On Linux, Iva starts a separate background service under its own system account while the plugin is enabled and trusted. With notifications off, that service checks local settings without contacting release sites. The plugin requires no operating system administrator privileges and opens no listening port.
- The main destination is **your Home Assistant server**, configured with `HA_URL`. Verify the address before entering a token. The plugin sends `HA_TOKEN` only to that server. Iva may share tool results, including device states, scripts, traces and reasons for restrictions, with your selected model provider.
- Keys names the secret used by this plugin. Network lists the fixed public hosts used to check HA releases. The address of your own HA server varies by installation.
## Keys
HA_TOKEN
## Network
version.home-assistant.io, www.home-assistant.io, raw.githubusercontent.com
## Compatibility

| Component | Requirements and tested versions |
|---|---|
| Iva | Requires support for plugins with executable code, settings menus and services. Tested with Iva `0.5.27`. |
| [Node.js](https://nodejs.org/) | Runs the plugin code. The [project manifest](package.json) specifies `24.2` or newer. |
| Home Assistant Core | The software that runs Home Assistant. Tested with `2026.12.3`. Its internal editor API may change between releases. |
| Background notifications | Tested on Linux with systemd, the service manager. On-demand checks also work with notifications off. |
## What you can ask
You can use everyday language. The tool names below help you check what the model requested. Each link opens the tool’s parameter definitions.

| Example | What Iva does | Tool |
|---|---|---|
| “Can you reach HA? What are you allowed to do?” | Reports the HA version, permissions and reasons for read-only rules. | [`home_assistant__status`](sh.iva/extension/tools/status.ts) |
| “What is the kitchen temperature?” | Finds a sensor by name and reads its current state. Search returns up to 50 results per request. | [`home_assistant__states`](sh.iva/extension/tools/states.ts) |
| “How did the kitchen temperature change overnight?” | Reads the history of one entity over a period. | [`home_assistant__history`](sh.iva/extension/tools/history.ts) |
| “Turn off the hall light.” | Requests a permitted action on a specific entity. | [`home_assistant__action`](sh.iva/extension/tools/action.ts) |
| “Change the kitchen light delay to two minutes. Keep all other conditions.” | Reads and edits a script or automation. It can also create one. | [`home_assistant__config`](sh.iva/extension/tools/config.ts) |
| “Why did the kitchen light stay on last time?” | Reads a trace, the record of the steps HA ran and where it stopped. | [`home_assistant__trace`](sh.iva/extension/tools/trace.ts) |
| “Is a new HA version available? Should I update?” | Compares versions and checks which changes affect your integrations. | [`home_assistant__releases`](sh.iva/extension/tools/releases.ts) |
## Installation
Run the commands as the system user that runs Iva. For a local installation, unpack the project into `iva-home-assistant` and open its parent directory in a terminal. The `iva` command is Iva’s management program.
- Iva copies a local folder at installation. Keep the original folder for updates. Building a plugin may restart Iva.
- Review the source before granting trust. Trust lets Iva start the background service as its system user. This plugin also [checks trust](sh.iva/extension/lib/settings.ts) before handling HA requests. See the author’s guides to [installing from a folder](https://github.com/smixs/iva-plugins/blob/main/README.md) and [plugin commands, trust and services](https://github.com/smixs/iva-agent/blob/main/docs/plugins.md) for details.

| Task | Command | What to expect |
|---|---|---|
| Install from the catalogue once listed | `iva plugin add home-assistant` | Iva installs the reviewed commit identified by the catalogue entry. |
| Install from a local folder | `iva plugin add ./iva-home-assistant` | Check the processes Iva proposes to run, confirm if you trust them, then wait for the build. |
| Check installation | `iva plugin list` | Look for `enabled` and `trusted` beside `home-assistant`. |
| Enable a disabled plugin | `iva plugin enable home-assistant` | Check the list again. |
| Grant trust if needed | `iva plugin trust home-assistant` | Check the list again. |
| Update the plugin | `iva plugin update home-assistant` | For a local install, replace the source in the original folder first. For a catalogue install, wait for a new revision in the catalogue. Check the version and trust afterwards. |
| Disable temporarily | `iva plugin disable home-assistant` | Iva keeps the files and settings so you can enable it again. |
## First connection
1. Sign in to HA as the user Iva will act for. A dedicated account makes it easier to revoke access. The editor and traces require administrator rights. For observation alone, start with a regular account.
2. Open your HA profile, select **Security** and create a long-lived access token called “Iva”. The token is a secret that grants the permissions of that account. Copy it immediately and protect it like a password.
3. In your private Telegram chat with Iva, open `/menu → Plugins → Home Assistant`. Enter the server address as seen from Iva’s machine, without a dashboard or API path. Paste the token into the **HA access token** secret field without `Bearer`. Never send it as a normal chat message. You can also use the settings file described below.
4. Reopen the plugin settings. Look for the HA version and release check status. Ask Iva to report its permissions and read a known sensor. Compare the reading with HA.
5. Set up read-only rules before allowing actions. When switching servers, clear the old token before changing the address.
### Access and privacy
- If migrating from a version that used Assist, HA’s voice assistant, review permissions again. Assist’s list of exposed devices does not restrict direct API calls. A valid token for the same server can still be used.
- Give access to Iva only to people who may see these data and issue the enabled commands. HA’s documentation covers [access tokens](https://contributors.home-assistant.io/core/internals/auth-api/#long-lived-access-tokens) and [account permissions](https://contributors.home-assistant.io/core/internals/permissions/).
## Files and settings
In the paths below, `data` means Iva’s data directory. If you set `ASSISTANT_DATA_DIR`, substitute its value for `data`. See [Iva’s configuration reference](https://github.com/smixs/iva-agent/blob/main/docs/configuration.md) for details.

| Path | Contents |
|---|---|
| `data/custom/plugins/home-assistant.env` | Address, token and permissions. Use one `NAME=value` per line. Only `HA_URL` and `HA_TOKEN` are needed to connect. See the [example](home-assistant.env.example). On Linux, use file mode `0600` so only the owner can read or change it. Keep this file out of version control. |
| `data/custom/plugins/home-assistant.config.json` | Read-only rules and reasons. See the [device and entity example](home-assistant.config.example.json). |
| `data/plugin-data/home-assistant/backups/` | Previous script and automation configurations. The plugin creates the directory with mode `0700` and each file with `0600`. |
| `data/plugin-data/home-assistant/release-watch.json` | Last check time, latest version seen, notifications and errors. The background service maintains this file. |
### Choosing entities and actions
- A device can have several **entities**. A plug might have a switch and a power sensor. Each entity has an `entity_id`. In `switch.kitchen`, `switch` is the domain (entity type) and `kitchen` is the name within that domain. Copy the ID from the HA entity settings. The display name “Kitchen plug” will not work here.
- An **action** is an HA command. The domain of `switch.turn_off` must match the target’s domain. To allow only direct power-off requests for one plug, set `HA_ENTITIES=switch.kitchen` and `HA_ACTIONS=switch.turn_off`. This also limits state and history reads. To retain access to all readings, leave the entity list empty and set read-only rules for every device you want to protect. See HA’s guides to [entities and domains](https://www.home-assistant.io/docs/configuration/entities_domains/) and [actions](https://www.home-assistant.io/docs/scripts/perform-actions/).
### Settings reference
Use `true` or `false` for switches and commas between list items. The plugin reads settings on each tool call. See the [settings implementation](sh.iva/extension/lib/settings.ts) and [menu fields](sh.iva/menu.json) for details.

| Variable | Default | Meaning |
|---|---|---|
| `HA_URL` | `http://127.0.0.1:8123` | Base address without a path, such as `https://ha.example.org`. Plain HTTP is accepted only for `localhost`, `127.0.0.1` and `[::1]`. |
| `HA_TOKEN` | Empty | HA user token. Required to connect. |
| `HA_ENTITIES` | Empty | Empty allows all entities available to the account. Exact IDs limit state and history reads and direct action targets. |
| `HA_ACTIONS` | Empty | Empty blocks direct actions. For example, `switch.turn_on,switch.turn_off,switch.toggle` allows on, off and switching to the opposite state. |
| `HA_READ_ONLY_REQUIRED` | `false` | File only. When enabled, writes require a valid, nonempty `readOnly` list. |
| `HA_HISTORY` | `false` | Allow [history](sh.iva/extension/lib/api.ts) for one entity over 1–168 hours. Defaults to 24 hours and returns at most the latest 200 changes. |
| `HA_SCRIPTS` | `off` | Script editor. `off` disables it, `read` allows viewing, `write` adds creation and editing. |
| `HA_AUTOMATIONS` | `off` | Select `off`, `read` or `write` independently for automations. |
| `HA_TRACES` | `false` | Allow run lists and [traces](https://github.com/home-assistant/core/blob/dev/homeassistant/components/trace/websocket_api.py). |
| `HA_RELEASE_WATCH` | `false` | Notify Iva’s owner about new stable releases. |
| `HA_RELEASE_HOURS` | `24` | Check interval in hours. Choose `6`, `12`, `24` or `48`. |
| `HA_PRIORITY_INTEGRATIONS` | Empty | Important integration IDs such as `zha,tuya,bluetooth`. Given equal risk, the report lists them first. Other loaded integrations are still checked. |
### Permission boundaries
`HA_ENTITIES` does not restrict editors or traces. `HA_ACTIONS` controls direct calls. A script or automation can affect other entities. Use read-only rules to prevent changes to a particular device.
## Protecting devices from changes
Suppose you want Iva to check the incoming power supply without changing the main breaker or its settings. Protect the whole device.
1. Create `home-assistant.config.json` beside the settings file. The `readOnly` array holds a list of rules. In JSON each rule goes inside braces, with a comma between rules.
2. Replace the example identifiers with your own and remove unused rules. Specify exactly one identifier and a reason in each rule.
```json
{
  "readOnly": [
    {
      "device_id": "0123456789abcdef0123456789abcdef",
      "reason": "The main breaker powers the entire home. Use its state for observation only."
    },
    {
      "entity_id": "switch.server_power",
      "reason": "Turning off this plug would stop the server and cut off remote access."
    }
  ]
}
```

| Field | What to enter |
|---|---|
| `device_id` | For a whole device, copy the 32-character ID from the end of the HA device page address. It uses digits and letters `a–f`. The plugin looks up all linked entities, including renamed and newly added ones. Check the ID after pairing a device again. |
| `entity_id` | For one entity, copy its exact ID, such as `switch.server_power`. Update the rule if you rename the entity. |
| `reason` | Required. Tell Iva what could go wrong and what uses are allowed. Keep secrets out of this message. |
### Requiring the rules
1. Set `HA_READ_ONLY_REQUIRED=true` in the settings file if these protections must always be present. Missing rules or an empty list then block changes. With the default setting, a missing file means no read-only restrictions.
2. Ask Iva to list protected devices, their linked entities and the reasons. Compare the list with the device page in HA. You can verify the policy without issuing a command.
### What the checks cover
- The status tool returns `access.readOnly` with the protected objects and the owner’s reasons. Reading a protected entity returns `read_only=true` and `read_only_reason`. The [`resolvePolicy` function](sh.iva/extension/lib/read-only.ts) builds these details.
- A read-only rule takes precedence over an allowed command. Before saving or starting a script or automation, the plugin checks action targets, including nested calls. A protected entity can still supply a trigger or condition. If a template, area or `all` target could affect a protected device, list allowed entities explicitly.
- If the rules are invalid, an object cannot be found or the registry is unavailable, the plugin blocks changes. State, history and configuration reads remain available with a warning when HA can answer them.
- These rules apply within the plugin. They leave the HA token’s permissions and existing automations unchanged. Indirect effects can escape the check, such as another automation responding to a state change or a saved scene applying a set of device states.
## Scripts and automations
- A **script** runs a sequence of actions when called.
- An **automation** starts in response to an event or state change (a trigger), checks its conditions and performs its actions. For example, motion stops, HA checks whether the light is on and then turns it off.
- The plugin works with objects supported by the built-in HA editor. It leaves manually maintained files outside the editor alone. See HA’s guides to [scripts](https://www.home-assistant.io/docs/scripts/) and [automations](https://www.home-assistant.io/docs/automation/basics/).

| Task | How Iva handles it |
|---|---|
| Find an automation | Reads the editor ID from `config_id` in search results or `attributes.id` in the detailed state. It may differ from the `automation.…` entity ID. |
| Find a script | Uses the editor key. For `script.evening` this is usually `evening`. |
| Create | Checks the requested ID and refuses to overwrite an existing object. |
| Edit | Reads the current settings and their `revision`, a content identifier computed by the [`revision` function](sh.iva/extension/lib/editor.ts). The plugin reads the object again before writing and cancels the write if the identifier has changed. |
| Save | Backs up the previous settings as JSON before a change. If the backup fails, the write is cancelled. After saving, the plugin reads the object again and compares the submitted fields without starting it. |
| Restore | On request, reads the current settings and submits the chosen backup as the full configuration with the current revision. This uses the normal edit operation. |
| Inspect a run | Lists runs, selects one by time and reads its trace to see the actions taken and the results of conditions. |
### Concurrent edits and backups
Avoid editing the same object in Iva and the HA editor at the same time. Another client can still save changes between the final check and the write. Backups may contain secrets. Restrict access and decide how long to keep them. More detail is available in the [HA troubleshooting guide](https://www.home-assistant.io/docs/automation/troubleshooting/) and the editor implementations for [scripts](https://github.com/home-assistant/core/blob/dev/homeassistant/components/config/script.py) and [automations](https://github.com/home-assistant/core/blob/dev/homeassistant/components/config/automation.py).
## Deciding whether to update HA
Ask for a recommendation at any time. The plugin never installs HA updates, restarts HA or manages Docker containers.
- An **integration** connects HA to a device or service. For example, ZHA connects Zigbee devices. The plugin reads the installed version and loaded components from HA and compares them with the [integration catalogue](https://github.com/home-assistant/core/blob/dev/homeassistant/generated/integrations.json), change logs and [release notes](https://www.home-assistant.io/blog/categories/release-notes/). Matching happens locally. The release sites receive no HA token, server address or list of integrations.
- The report highlights incompatible changes, explicit mentions of security fixes and other fixes. For the installed monthly release, it considers only later patches. Iva warns when data is incomplete or changes cannot be matched. A match does not prove that a device will break. No matches do not guarantee compatibility. Read the relevant changes and verify a full HA backup before updating.
### Owner notifications
Turn on **HA release notifications** in the plugin settings. Iva starts the [background service](sh.iva/services/releases/worker.ts) while the plugin is enabled and trusted. If a new release is already available at the first check, the owner gets a recommendation. If HA is current, the service stays silent.
The service sends the recommendation to Iva with [`iva signal`](https://github.com/smixs/iva-agent/blob/main/docs/cli.md). Iva queues a one-time reminder for the owner. A successful handoff confirms that Iva accepted the reminder. Telegram delivery is a separate step.

| Setting | Behaviour |
|---|---|
| Version sources | Installed version and components from [`GET /api/config`](https://developers.home-assistant.io/docs/api/rest/). Latest release from the [HA Core stable channel](https://version.home-assistant.io/stable.json). |
| Report limits | Up to 6 calendar months and 25 linked examples. See [`checkReleases`](sh.iva/extension/lib/releases.ts). |
| Schedule | The service reads settings every minute. `HA_RELEASE_HOURS` controls release checks. The service retries a failed check after an hour. |
| Duplicates | Once Iva accepts a recommendation, the service skips repeats for that release. It reports the same source error once until recovery. |
| Status display | The [plugin status](sh.iva/status.ts) shows connectivity and release checks. [Iva’s menu](https://github.com/smixs/iva-agent/blob/main/scripts/lib/menu/plugins.ts) can show the previous result for up to 30 seconds. |
## Troubleshooting

| Symptom | What to check |
|---|---|
| HA does not respond | Check the address, port and HTTPS certificate from Iva’s machine. `127.0.0.1` refers to the host or container running Iva. |
| HTTP `401` | Check that the token is complete and still valid in the HA profile. |
| HTTP `403` | Check the permissions of the HA user that owns the token. |
| HTTP `400` | Check the action parameters or the structure of the script or automation. |
| Iva can read a device but cannot switch it | Check the exact entity ID, action list, read-only reason and whether the action and target domains match. |
| Settings changed before saving | Read the object again, compare the versions and incorporate the latest changes. |
| Save not confirmed | Read the object in HA before deciding whether to retry. |
| Notifications are missing | Check the last check time in the menu. As Iva’s system user on Linux, run `systemctl --user status "iva-plugin-*home-assistant-releases.service"`. Make sure the service can find `iva` in its `PATH`, the list of directories searched for commands. |
## Removal and access revocation
1. Run `iva plugin remove home-assistant` and wait for Iva to finish rebuilding. Check that `iva plugin list` no longer includes the plugin.
2. In your HA profile, open **Security** and revoke the token you created for Iva. Removing the plugin does not revoke its token.
3. If you no longer need the settings, remove `data/custom/plugins/home-assistant.env` and `data/custom/plugins/home-assistant.config.json`. Iva keeps `data/plugin-data/home-assistant/`. Save any backups you need before removing this directory. They may contain secrets.
## Testing
Run these commands in the project directory using npm, the package manager for Node.js. The [skill instructions](skills/home-assistant/SKILL.md) describe how the model calls tools and checks permissions.

| Command | Coverage |
|---|---|
| `npm test` | Tests plugin logic using a local test server and simulated HA and release responses. |
| `IVA_REPO=/path/to/iva npm run test:iva` | Builds the plugin in a temporary directory and checks the menu, tool calls and notification queue. Replace `/path/to/iva` with an Iva checkout with dependencies installed. The default path is `../../iva`. |
