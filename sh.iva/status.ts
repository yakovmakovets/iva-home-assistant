import { client } from "./extension/lib/api.ts";
import { failure, releaseHours, type Env } from "./extension/lib/settings.ts";
import { loadState } from "./extension/lib/watch-state.ts";

async function watchStatus(env: Env) {
  if (env.HA_RELEASE_WATCH !== "true")
    return { state: "ok", detail: "Уведомления о релизах отключены." };
  const hours = releaseHours(env);
  const state = env.PLUGIN_DATA ? await loadState(env.PLUGIN_DATA) : {};
  if (state.error)
    return { state: "missing", detail: "Ошибка мониторинга. " + state.error };
  const interval = "Интервал проверки — " + hours + " ч.";
  if (!state.checked)
    return {
      state: "ok",
      detail:
        interval +
        " Ожидание первой проверки. Если она не начнётся, проверь службу IVA.",
    };
  if (Date.now() - state.checked > hours * 3600000 + 300000)
    return {
      state: "missing",
      detail: "Проверка просрочена. Проверь службу мониторинга релизов в IVA.",
    };
  return {
    state: "ok",
    detail:
      interval +
      " Стабильная версия " +
      state.latest +
      ". Проверено " +
      new Date(state.checked).toISOString() +
      ".",
  };
}

export async function status(env: Env) {
  const [api, watch] = await Promise.allSettled([
    Promise.resolve().then(() => client(env).version()),
    watchStatus(env),
  ]);
  // IVA forwards state "error" to the agent and hides the reason on the card.
  // Report unavailable dependencies directly to the owner.
  const { state, detail } =
    watch.status === "fulfilled"
      ? watch.value
      : { state: "missing", detail: failure(watch.reason).message };
  if (api.status === "rejected") {
    const issue = failure(api.reason);
    return {
      state: issue.code === "auth" ? "auth_required" : "missing",
      summary: issue.message,
      detail,
    };
  }
  return {
    state,
    summary: "Home Assistant " + api.value + " доступен.",
    detail,
  };
}
if (import.meta.main) console.log(JSON.stringify(await status(process.env)));
