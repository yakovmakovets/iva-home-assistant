import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { client, action } from "../sh.iva/extension/lib/api.ts";
import { config } from "../sh.iva/extension/lib/editor.ts";
import {
  checkReleases,
  latestStable,
  type ReadPublic,
} from "../sh.iva/extension/lib/releases.ts";
import { Problem } from "../sh.iva/extension/lib/settings.ts";
import { tick } from "../sh.iva/services/releases/worker.ts";
import { status } from "../sh.iva/status.ts";
import { assistant, scratch } from "./server.ts";

const stable = (tag: string) =>
  JSON.stringify({ channel: "stable", homeassistant: { default: tag } });
const catalog = JSON.stringify({
  integration: {
    zha: { name: "Zigbee Home Automation" },
    tuya: { name: "Tuya" },
  },
});
const item = (name: string, title: string, num: number) =>
  `<h4>${name} <a href="#section"></a></h4><ul><li>${title} (<a href="https://github.com/home-assistant/core/pull/${num}">PR</a>)</li></ul>`;
const notes = `<a href="/blog/2026/12/02/release-202612/">Release notes</a>
<h2>All changes</h2><h3>Backend</h3>${item("Tuya", "Improve device display", 1)}
<h2>2026.12.1 - December 7</h2>${item("Bluetooth", "Fix Bluetooth discovery", 2)}
<h2>2026.12.2 - December 10</h2>${item("Zigbee Home Automation", "Fix missing messages", 3)}${item("Gardena Bluetooth", "Fix switch", 4)}
<h2>2026.12.3 - December 19</h2>${item("Tuya", "Improve event reporting", 5)}`;
const blog =
  '<h2>Backward-incompatible changes</h2><details><summary>Tuya</summary><p>A state changed.</p><a href="/integrations/tuya/">docs</a></details><h2>All changes</h2>';
const previous =
  '<h2>All changes <a href="#all-changes"></a></h2><h2>2026.11.4 - date</h2>' +
  item("Tuya", "Fix button", 9);
function sources(latest = "2026.12.3", urls: string[] = []): ReadPublic {
  return async (url) => {
    urls.push(url);
    if (url.endsWith("stable.json")) return stable(latest);
    if (url.endsWith("integrations.json")) return catalog;
    if (url.endsWith("core-2026.12")) return notes;
    if (url.endsWith("core-2026.11")) return previous;
    if (url.endsWith("release-202612/")) return blog;
    throw new Error("unexpected source");
  };
}

test("новый месяц · все промежуточные патчи, несовместимость и ссылки", async (t) => {
  const { env, token, requests } = await assistant(t);
  const urls: string[] = [];
  const result = await checkReleases(
    client(env),
    env,
    undefined,
    sources(undefined, urls),
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(result.findings[0].domain, "tuya");
  assert.equal(result.findings[0].kind, "breaking");
  assert.match(result.summary, /отложить/);
  assert.ok(result.findings.some((f) => f.version === "2026.11.4"));
  assert.ok(
    result.findings.some((f) => f.domain === "zha" && f.url.endsWith("/3")),
  );
  assert.ok(!result.findings.some((f) => f.url.endsWith("/4")));
  assert.ok(
    urls.every(
      (url) =>
        !url.includes(token) && !url.includes("tuya") && !url.includes("zha"),
    ),
  );
  assert.deepEqual(
    requests.map((r) => r.method + " " + r.url),
    ["GET /api/config"],
  );
});

test("патчи · только изменения новее установленной версии, важные интеграции", async (t) => {
  const { env, state } = await assistant(t);
  state.version = "2026.12.1";
  env.HA_PRIORITY_INTEGRATIONS = "zha";
  const result = await checkReleases(client(env), env, undefined, sources());
  assert.deepEqual(
    result.findings.map((f) => f.domain),
    ["zha", "tuya"],
  );
  assert.match(result.summary, /исправления/);
  assert.match(result.summary, /важные интеграции — zha\./);
  state.components = ["bluetooth"];
  const other = await checkReleases(client(env), env, undefined, sources());
  assert.equal(other.findings.length, 0);
  assert.match(other.summary, /планового обслуживания/);
});

test("сравнение числовое, бета и неверный канал исключаются", async (t) => {
  const { env, state } = await assistant(t);
  state.version = "2026.12.10";
  const urls: string[] = [];
  for (const target of ["2026.12.10", "2026.12.9"]) {
    assert.equal(
      (await checkReleases(client(env), env, undefined, sources(target, urls)))
        .available,
      false,
    );
  }
  assert.equal(urls.length, 2);
  for (const invalid of [
    stable("2026.12.11b1"),
    stable("2026.13.1"),
    stable("2026.12.11").replace("stable", "beta"),
    "not JSON",
  ]) {
    await assert.rejects(
      latestStable(async () => invalid),
      { code: "release_source" },
    );
  }
});

test("отсутствие компонентов и недоступный журнал явно снижают уверенность", async (t) => {
  const { env, state } = await assistant(t);
  state.components = [];
  const report = await checkReleases(
    client(env),
    env,
    undefined,
    async (url) =>
      url.endsWith("stable.json") ? stable("2026.12.1") : "<html>503</html>",
  );
  assert.match(report.recommendation, /недостаточно/);
  assert.ok(report.warnings.some((w) => w.includes("интеграций")));
  assert.ok(report.warnings.some((w) => w.includes("журнал")));
});

test("явное исправление безопасности в ядре имеет приоритет", async (t) => {
  const { env, state } = await assistant(t);
  state.version = "2026.12.2";
  const read = sources();
  const result = await checkReleases(
    client(env),
    env,
    undefined,
    async (url) =>
      url.includes("changelogs")
        ? (await read(url)) +
          item("Home Assistant Core", "Security fix CVE-2026-12345", 6)
        : read(url),
  );
  assert.match(result.recommendation, /безопасности/);
  assert.equal(result.findings[0].kind, "security");
});

async function setup(t: TestContext) {
  const root = await scratch(t);
  const { env, state, token, requests } = await assistant(t);
  state.version = "2026.12.1";
  const dir = join(root, "custom", "plugins");
  await mkdir(dir, { recursive: true });
  const trust = (trusted: boolean) =>
    writeFile(
      join(root, "custom", "plugins.json"),
      JSON.stringify({
        plugins: [{ name: "home-assistant", trusted, enabled: true }],
      }),
    );
  const enable = (watch: boolean) =>
    writeFile(
      join(dir, "home-assistant.env"),
      "HA_URL=" +
        env.HA_URL +
        "\nHA_TOKEN=" +
        token +
        "\nHA_RELEASE_WATCH=" +
        watch +
        "\nHA_RELEASE_HOURS=6\n",
    );
  await trust(true);
  await enable(true);
  const sent: string[] = [];
  const notify = async (key: string, message: string) => {
    assert.ok(!message.includes(token));
    assert.ok(message.length <= 1000);
    sent.push(key);
  };
  return {
    root,
    trust,
    enable,
    env,
    token,
    requests,
    sent,
    notify,
    data: join(root, "plugin-data", "home-assistant"),
  };
}
const hour = 3600000;

test("настройки, повторный запуск и выход следующей версии", async (t) => {
  const { root, enable, trust, requests, sent, notify, data, token } =
    await setup(t);
  await enable(false);
  await tick(root, hour, sources(), notify);
  assert.equal(requests.length, 0);
  await enable(true);
  await tick(root, hour, sources("2026.12.2"), notify);
  await tick(root, 2 * hour, sources("2026.12.3"), notify);
  assert.equal(requests.length, 1);
  await tick(root, 7 * hour, sources("2026.12.2"), notify);
  await tick(root, 13 * hour, sources("2026.12.3"), notify);
  assert.deepEqual(sent, ["2026.12.2", "2026.12.3"]);
  assert.ok(
    !(await readFile(join(data, "release-watch.json"), "utf8")).includes(token),
  );
  await trust(false);
  await assert.rejects(tick(root, 20 * hour, sources(), notify), {
    code: "untrusted",
  });
});

test("сбой доставки не помечает релиз отправленным, меню показывает ошибку", async (t) => {
  const { root, env, data, sent, notify } = await setup(t);
  const timed = await tick(root, hour, sources(), async () => {
    throw new Problem("delivery", "Сбой доставки");
  });
  assert.equal(timed?.sent, undefined);
  const card = await status({
    ...env,
    HA_RELEASE_WATCH: "true",
    PLUGIN_DATA: data,
  });
  assert.equal(card.state, "missing");
  assert.match(card.detail, /Сбой доставки/);
  await tick(root, 2 * hour, sources(), notify);
  assert.deepEqual(sent, ["2026.12.3"]);
});

test("ошибка источника сообщается один раз, после восстановления приходит оценка", async (t) => {
  const { root, sent, notify } = await setup(t);
  const offline = async () => {
    throw new Error("offline");
  };
  for (const n of [1, 2]) await tick(root, n * hour, offline, notify);
  await tick(root, 3 * hour, sources(), notify);
  assert.deepEqual(sent, ["error-release_source", "2026.12.3"]);
});

test("защита от системных действий в старых настройках и новых сценариях", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env);
  const data = await scratch(t);
  env.HA_SCRIPTS = "write";
  for (const name of ["homeassistant.restart", "update.install"]) {
    env.HA_ACTIONS = name;
    await assert.rejects(
      action(api, env, {
        action: name,
        entity_id: name.split(".")[0] + ".test",
      }),
      { code: "invalid_input" },
    );
    await assert.rejects(
      config(api, env, data, {
        kind: "script",
        operation: "create",
        id: "test",
        config: { sequence: [{ choose: [{ sequence: [{ service: name }] }] }] },
      }),
      { code: "system_action" },
    );
  }
  assert.ok(requests.every((r) => r.method === "GET"));
});
