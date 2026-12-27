import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, symlink, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { assistant, scratch } from "./server.ts";

const root = resolve(import.meta.dirname, "..");
const iva = resolve(process.env.IVA_REPO || join(root, "../../iva"));
const load = (file: string) => import(pathToFileURL(join(iva, file)).href);

test("IVA собирает расширение, запускает меню и вызывает инструменты через Tool Broker", async (t) => {
  const work = await scratch(t);
  const { state, env, requests, token } = await assistant(t);
  const dataDir = join(work, "data");
  const versionDir = join(work, "version");
  const previous = process.env.ASSISTANT_DATA_DIR;
  process.env.ASSISTANT_DATA_DIR = dataDir;
  t.after(() => {
    if (previous === undefined) delete process.env.ASSISTANT_DATA_DIR;
    else process.env.ASSISTANT_DATA_DIR = previous;
  });
  const { readPlugin } = await load("agent/lib/plugin-reader.ts");
  const { pluginRoot, pluginEnvFile, pluginsStateFile } = await load(
    "agent/lib/plugin-store.ts",
  );
  const { runPluginMenuCommand, parseStatusOutput } = await load(
    "scripts/lib/menu/plugin-runner.ts",
  );
  const { codePlugins, buildPluginExtension } = await load(
    "scripts/lib/plugin-build.ts",
  );
  const { ToolBroker } = await load("packages/iva-core/src/tool-broker.ts");

  const report = await readPlugin(root);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.mcp, {});
  assert.equal(report.code, true);
  assert.equal(report.menu.fields.length, 11);
  assert.deepEqual(report.services.releases.args, ["worker.ts"]);
  assert.equal(report.services.releases.command, "node");
  assert.equal(
    report.menu.fields.some((field: { key: string }) =>
      /COMPOSE|DOCKER/.test(field.key),
    ),
    false,
  );
  const name = report.manifest.name;
  assert.equal(report.skills[0].name, name);
  const installed = pluginRoot(dataDir, name);
  await mkdir(installed, { recursive: true });
  for (const file of ["plugin.json", "sh.iva", "skills"])
    await cp(join(root, file), join(installed, file), { recursive: true });
  const setTrust = (trusted: boolean) =>
    writeFile(
      pluginsStateFile(dataDir),
      JSON.stringify({ plugins: [{ name, enabled: true, trusted }] }),
    );
  await setTrust(true);
  const setEnv = (extra: string) =>
    writeFile(
      pluginEnvFile(dataDir, name),
      "HA_URL=" + env.HA_URL + "\nHA_TOKEN=" + token + "\n" + extra,
      { mode: 0o600 },
    );
  await setEnv("");
  const status = await runPluginMenuCommand({
    name,
    dataDir,
    spec: report.menu.status,
  });
  assert.equal(parseStatusOutput(status).state, "ok");
  assert.ok(status.stdout.includes(state.version));
  assert.ok(!JSON.stringify(status).includes(token));
  const { clearPluginMenuCacheForTests } = await load(
    "scripts/lib/menu/plugins.ts",
  );
  const { createMenu } = await load("scripts/lib/menu/index.ts");
  const { createFlows } = await load("scripts/lib/tg-flow.ts");
  let card = "";
  const tg = async (method: string, params: object) => {
    assert.ok(!JSON.stringify(params).includes(token));
    if (/^(send|editMessage)/.test(method)) card = JSON.stringify(params);
    return { ok: true, result: { message_id: 200 } };
  };
  const noop = async () => {};
  const menu = createMenu({
    flows: createFlows({ tg }),
    tg,
    deps: {
      root: iva,
      dataDir,
      envPath: join(work, ".env"),
      allowed: new Set(["42"]),
      deliver: async () => true,
      admitSynthetic: async () => true,
      handleModelCmd: noop,
      handleThinkCmd: noop,
      reply: noop,
      sc: async () => ({ ok: false }),
      launchIva: async () => ({ ok: false }),
    },
  });
  const screen = await menu.open(10, "42");
  const click = (key: string) =>
    menu.onCallback({
      id: "cb-" + key,
      from: { id: "42" },
      message: { chat: { id: 10, type: "private" }, message_id: screen.msgId },
      data: "iva_menu:plg:" + key,
    });
  await click("o");
  await click("p:" + name);
  assert.ok(card.includes(state.version));
  assert.ok(card.includes("••••••"));
  assert.equal(card.match(/plg:f:/g)?.length, 11);
  state.response = 503;
  clearPluginMenuCacheForTests();
  await click("rf");
  assert.match(card, /⚠️.*503/);
  state.response = 0;
  clearPluginMenuCacheForTests();
  await click("rf");
  assert.ok(card.includes(state.version));
  const plan = await codePlugins(dataDir);
  assert.deepEqual(plan.diagnostics, []);
  const [plugin] = plan.plugins;
  assert.equal(plugin.namespace, "home_assistant");
  assert.deepEqual(plugin.connections, []);
  await mkdir(join(versionDir, "node_modules"), { recursive: true });
  await symlink(
    join(iva, "packages/iva-core"),
    join(versionDir, "node_modules/eve"),
    "dir",
  );
  const result = await buildPluginExtension({
    versionDir,
    plugin,
    run: (cmd: string, args: string[], cwd: string) => {
      const npm = cmd === "npm";
      const result = spawnSync(
        npm ? "npm" : process.execPath,
        npm
          ? [...args, "--offline", "--legacy-peer-deps", "--ignore-scripts"]
          : [join(iva, "packages/iva-core/bin/eve.js"), ...args],
        { cwd, encoding: "utf8" },
      );
      return { code: result.status, output: result.stdout + result.stderr };
    },
  });
  assert.deepEqual(result, { ok: true });
  const module = await import(
    pathToFileURL(join(versionDir, plugin.directory, "sh.iva/dist/index.mjs"))
      .href
  );
  const extension = module.default({});
  assert.deepEqual(Object.keys(extension.tools).sort(), [
    "action",
    "config",
    "history",
    "releases",
    "states",
    "status",
    "trace",
  ]);
  const broker = new ToolBroker({ spillDir: join(work, "spill") });
  for (const [tool, spec] of Object.entries(extension.tools))
    broker.registerTool(plugin.namespace + "__" + tool, spec);
  const grant = broker.issueGrant({
    sessionId: "s1",
    turnId: "t1",
    auth: null,
    channelKind: "test",
    abortController: new AbortController(),
    skills: new Map(),
    emit: () => {},
  });
  async function invoke(tool: string, args: object = {}) {
    const result = await broker.executeTool(
      grant,
      "home_assistant__" + tool,
      args,
    );
    assert.ok(!JSON.stringify(result).includes(token));
    assert.equal(
      result.isError,
      result.output?.ok === false,
      JSON.stringify(result),
    );
    return result.output;
  }
  assert.equal((await invoke("status")).version, state.version);
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith(env.HA_URL + "/")) return original(url, init);
      assert.equal(
        String(url),
        "https://version.home-assistant.io/stable.json",
      );
      assert.equal(new Headers(init?.headers).has("authorization"), false);
      return Response.json({
        channel: "stable",
        homeassistant: { default: state.version },
      });
    };
    const release = await invoke("releases");
    assert.equal(release.available, false);
    assert.equal(release.current, state.version);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal((await invoke("status")).access.releaseWatch, false);
  assert.equal(
    (await invoke("states", { entity_id: "light.test" })).state,
    "off",
  );
  const action = { action: "light.turn_on", entity_id: "light.test" };
  assert.equal((await invoke("action", action)).code, "disabled");
  await setEnv("HA_ACTIONS=light.turn_on\nHA_SCRIPTS=write\n");
  assert.equal((await invoke("action", action)).accepted, true);
  const script = {
    operation: "create",
    id: "example",
    kind: "script",
    config: { alias: "Тест", sequence: [{ delay: "00:00:01" }] },
  };
  const created = await invoke("config", script);
  assert.equal(created.verified, true);
  assert.equal(
    (
      await invoke("config", {
        ...script,
        operation: "edit",
        revision: created.revision,
        config: { ...script.config, alias: "Обновлено" },
      })
    ).verified,
    true,
  );
  // Failure to load a required policy keeps reads available but blocks all writes.
  await setEnv(
    "HA_ACTIONS=light.turn_on\nHA_SCRIPTS=write\nHA_READ_ONLY_REQUIRED=true\n",
  );
  const posts = requests.filter((r) => r.method === "POST").length;
  assert.equal((await invoke("action", action)).code, "read_only_config");
  assert.equal((await invoke("config", script)).code, "read_only_config");
  assert.match(
    (await invoke("states", { entity_id: "light.test" })).warning,
    /заблокированы/,
  );
  assert.equal(requests.filter((r) => r.method === "POST").length, posts);
  await setTrust(false);
  const count = requests.length;
  assert.equal((await invoke("status")).code, "untrusted");
  assert.equal(requests.length, count);
});

test("сигнал о релизе попадает в изолированную очередь владельца IVA только один раз", async (t) => {
  const dir = await scratch(t);
  const { signalOwner } = await import("../sh.iva/services/releases/worker.ts");
  // Only the test launcher is on PATH. It cannot contact a real installation.
  const source = pathToFileURL(join(iva, "scripts/cli/signal.ts")).href;
  await writeFile(
    join(dir, "iva"),
    [
      "#!" + process.execPath,
      "if (process.argv[2] !== 'signal') process.exit(1);",
      "const {createSignalCommand} = await import(" +
        JSON.stringify(source) +
        ");",
      "const receive=createSignalCommand({ok:()=>{},dataDirAbs:()=>" +
        JSON.stringify(dir) +
        ",readEnv:()=>({TELEGRAM_ALLOWED_USER_IDS:'1234',TELEGRAM_DIGEST_CHAT_ID:'9876'})});",
      "await receive(process.argv.slice(3));",
    ].join("\n"),
    { mode: 0o700 },
  );
  const previous = process.env.PATH;
  const data = process.env.IVA_DATA_DIR;
  process.env.PATH = dir;
  process.env.IVA_DATA_DIR = dir;
  try {
    await signalOwner(
      "2026.12.3",
      "Home Assistant 2026.12.3. Проверь изменения для zha.",
    );
    await signalOwner("2026.12.3", "Повтор");
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    if (data === undefined) delete process.env.IVA_DATA_DIR;
    else process.env.IVA_DATA_DIR = data;
  }
  const { rows } = JSON.parse(
    await readFile(join(dir, "reminders.json"), "utf8"),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].chat.id, "1234");
  assert.match(rows[0].text, /изменения для zha/);
});
