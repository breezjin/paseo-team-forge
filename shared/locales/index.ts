import type { SupportedLocale } from "../settings";
import { ar } from "./ar";
import { en, type TeamForgeLocaleResource } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { ja } from "./ja";
import { ko } from "./ko";
import { ptBR } from "./pt-BR";
import { ru } from "./ru";
import { zhCN } from "./zh-CN";

export const TEAM_FORGE_RESOURCES: Readonly<Record<SupportedLocale, TeamForgeLocaleResource>> & {
  readonly en: typeof en;
} = {
  en,
  ko,
  ja,
  "zh-CN": zhCN,
  es,
  fr,
  "pt-BR": ptBR,
  ru,
  ar,
};

type LeafKey<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : LeafKey<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type TeamForgeTranslationKey = LeafKey<typeof en>;

function lookupValue(resource: Record<string, unknown>, key: string): string | undefined {
  let cursor: unknown = resource;
  for (const part of key.split(".")) {
    if (!cursor || typeof cursor !== "object" || !(part in cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return typeof cursor === "string" ? cursor : undefined;
}

export function translateKey(
  locale: SupportedLocale,
  key: TeamForgeTranslationKey,
  params?: Record<string, string | number>,
): string {
  const localized = lookupValue(
    TEAM_FORGE_RESOURCES[locale] as unknown as Record<string, unknown>,
    key,
  );
  const template =
    localized ??
    lookupValue(en as unknown as Record<string, unknown>, key) ??
    key;

  if (!params) return template;
  return template.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{{${name}}}` : String(value);
  });
}

export type { TeamForgeLocaleResource };
