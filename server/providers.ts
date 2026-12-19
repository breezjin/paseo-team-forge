import type { PaseoApi } from "./paseo-types";
import type {
  ProviderCatalogEntry,
  ProviderModelOption,
  ProviderSelection,
} from "../shared/rpc";
import type { GlobalTeam } from "../shared/schema";
import { buildDefaultGlobalTeam } from "./default-team";

const LEGACY_PROVIDER_ALIASES: Record<string, string[]> = {
  anthropic: ["claude"],
  openai: ["codex"],
  google: ["gemini", "pi"],
};

export interface ProviderCatalog {
  providers: ProviderCatalogEntry[];
  defaultSelection: ProviderSelection | null;
}

function getReadyProviders(providers: ProviderCatalogEntry[]): ProviderCatalogEntry[] {
  return providers.filter((entry) => entry.enabled && entry.status === "ready");
}

export function pickDefaultModelForProvider(
  entry: ProviderCatalogEntry,
  preferredPatterns: RegExp[] = [],
): ProviderModelOption | null {
  if (entry.models.length === 0) return null;

  for (const pattern of preferredPatterns) {
    const matched = entry.models.find(
      (model) => pattern.test(model.id) || pattern.test(model.label),
    );
    if (matched) return matched;
  }

  return entry.models.find((model) => model.isDefault) ?? entry.models[0] ?? null;
}

export function pickDefaultSelection(providers: ProviderCatalogEntry[]): ProviderSelection | null {
  const ready = getReadyProviders(providers).filter((p) => p.models.length > 0);
  const candidates =
    ready.length > 0 ? ready : providers.filter((p) => p.models.length > 0);

  if (candidates.length === 0) return null;

  const preferredOrder = ["claude", "codex", "pi", "gemini"];
  const sorted = [...candidates].sort((a, b) => {
    const aIdx = preferredOrder.indexOf(a.provider);
    const bIdx = preferredOrder.indexOf(b.provider);
    if (aIdx === -1 && bIdx === -1) return a.provider.localeCompare(b.provider);
    if (aIdx === -1) return 1;
    if (bIdx === -1) return -1;
    return aIdx - bIdx;
  });

  const primary = sorted[0];
  const model = pickDefaultModelForProvider(primary);
  if (!model) return null;
  return { provider: primary.provider, model: model.id };
}

export function resolveValidSelection(
  catalog: ProviderCatalog,
  requestedProvider?: string,
  requestedModel?: string,
): ProviderSelection | null {
  const activeProviders = getReadyProviders(catalog.providers).filter((p) => p.models.length > 0);
  const pool =
    activeProviders.length > 0
      ? activeProviders
      : catalog.providers.filter((p) => p.models.length > 0);

  if (pool.length === 0) {
    if (requestedProvider && requestedModel) {
      return { provider: requestedProvider, model: requestedModel };
    }
    return catalog.defaultSelection;
  }

  const normalizedReqProvider = requestedProvider?.trim().toLowerCase();
  let matchedProvider: ProviderCatalogEntry | undefined;

  if (normalizedReqProvider) {
    matchedProvider = pool.find((p) => p.provider.toLowerCase() === normalizedReqProvider);
    if (!matchedProvider) {
      const aliasTargets = LEGACY_PROVIDER_ALIASES[normalizedReqProvider] ?? [];
      for (const target of aliasTargets) {
        matchedProvider = pool.find((p) => p.provider.toLowerCase() === target);
        if (matchedProvider) break;
      }
    }
  }

  if (!matchedProvider) {
    return catalog.defaultSelection ?? pickDefaultSelection(pool);
  }

  const normalizedReqModel = requestedModel?.trim();
  if (normalizedReqModel) {
    const exactModel = matchedProvider.models.find(
      (m) => m.id === normalizedReqModel || m.label.toLowerCase() === normalizedReqModel.toLowerCase(),
    );
    if (exactModel) {
      return { provider: matchedProvider.provider, model: exactModel.id };
    }

    // Try fuzzy token match (e.g., sonnet -> claude-sonnet-*, opus -> claude-opus-*)
    const lower = normalizedReqModel.toLowerCase();
    const tokenPatterns: RegExp[] = [];
    if (lower.includes("opus")) tokenPatterns.push(/opus/i);
    if (lower.includes("sonnet")) tokenPatterns.push(/sonnet/i);
    if (lower.includes("haiku")) tokenPatterns.push(/haiku/i);
    if (lower.includes("flash")) tokenPatterns.push(/flash/i);
    if (lower.includes("pro")) tokenPatterns.push(/pro/i);
    if (lower.includes("gpt") || lower.includes("codex")) tokenPatterns.push(/sol|astra|gpt/i);

    const fuzzyModel = pickDefaultModelForProvider(matchedProvider, tokenPatterns);
    if (fuzzyModel) {
      return { provider: matchedProvider.provider, model: fuzzyModel.id };
    }
  }

  const defaultModel = pickDefaultModelForProvider(matchedProvider);
  if (defaultModel) {
    return { provider: matchedProvider.provider, model: defaultModel.id };
  }

  return catalog.defaultSelection ?? pickDefaultSelection(pool);
}

export function buildDefaultGlobalTeamFromCatalog(catalog: ProviderCatalog): GlobalTeam {
  const ready = getReadyProviders(catalog.providers).filter((p) => p.models.length > 0);
  const byId = new Map(ready.map((p) => [p.provider, p]));
  const fallback = catalog.defaultSelection ?? {
    provider: "claude",
    model: "claude-sonnet-4-6",
  };

  const pickRole = (
    preferredProviders: string[],
    preferredModels: RegExp[],
  ): ProviderSelection => {
    for (const providerId of preferredProviders) {
      const entry = byId.get(providerId);
      if (!entry) continue;
      const model = pickDefaultModelForProvider(entry, preferredModels);
      if (model) return { provider: entry.provider, model: model.id };
    }
    return fallback;
  };

  const orchestratorSel = pickRole(["claude", "codex", "pi", "gemini"], [/sonnet/i, /sol/i]);
  const architectSel = pickRole(["claude", "codex", "pi", "gemini"], [/opus/i, /astra/i, /pro/i]);
  const engineerSel = pickRole(["codex", "claude", "pi", "gemini"], [/sol/i, /sonnet/i]);
  const reviewerSel = pickRole(["claude", "gemini", "codex", "pi"], [/sonnet/i, /haiku/i, /flash/i]);

  return buildDefaultGlobalTeam(
    {
      orchestrator: orchestratorSel,
      architect: architectSel,
      engineer: engineerSel,
      reviewer: reviewerSel,
    },
    {
      description:
        "Default global engineering team template configured with your active Paseo providers.",
    },
  );
}

const MAX_CATALOG_MODELS_PER_PROVIDER = 30;
const MAX_MODEL_DESCRIPTION_CHARS = 60;

function truncateModelDescription(description: string | undefined): string {
  if (!description) return "";
  const compact = description.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (compact.length <= MAX_MODEL_DESCRIPTION_CHARS) return compact;
  return `${compact.slice(0, MAX_MODEL_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

export function formatCatalogForPrompt(catalog: ProviderCatalog): string {
  const ready = getReadyProviders(catalog.providers).filter((p) => p.models.length > 0);
  const pool = ready.length > 0 ? ready : catalog.providers.filter((p) => p.models.length > 0);

  if (pool.length === 0) {
    return "- No Paseo providers reported; use valid Paseo provider/model identifiers.";
  }

  return pool
    .map((entry) => {
      // Ensure default model(s) always appear first before applying the cap.
      const orderedModels = [
        ...entry.models.filter((m) => m.isDefault),
        ...entry.models.filter((m) => !m.isDefault),
      ];
      const shown = orderedModels.slice(0, MAX_CATALOG_MODELS_PER_PROVIDER);
      const hiddenCount = orderedModels.length - shown.length;
      const modelList = shown
        .map((m) => {
          const tags: string[] = [];
          if (m.isDefault) tags.push("default");
          if (m.label && m.label !== m.id) tags.push(m.label);
          const desc = truncateModelDescription(m.description);
          if (desc) tags.push(desc);
          return tags.length > 0 ? `${m.id} (${tags.join(" — ")})` : m.id;
        })
        .join(", ");
      const overflowNote = hiddenCount > 0 ? `, ... (+${hiddenCount} more)` : "";
      return `- provider: "${entry.provider}" (${entry.label}) -> models: ${modelList}${overflowNote}`;
    })
    .join("\n");
}

function normalizeModels(
  rawModels:
    | Array<{
        id: string;
        label: string;
        description?: string;
        isDefault?: boolean;
        isSelectable?: boolean;
      }>
    | undefined,
): ProviderModelOption[] {
  if (!rawModels) return [];
  const seen = new Set<string>();
  const models: ProviderModelOption[] = [];

  for (const model of rawModels) {
    if (model.isSelectable === false) continue;
    if (!model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push({
      id: model.id,
      label: model.label || model.id,
      ...(model.description ? { description: model.description } : {}),
      ...(model.isDefault ? { isDefault: true } : {}),
    });
  }

  return models;
}

export async function fetchProviderCatalog(
  paseo: PaseoApi,
  cwd?: string,
): Promise<ProviderCatalog> {
  const snapshot = await paseo.providers
    .waitForReady({ ...(cwd ? { cwd } : {}), timeoutMs: 8000 })
    .catch(() => paseo.providers.snapshot(cwd ? { cwd } : undefined));

  const entries = snapshot?.entries ?? [];

  const hydrated = await Promise.all(
    entries.map(async (entry): Promise<ProviderCatalogEntry> => {
      let models = normalizeModels(entry.models);
      const enabled = entry.enabled !== false;

      if (enabled && entry.status === "ready" && models.length === 0) {
        try {
          const res = await paseo.providers.listModels(
            entry.provider,
            cwd ? { cwd } : undefined,
          );
          models = normalizeModels(res.models);
        } catch {
          // Non-fatal: keep empty list if provider model listing fails
        }
      }

      return {
        provider: entry.provider,
        label: entry.label?.trim() || entry.provider,
        status: entry.status,
        enabled,
        models,
      };
    }),
  );

  // Sort: enabled & ready first, then enabled, then alphabetically
  hydrated.sort((a, b) => {
    const aScore = (a.enabled ? 2 : 0) + (a.status === "ready" ? 1 : 0);
    const bScore = (b.enabled ? 2 : 0) + (b.status === "ready" ? 1 : 0);
    if (aScore !== bScore) return bScore - aScore;
    return a.label.localeCompare(b.label);
  });

  return {
    providers: hydrated,
    defaultSelection: pickDefaultSelection(hydrated),
  };
}
