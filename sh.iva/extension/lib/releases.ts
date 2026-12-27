import type { Api } from "./api.ts";
import { fail, list, object, type Env } from "./settings.ts";

const site = "https://www.home-assistant.io";
const stableUrl = "https://version.home-assistant.io/stable.json";
const release = /^(20\d{2})\.([1-9]|1[0-2])\.(0|[1-9]\d{0,2})$/;
const changelog = (month: string) => site + "/changelogs/core-" + month;
export type ReadPublic = (url: string, signal?: AbortSignal) => Promise<string>;

export const readPublic: ReadPublic = async (url, signal) => {
  // Never reuse the authenticated HA client for public release notes.
  const guard = AbortSignal.any([
    AbortSignal.timeout(12000),
    ...(signal ? [signal] : []),
  ]);
  const response = await fetch(url, {
    signal: guard,
    redirect: "error",
    credentials: "omit",
  });
  if (!response.ok || !response.body)
    throw new Error("Release source unavailable");
  const decoder = new TextDecoder();
  let result = "",
    bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > 6 * 1024 * 1024) throw new Error("Release document too large");
    result += decoder.decode(chunk, { stream: true });
  }
  return result + decoder.decode();
};

function version(value: string) {
  const parsed = release.exec(value);
  if (!parsed)
    fail(
      "version",
      "Проверка поддерживает стабильные версии HA Core в формате год.месяц.номер.",
    );
  return {
    month: Number(parsed[1]) * 12 + Number(parsed[2]) - 1,
    patch: Number(parsed[3]),
  };
}
const monthName = (index: number) =>
  Math.floor(index / 12) + "." + ((index % 12) + 1);

export async function latestStable(
  read: ReadPublic,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const data = JSON.parse(await read(stableUrl, signal));
    const value = data?.homeassistant?.default;
    if (
      data.channel === "stable" &&
      typeof value === "string" &&
      release.test(value)
    )
      return value;
  } catch {
    signal?.throwIfAborted();
  }
  return fail(
    "release_source",
    "Не удалось получить стабильную версию HA Core с version.home-assistant.io. Проверь доступ к сайту.",
  );
}

function plain(html: string) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#(?:39|x27);|&apos;/gi, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

type Kind = "breaking" | "security" | "fix" | "change";
type Finding = {
  kind: Kind;
  domain: string;
  version: string;
  url: string;
  title: string;
};
const rank: Record<Kind, number> = {
  breaking: 0,
  security: 1,
  fix: 2,
  change: 3,
};
const normalize = (s: string) =>
  s.trim().toLowerCase().replace(/[_-]/g, " ").replace(/\s+/g, " ");

function changes(
  html: string,
  month: string,
  from: number,
  to: number,
  names: Map<string, string>,
  findings: Finding[],
) {
  let patch = -1,
    domain: string | undefined;
  const seen = new Set<number>();
  const url = changelog(month);
  for (const match of html.matchAll(/<(h[2-5]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const tag = match[1].toLowerCase(),
      content = match[2],
      text = plain(content);
    if (tag === "h2") {
      const label = text.split(/\s+/)[0];
      patch = /^All changes$/i.test(text)
        ? 0
        : release.test(label) && label.startsWith(month + ".")
          ? version(label).patch
          : -1;
      domain = undefined;
    } else if (tag !== "li") {
      domain = tag === "h3" ? undefined : names.get(normalize(text));
    } else if (patch >= 0 && patch >= from && patch <= to) {
      const pr = content.match(
        /github\.com\/home-assistant\/core\/pull\/(\d+)\b/,
      )?.[1];
      if (!pr) continue;
      seen.add(patch);
      const title = text.split(/\s+\(\s*@/)[0].slice(0, 180);
      const security =
        /\b(CVE-\d{4}-\d+|security (?:fix|patch|vulnerability)|fix (?:a )?(?:vulnerability|security issue))\b/i.test(
          title,
        );
      if (!domain && !security) continue;
      const kind = security
        ? "security"
        : /\b(breaking change|backward.incompatible)\b/i.test(title)
          ? "breaking"
          : /\b(fix(?:es|ed)?|repair|resolve|prevent|avoid|correct|restore|handle)\b/i.test(
                title,
              )
            ? "fix"
            : "change";
      findings.push({
        domain: domain ?? "core",
        version: month + "." + patch,
        kind,
        title,
        url: "https://github.com/home-assistant/core/pull/" + pr,
      });
    }
  }
  const last = Number.isFinite(to) ? to : Math.max(...seen, from - 1);
  for (let n = from; n <= last; n++) if (!seen.has(n)) return false;
  return (
    seen.size > 0 || (!Number.isFinite(to) && html.includes("all-changes"))
  );
}

function breaking(
  html: string,
  url: string,
  month: string,
  domains: Set<string>,
  names: Map<string, string>,
  findings: Finding[],
) {
  const section = html
    .split(/<h2\b[^>]*>\s*(?:Backward-incompatible|Breaking) changes\b/i)[1]
    ?.split(/<h2\b/i)[0];
  if (!section) return false;
  const blocks = [
    ...section.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/gi),
  ];
  let complete = blocks.length > 0;
  for (const [, block] of blocks) {
    const heading = plain(
      block.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? "",
    );
    const linked = [
      ...block.matchAll(
        /href=["'](?:https:\/\/www\.home-assistant\.io)?\/integrations\/([a-z0-9_]+)\//gi,
      ),
    ].map((m) => m[1]);
    const named = names.get(normalize(heading));
    if (named) linked.push(named);
    if (!linked.length) complete = false;
    const title = plain(
      block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? heading,
    ).slice(0, 180);
    for (const domain of new Set(linked)) {
      if (domains.has(domain))
        findings.push({
          domain,
          version: month + ".0",
          kind: "breaking",
          title,
          url: url + "#backward-incompatible-changes",
        });
    }
  }
  return complete;
}

export type Report = {
  current: string;
  latest: string;
  available: boolean;
  recommendation: string;
  findings: Finding[];
  warnings: string[];
  url: string;
  summary: string;
};

export async function checkReleases(
  api: Api,
  env: Env,
  signal?: AbortSignal,
  read: ReadPublic = readPublic,
  skipVersion?: string,
): Promise<Report> {
  const { version: current, components } = await api.installation();
  const start = version(current);
  const latest = await latestStable(read, signal);
  const end = version(latest);
  const url = changelog(monthName(end.month));
  const available =
    end.month > start.month ||
    (end.month === start.month && end.patch > start.patch);
  const base = { current, latest, available, url };
  if (!available || latest === skipVersion) {
    const summary =
      current === latest
        ? "Установлена последняя стабильная версия HA Core " + current + "."
        : available
          ? "Уведомление об этой версии уже передано Иве."
          : "Установленная версия " +
            current +
            " новее опубликованной стабильной " +
            latest +
            ".";
    return {
      ...base,
      summary,
      recommendation: summary,
      warnings: [],
      findings: [],
    };
  }
  const warnings = new Set<string>();
  const domains = new Set(components);
  const priority = new Set(list(env.HA_PRIORITY_INTEGRATIONS));
  const names = new Map<string, string>();
  for (const domain of domains) names.set(normalize(domain), domain);
  if (!domains.size)
    warnings.add("HA не вернул список загруженных интеграций.");
  const findings: Finding[] = [];
  const deadline = AbortSignal.any([
    AbortSignal.timeout(26000),
    ...(signal ? [signal] : []),
  ]);
  try {
    const catalog = JSON.parse(
      await read(
        "https://raw.githubusercontent.com/home-assistant/core/" +
          latest +
          "/homeassistant/generated/integrations.json",
        deadline,
      ),
    );
    if (!object(catalog.integration)) throw new Error();
    for (const domain of domains) {
      const name = catalog.integration[domain]?.name;
      if (typeof name === "string") names.set(normalize(name), domain);
    }
  } catch {
    warnings.add("Каталог названий интеграций недоступен.");
  }
  if (end.month - start.month >= 6)
    warnings.add("Проверены только последние шесть месяцев.");
  for (
    let index = end.month;
    index >= Math.max(end.month - 5, start.month);
    index--
  ) {
    const month = monthName(index);
    const from = index === start.month ? start.patch + 1 : 0;
    const to = index === end.month ? end.patch : Infinity;
    try {
      const html = await read(changelog(month), deadline);
      if (!changes(html, month, from, to, names, findings))
        warnings.add("Неполный журнал за " + month + ".");
      if (from === 0) {
        const path = [
          ...html.matchAll(
            /href=["'](\/blog\/\d{4}\/\d{2}\/\d{2}\/release-\d{5,6}\/)/g,
          ),
        ].find((m) =>
          m[1].endsWith("/release-" + month.replace(".", "") + "/"),
        )?.[1];
        if (
          !path ||
          !breaking(
            await read(site + path, deadline),
            site + path,
            month,
            domains,
            names,
            findings,
          )
        )
          warnings.add(
            "Не все несовместимые изменения за " +
              month +
              " удалось сопоставить.",
          );
      }
    } catch {
      warnings.add("Не удалось проверить примечания за " + month + ".");
    }
  }
  signal?.throwIfAborted();
  findings.sort(
    (a, b) =>
      rank[a.kind] - rank[b.kind] ||
      Number(priority.has(b.domain)) - Number(priority.has(a.domain)),
  );
  const breakingDomains = new Set(
    findings.filter((f) => f.kind === "breaking").map((f) => f.domain),
  );
  const security = findings.some((f) => f.kind === "security");
  const fixes = findings.some((f) => f.kind === "fix");
  const matches = [...new Set(findings.map((f) => f.domain))];
  const important = matches.filter((domain) => priority.has(domain));
  let recommendation: string;
  if (breakingDomains.size)
    recommendation =
      "Сначала проверь несовместимые изменения для " +
      [...breakingDomains].slice(0, 6).join(", ") +
      ". До проверки обновление лучше отложить.";
  else if (warnings.size)
    recommendation =
      "Данных недостаточно для уверенного вывода. Перед обновлением проверь примечания вручную.";
  else if (fixes)
    recommendation =
      "Есть исправления для загруженных интеграций. Стоит запланировать обновление после резервного копирования.";
  else if (findings.length)
    recommendation =
      "Есть изменения в используемых компонентах. Проверь их перед плановым обновлением.";
  else
    recommendation =
      "Явных изменений для загруженных интеграций не найдено. Можно дождаться планового обслуживания.";
  if (security)
    recommendation =
      "В журнале упомянуто исправление безопасности. Проверь его приоритетно. " +
      (breakingDomains.size || warnings.size
        ? recommendation
        : "Запланируй обновление в ближайшее время.");
  if (important.length)
    recommendation +=
      " Изменения затрагивают важные интеграции — " +
      important.slice(0, 6).join(", ") +
      (important.length > 6 ? " и другие." : ".");
  const others = matches.filter((domain) => !priority.has(domain));
  const affected = others.length
    ? (important.length ? " Также затронуты " : " Затронуты ") +
      others.slice(0, 8).join(", ") +
      (others.length > 8 ? " и другие" : "") +
      "."
    : "";
  const summary =
    "Home Assistant Core " +
    current +
    " → " +
    latest +
    ". " +
    recommendation +
    affected +
    (warnings.size ? " " + [...warnings][0] : "") +
    " " +
    (findings[0]?.url ?? url);
  return {
    ...base,
    summary,
    recommendation,
    warnings: [...warnings],
    findings: findings.slice(0, 25),
  };
}
