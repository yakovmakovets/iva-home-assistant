import type { Policy } from "./read-only.ts";
import {
  entity,
  entityAllowed,
  fail,
  field,
  list,
  object,
  Problem,
  type Env,
  type Input,
} from "./settings.ts";

function endpoint(env: Env) {
  const address = env.HA_URL?.trim() || "http://127.0.0.1:8123";
  if (URL.canParse(address)) {
    const url = new URL(address);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol === "https:" || (local && url.protocol === "http:")) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    )
      return url;
  }
  return fail(
    "url",
    "Задай HA_URL без пути и параметров. Используй HTTPS или HTTP на localhost.",
  );
}

export function client(env: Env, signal?: AbortSignal) {
  const url = endpoint(env);
  const token = env.HA_TOKEN?.trim();
  if (!token || /\s/.test(token))
    return fail("auth", "Укажи HA_TOKEN в настройках Home Assistant.");
  async function request(
    path: string,
    body?: Input,
    timeout = 8000,
  ): Promise<unknown> {
    const writing = body !== undefined;
    const timer = AbortSignal.timeout(timeout);
    const guard = signal ? AbortSignal.any([timer, signal]) : timer;
    try {
      const r = await fetch(url.origin + "/api/" + path, {
        method: writing ? "POST" : "GET",
        signal: guard,
        redirect: "manual",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: writing ? JSON.stringify(body) : undefined,
      });
      if (!r.ok) {
        await r.body?.cancel();
        if (r.status >= 300 && r.status < 400)
          fail(
            "redirect",
            "HA_URL перенаправляет запрос (HTTP " +
              r.status +
              "). Укажи конечный адрес Home Assistant.",
          );
        if (r.status === 401)
          fail("auth", "Home Assistant отклонил HA_TOKEN (401).");
        if (r.status === 403)
          fail(
            "forbidden",
            "Home Assistant запретил операцию (403). Проверь права пользователя.",
          );
        if (r.status === 404)
          fail("not_found", "Home Assistant не нашёл объект или API (404).");
        if (r.status === 400)
          fail(
            "invalid_config",
            "Home Assistant отклонил данные (400). Проверь структуру и параметры.",
          );
        fail(
          "http",
          "Home Assistant вернул HTTP " +
            r.status +
            ". Проверь адрес и состояние сервера.",
        );
      }
      return await r.json();
    } catch (error) {
      if (error instanceof Problem) throw error;
      const cause =
        error instanceof Error
          ? (error.cause as NodeJS.ErrnoException)?.code
          : undefined;
      let reason =
        "Соединение с Home Assistant прервано. Проверь HA_URL и сеть.";
      if (signal?.aborted) reason = "Запрос Home Assistant отменён.";
      else if (timer.aborted)
        reason = "Home Assistant не ответил за отведённое время.";
      else if (error instanceof SyntaxError)
        reason = "Вместо JSON получен некорректный ответ. Проверь HA_URL.";
      else if (cause === "ECONNREFUSED")
        reason = "Home Assistant отклонил соединение. Проверь адрес и порт.";
      else if (cause === "ENOTFOUND" || cause === "EAI_AGAIN")
        reason = "Не удалось определить адрес Home Assistant через DNS.";
      else if (cause && /CERT|SSL|TLS|SELF_SIGNED/.test(cause))
        reason =
          "Не удалось проверить HTTPS-соединение. Проверь сертификат Home Assistant.";
      return fail(
        "connection",
        reason +
          (writing
            ? " Результат записи неизвестен. Проверь состояние перед повтором."
            : ""),
      );
    }
  }
  async function installation() {
    const config = await request("config", undefined, 3500);
    if (
      !object(config) ||
      typeof config.version !== "string" ||
      !/^\d+\.\d+\.[\w.-]+$/.test(config.version)
    )
      fail("protocol", "Адрес не вернул версию Home Assistant.");
    const components = Array.isArray(config.components)
      ? config.components.filter(
          (v): v is string => typeof v === "string" && /^[a-z0-9_]+$/.test(v),
        )
      : [];
    return { version: config.version, components: [...new Set(components)] };
  }
  return {
    request,
    installation,
    version: async () => (await installation()).version,
  };
}

export type Api = ReturnType<typeof client>;
function state(row: unknown) {
  if (
    !object(row) ||
    typeof row.entity_id !== "string" ||
    typeof row.state !== "string"
  )
    fail("protocol", "Некорректные данные сущности.");
  return {
    entity_id: row.entity_id,
    state: row.state,
    last_changed: row.last_changed,
    last_updated: row.last_updated,
    attributes: row.attributes,
  };
}

export async function states(api: Api, env: Env, args: Input, policy?: Policy) {
  if (args.entity_id !== undefined) {
    const id = entity(env, args.entity_id);
    return {
      ...state(await api.request("states/" + id)),
      ...policy?.describe(id),
    };
  }
  const query = String(args.query ?? "").toLowerCase();
  const rows = await api.request("states");
  if (!Array.isArray(rows))
    fail("protocol", "Не удалось прочитать список сущностей.");
  const matches = rows
    .map(state)
    .filter((r) => entityAllowed(env, r.entity_id))
    .map((r) => {
      const attrs = object(r.attributes) ? r.attributes : {};
      return {
        entity_id: r.entity_id,
        ...policy?.describe(r.entity_id),
        name: attrs.friendly_name,
        state: r.state,
        unit: attrs.unit_of_measurement,
        last_updated: r.last_updated,
        config_id: attrs.id,
      };
    })
    .filter((r) =>
      (r.entity_id + " " + (r.name ?? "")).toLowerCase().includes(query),
    );
  const offset =
    typeof args.offset === "number" &&
    Number.isSafeInteger(args.offset) &&
    args.offset >= 0
      ? args.offset
      : 0;
  return {
    total: matches.length,
    offset,
    items: matches.slice(offset, offset + 50),
  };
}

export async function history(
  api: Api,
  env: Env,
  args: Input,
  policy?: Policy,
) {
  if (env.HA_HISTORY !== "true")
    fail("disabled", "История отключена в настройках плагина.");
  const id = entity(env, args.entity_id);
  const hours = args.hours ?? 24;
  if (
    typeof hours !== "number" ||
    !Number.isInteger(hours) ||
    hours < 1 ||
    hours > 168
  )
    fail("invalid_input", "Укажи целое число часов от 1 до 168.");
  const start = new Date(Date.now() - hours * 3600000).toISOString();
  const rows = await api.request(
    "history/period/" + start + "?filter_entity_id=" + id + "&no_attributes",
  );
  if (!Array.isArray(rows)) fail("protocol", "Не удалось прочитать историю.");
  const changes = rows
    .flat()
    .filter((r) => r?.entity_id === id)
    .map(state);
  return {
    ...policy?.describe(id),
    total: changes.length,
    changes: changes.slice(-200),
  };
}

export async function action(api: Api, env: Env, args: Input, policy?: Policy) {
  const name = field(args.action, /^[a-z0-9_]+\.[a-z0-9_]+$/, "action");
  if (!list(env.HA_ACTIONS).includes(name))
    fail("disabled", "Это действие не разрешено в HA_ACTIONS.");
  const id = entity(env, args.entity_id);
  policy?.check(id);
  const [domain, service] = name.split(".");
  if (
    id.split(".")[0] !== domain ||
    ["homeassistant", "hassio", "update"].includes(domain)
  )
    fail(
      "invalid_input",
      "Действие должно относиться к целевой сущности. Системные действия HA недоступны.",
    );
  const data = args.data ?? {};
  if (
    !object(data) ||
    Object.keys(data).some((k) =>
      /^(?:.*_id|target|entity_id|__proto__|constructor|prototype)$/.test(k),
    )
  )
    fail("invalid_input", "Цель задаётся только через entity_id.");
  if (
    [
      "script.turn_on",
      "script.toggle",
      "automation.trigger",
      "automation.turn_on",
      "automation.toggle",
    ].includes(name)
  )
    await policy?.inspectRun(id);
  const result = await api.request(
    "services/" + domain + "/" + service,
    { ...data, entity_id: id },
    20000,
  );
  if (!Array.isArray(result))
    fail("protocol", "Действие отправлено. Результат не подтверждён.");
  return {
    accepted: true,
    entity_id: id,
    changed: result.filter((r) => r?.entity_id === id).map(state),
  };
}

export async function trace(env: Env, args: Input, signal?: AbortSignal) {
  if (env.HA_TRACES !== "true")
    fail("disabled", "Трассировки отключены в настройках плагина.");
  const domain = field(args.kind, /^(script|automation)$/, "kind");
  const item_id = field(args.id, /^[a-zA-Z0-9_-]{1,128}$/, "id");
  const run_id =
    args.run_id === undefined
      ? undefined
      : field(args.run_id, /^[a-zA-Z0-9_-]{1,128}$/, "run_id");
  return socketRequest(
    env,
    { type: run_id ? "trace/get" : "trace/list", domain, item_id, run_id },
    signal,
  );
}

export function socketRequest(env: Env, command: Input, signal?: AbortSignal) {
  const registry = command.type === "config/entity_registry/list";
  const url = endpoint(env);
  if (!env.HA_TOKEN?.trim())
    fail("auth", "Укажи HA_TOKEN в настройках Home Assistant.");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/api/websocket";
  const guard = AbortSignal.any([
    AbortSignal.timeout(8000),
    ...(signal ? [signal] : []),
  ]);
  guard.throwIfAborted();
  return new Promise<unknown>((resolve, reject) => {
    const socket = new WebSocket(url);
    let step = "auth_required";
    const stop = () =>
      done(
        undefined,
        new Problem(
          "websocket",
          guard.aborted
            ? "Прервано ожидание ответа WebSocket от Home Assistant."
            : registry
              ? "Не удалось прочитать реестр устройств HA для проверки прав."
              : "Не удалось получить трассировку. Проверь WebSocket и права администратора.",
        ),
      );
    function done(result?: unknown, error?: Problem) {
      guard.removeEventListener("abort", stop);
      socket.onclose = socket.onerror = socket.onmessage = null;
      socket.close();
      if (error) reject(error);
      else resolve(result);
    }
    guard.addEventListener("abort", stop, { once: true });
    socket.onclose = socket.onerror = stop;
    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === "auth_invalid")
          return done(
            undefined,
            new Problem("auth", "Home Assistant отклонил токен."),
          );
        if (msg.type !== step) return;
        if (step === "auth_required") {
          step = "auth_ok";
          socket.send(
            JSON.stringify({
              type: "auth",
              access_token: env.HA_TOKEN?.trim(),
            }),
          );
        } else if (step === "auth_ok") {
          step = "result";
          socket.send(
            JSON.stringify({
              id: 1,
              ...command,
            }),
          );
        } else if (msg.id === 1) {
          if (msg.success) done(msg.result);
          else if (registry)
            done(
              undefined,
              new Problem(
                "registry",
                "HA не разрешил прочитать реестр сущностей. Проверь права пользователя.",
              ),
            );
          else if (msg.error?.code === "not_found")
            done(
              undefined,
              new Problem(
                "not_found",
                "Трассировка не найдена. Проверь ID и номер запуска.",
              ),
            );
          else if (msg.error?.code === "unauthorized")
            done(
              undefined,
              new Problem(
                "forbidden",
                "Нет прав на чтение трассировок. Нужен администратор HA.",
              ),
            );
          else stop();
        }
      } catch {
        stop();
      }
    };
  });
}
