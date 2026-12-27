import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

export type Env = Record<string, string | undefined>;
export type Input = Record<string, unknown>;

export class Problem extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function fail(code: string, message: string): never {
  throw new Problem(code, message);
}

export function failure(error: unknown, operation = "home-assistant") {
  if (error instanceof Error && error.name === "AbortError")
    return {
      ok: false,
      code: "cancelled",
      message:
        "Операция прервана. Проверь фактическое состояние перед повтором.",
    };
  return error instanceof Problem
    ? { ok: false, code: error.code, message: error.message }
    : {
        ok: false,
        code: "internal",
        message:
          "Внутренняя ошибка плагина при выполнении " +
          operation +
          ". Проверь журнал IVA и состояние Home Assistant.",
      };
}

export function object(value: unknown): value is Input {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function field(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== "string" || !pattern.test(value))
    fail("invalid_input", "Проверь поле " + label + ".");
  return value;
}

export function dataDirectory(
  cwd = process.cwd(),
  setting = process.env.ASSISTANT_DATA_DIR,
) {
  // IVA can start from the installation root or versions/<version>-<build>.
  const home =
    basename(dirname(cwd)) === "versions" &&
    /^\d+\.\d+\.\d+.*-[a-f0-9]{12}(?:\+[a-f0-9]{8})?(?:~\d+)?$/.test(
      basename(cwd),
    )
      ? dirname(dirname(cwd))
      : cwd;
  return resolve(home, setting?.trim() || "data");
}

export async function settings(dataDir = dataDirectory()) {
  const custom = join(dataDir, "custom");
  const state = await readFile(join(custom, "plugins.json"), "utf8")
    .then(JSON.parse)
    .catch(() =>
      fail(
        "settings",
        "Не удалось прочитать состояние плагинов IVA в custom/plugins.json.",
      ),
    );
  const plugin =
    Array.isArray(state?.plugins) &&
    state.plugins.find((p: Input) => p?.name === "home-assistant");
  if (plugin?.enabled === false || plugin?.trusted !== true)
    fail(
      "untrusted",
      "Включи плагин Home Assistant и предоставь ему доверие в IVA.",
    );
  const env = await readFile(
    join(custom, "plugins", "home-assistant.env"),
    "utf8",
  )
    .then(parseEnv)
    .catch((error) => {
      if (error.code === "ENOENT") return {};
      return fail("settings", "Не удалось прочитать home-assistant.env.");
    });
  return {
    env: env as Env,
    data: join(dataDir, "plugin-data", "home-assistant"),
  };
}

export function list(value?: string) {
  return (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function entityAllowed(env: Env, id: string) {
  const ids = list(env.HA_ENTITIES);
  return !env.HA_ENTITIES?.trim() || ids.includes(id);
}

export function entity(env: Env, value: unknown) {
  const id = field(value, /^[a-z0-9_]+\.[a-z0-9_]+$/, "entity_id");
  if (!entityAllowed(env, id))
    fail("forbidden", "Сущность не разрешена в HA_ENTITIES.");
  return id;
}

export function mode(env: Env, kind: string) {
  const value = kind === "script" ? env.HA_SCRIPTS : env.HA_AUTOMATIONS;
  return value === "write" || value === "read" ? value : "off";
}

export function releaseHours(env: Env) {
  const hours = Number(env.HA_RELEASE_HOURS?.trim() || 24);
  if (![6, 12, 24, 48].includes(hours))
    fail("interval", "Укажи в HA_RELEASE_HOURS 6, 12, 24 или 48 часов.");
  return hours;
}

export function access(env: Env) {
  return {
    history: env.HA_HISTORY === "true",
    actions: list(env.HA_ACTIONS),
    scripts: mode(env, "script"),
    automations: mode(env, "automation"),
    traces: env.HA_TRACES === "true",
    entitiesRestricted: !!env.HA_ENTITIES?.trim(),
    releaseWatch: env.HA_RELEASE_WATCH === "true",
    releaseHours: releaseHours(env),
  };
}

const busy = new Set<string>();
export async function exclusive<T>(key: string, work: () => Promise<T>) {
  if (busy.has(key))
    fail("busy", "Такая операция уже выполняется. Проверь результат позже.");
  busy.add(key);
  try {
    return await work();
  } finally {
    busy.delete(key);
  }
}
