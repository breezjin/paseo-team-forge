import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Loading, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  findDirectChildTeams,
  resolveGlobalTeam,
  wouldCreateInheritanceCycle,
  type ResolvedGlobalTeam,
} from "../shared/inheritance";
import {
  deleteGlobalTeamRpc,
  generateGlobalTeamRpc,
  listGlobalTeamsRpc,
  listProvidersRpc,
  saveGlobalTeamRpc,
  type ProviderSelection,
} from "../shared/rpc";
import {
  GlobalTeamSchema,
  type GlobalTeam,
  type MemberOverride,
  type TeamMember,
} from "../shared/schema";
import { useTeamForgeI18n } from "./i18n";
import { LanguagePickerBar } from "./LanguagePickerBar";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  ActionButton,
  ErrorBanner,
  SectionCard,
  SourceBadge,
  TextField,
  WarningBanner,
} from "./ui-parts";

const GLOBAL_TEAMS_QUERY_KEY = ["teamForge", "globalTeams"] as const;
const PROVIDERS_QUERY_KEY = ["teamForge", "providers"] as const;

function createEmptyTeamDraft(defaultSel: ProviderSelection | null): GlobalTeam {
  const provider = defaultSel?.provider ?? "claude";
  const model = defaultSel?.model ?? "claude-sonnet-4-6";
  return {
    id: "",
    name: "",
    description: "",
    orchestrator: {
      provider,
      model,
      basePrompt: "Coordinate the team members below and verify all work before completion.",
    },
    members: [
      {
        id: "engineer",
        role: "Senior Engineer",
        provider,
        model,
        prompt: "Implement focused, well-tested changes.",
      },
    ],
  };
}

function createEmptyMemberDraft(
  index: number,
  defaultSel: ProviderSelection | null,
): TeamMember {
  return {
    id: `member-${index + 1}`,
    role: "",
    provider: defaultSel?.provider ?? "claude",
    model: defaultSel?.model ?? "claude-sonnet-4-6",
    prompt: "",
  };
}

function createSubTeamDraft(parentTeam: GlobalTeam): GlobalTeam {
  return {
    id: `${parentTeam.id}-sub`,
    name: "",
    description: "",
    extends: parentTeam.id,
    orchestrator: {
      provider: parentTeam.orchestrator.provider,
      model: parentTeam.orchestrator.model,
      basePrompt: "",
    },
    members: [],
    excludeMembers: [],
    overrideMembers: {},
  };
}

function cleanMemberOverride(override: MemberOverride): MemberOverride | null {
  const cleaned: MemberOverride = {};
  if (override.role?.trim()) cleaned.role = override.role.trim();
  if (override.provider?.trim()) cleaned.provider = override.provider.trim();
  if (override.model?.trim()) cleaned.model = override.model.trim();
  if (override.replacePrompt !== undefined && override.replacePrompt.trim().length > 0) {
    cleaned.replacePrompt = override.replacePrompt;
  }
  if (override.appendPrompt !== undefined && override.appendPrompt.trim().length > 0) {
    cleaned.appendPrompt = override.appendPrompt;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function cloneTeam(team: GlobalTeam): GlobalTeam {
  return {
    ...team,
    description: team.description ?? "",
    ...(team.extends ? { extends: team.extends } : {}),
    orchestrator: {
      ...team.orchestrator,
      ...(team.orchestrator.handoff ? { handoff: { ...team.orchestrator.handoff } } : {}),
    },
    members: team.members.map((member) => ({ ...member })),
    excludeMembers: [...(team.excludeMembers ?? [])],
    overrideMembers: Object.fromEntries(
      Object.entries(team.overrideMembers ?? {}).map(([key, value]) => [key, { ...value }]),
    ),
  };
}

export function GlobalTeamsScreen({ theme, layout }: PluginScreenProps) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const i18n = useTeamForgeI18n();
  const { t } = i18n;

  const listGlobalTeams = useRpc(listGlobalTeamsRpc);
  const listProviders = useRpc(listProvidersRpc);
  const saveGlobalTeam = useRpc(saveGlobalTeamRpc);
  const deleteGlobalTeam = useRpc(deleteGlobalTeamRpc);
  const generateGlobalTeam = useRpc(generateGlobalTeamRpc);

  const teamsQuery = useQuery({
    queryKey: GLOBAL_TEAMS_QUERY_KEY,
    queryFn: () => listGlobalTeams({}),
  });

  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: () => listProviders({}),
  });

  const providers = providersQuery.data?.providers ?? [];
  const defaultSelection = providersQuery.data?.defaultSelection ?? null;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [draft, setDraft] = useState<GlobalTeam | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [expandedInheritedOverrides, setExpandedInheritedOverrides] = useState<
    Record<string, boolean>
  >({});

  // Prompt Team Builder state
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState("");
  const [generatorSelection, setGeneratorSelection] = useState<ProviderSelection | null>(null);
  const [showGeneratorModel, setShowGeneratorModel] = useState(false);
  const [generationSummary, setGenerationSummary] = useState<string | null>(null);

  const teams = teamsQuery.data?.teams ?? [];

  const resolvedTeamsById = useMemo(() => {
    const map = new Map<string, ResolvedGlobalTeam>();
    for (const team of teams) {
      try {
        map.set(team.id, resolveGlobalTeam(team.id, teams));
      } catch {
        // Ignore broken chains in list summary; warnings surface when selected/saved
      }
    }
    return map;
  }, [teams]);

  const validParentTeams = useMemo(() => {
    const currentId = draft?.id.trim() ?? "";
    return teams.filter(
      (candidate) => !wouldCreateInheritanceCycle(teams, currentId, candidate.id),
    );
  }, [teams, draft?.id]);

  const resolvedParent = useMemo<ResolvedGlobalTeam | null>(() => {
    const parentId = draft?.extends?.trim();
    if (!parentId) return null;
    try {
      return resolveGlobalTeam(parentId, teams);
    } catch {
      return null;
    }
  }, [draft?.extends, teams]);

  const directChildTeams = useMemo(() => {
    if (isCreating || !selectedId) return [];
    return findDirectChildTeams(teams, selectedId);
  }, [teams, isCreating, selectedId]);

  useEffect(() => {
    if (!generatorSelection && defaultSelection) {
      setGeneratorSelection(defaultSelection);
    }
  }, [generatorSelection, defaultSelection]);

  useEffect(() => {
    if (isCreating || draft !== null) return;
    if (!layout.compact && teams.length > 0) {
      const first = teams[0];
      setSelectedId(first.id);
      setDraft(cloneTeam(first));
    }
  }, [teams, isCreating, draft, layout.compact]);

  const saveMutation = useMutation({
    mutationFn: (team: GlobalTeam) => saveGlobalTeam({ team }),
    onSuccess: ({ team }) => {
      setIsCreating(false);
      setSelectedId(team.id);
      setDraft(cloneTeam(team));
      setValidationError(null);
      setConfirmDelete(false);
      void queryClient.invalidateQueries({ queryKey: GLOBAL_TEAMS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "workspace"] });
      toast.show(t("globalTeams.savedToast", { name: team.name }), { variant: "success" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteGlobalTeam({ id }),
    onSuccess: (_res, deletedId) => {
      setConfirmDelete(false);
      setValidationError(null);
      setIsCreating(false);
      if (selectedId === deletedId) {
        setSelectedId(null);
        setDraft(null);
      }
      void queryClient.invalidateQueries({ queryKey: GLOBAL_TEAMS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["teamForge", "workspace"] });
      toast.show(t("globalTeams.deletedToast", { id: deletedId }), { variant: "info" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const generateMutation = useMutation({
    mutationFn: (mode: "new" | "refine") => {
      const trimmed = promptText.trim();
      if (!trimmed) {
        throw new Error(t("globalTeams.promptRequiredError"));
      }

      const currentForRefine =
        mode === "refine" && draft
          ? GlobalTeamSchema.safeParse(draft).success
            ? GlobalTeamSchema.parse(draft)
            : undefined
          : undefined;

      return generateGlobalTeam({
        prompt: trimmed,
        ...(generatorSelection?.provider ? { provider: generatorSelection.provider } : {}),
        ...(generatorSelection?.model ? { model: generatorSelection.model } : {}),
        ...(currentForRefine ? { currentTeam: currentForRefine } : {}),
      });
    },
    onSuccess: (res, mode) => {
      if (mode === "new") {
        setIsCreating(true);
        setSelectedId(null);
      }
      setDraft(cloneTeam(res.team));
      setValidationError(null);
      setConfirmDelete(false);
      setGenerationSummary(
        t("globalTeams.generatedSummaryLine", {
          summary: res.summary,
          provider: res.usedProvider,
          model: res.usedModel,
        }),
      );
      toast.show(t("globalTeams.generatedToast"), { variant: "success" });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      setValidationError(message);
      toast.error(message);
    },
  });

  const handleSelectTeam = (team: GlobalTeam) => {
    setIsCreating(false);
    setSelectedId(team.id);
    setDraft(cloneTeam(team));
    setValidationError(null);
    setConfirmDelete(false);
    setGenerationSummary(null);
    setExpandedInheritedOverrides({});
  };

  const handleStartCreate = (openPrompt = false) => {
    setIsCreating(true);
    setSelectedId(null);
    setDraft(createEmptyTeamDraft(defaultSelection));
    setValidationError(null);
    setConfirmDelete(false);
    setGenerationSummary(null);
    setExpandedInheritedOverrides({});
    if (openPrompt) setPromptOpen(true);
  };

  const handleStartCreateSubTeam = (parentTeam: GlobalTeam) => {
    const resolved = resolvedTeamsById.get(parentTeam.id)?.team ?? parentTeam;
    setIsCreating(true);
    setSelectedId(null);
    setDraft(createSubTeamDraft(resolved));
    setValidationError(null);
    setConfirmDelete(false);
    setGenerationSummary(null);
    setExpandedInheritedOverrides({});
  };

  const toggleExcludeInheritedMember = (memberId: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const current = prev.excludeMembers ?? [];
      const next = current.includes(memberId)
        ? current.filter((id) => id !== memberId)
        : [...current, memberId];
      return { ...prev, excludeMembers: next };
    });
  };

  const updateInheritedOverride = (memberId: string, patch: Partial<MemberOverride>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const currentOverrides = prev.overrideMembers ?? {};
      const current = currentOverrides[memberId] ?? {};
      return {
        ...prev,
        overrideMembers: {
          ...currentOverrides,
          [memberId]: { ...current, ...patch },
        },
      };
    });
  };

  const resetInheritedOverride = (memberId: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = { ...(prev.overrideMembers ?? {}) };
      delete next[memberId];
      return { ...prev, overrideMembers: next };
    });
  };

  const handleSave = () => {
    if (!draft) return;

    const extendsId = draft.extends?.trim() || undefined;
    const excludedIds = extendsId
      ? Array.from(
          new Set(
            (draft.excludeMembers ?? [])
              .map((id) => id.trim())
              .filter((id) => id.length > 0),
          ),
        )
      : [];

    const cleanedOverrides: Record<string, MemberOverride> = {};
    if (extendsId && draft.overrideMembers) {
      for (const [memberId, override] of Object.entries(draft.overrideMembers)) {
        if (excludedIds.includes(memberId)) continue;
        const cleaned = cleanMemberOverride(override);
        if (cleaned) cleanedOverrides[memberId] = cleaned;
      }
    }

    const normalized: GlobalTeam = {
      id: draft.id.trim(),
      name: draft.name.trim(),
      ...(draft.description && draft.description.trim().length > 0
        ? { description: draft.description.trim() }
        : {}),
      ...(extendsId ? { extends: extendsId } : {}),
      orchestrator: {
        provider: draft.orchestrator.provider.trim(),
        model: draft.orchestrator.model.trim(),
        basePrompt: draft.orchestrator.basePrompt,
        ...(draft.orchestrator.handoff
          ? {
              handoff: {
                enabled: draft.orchestrator.handoff.enabled,
                preserveTeamRoster: draft.orchestrator.handoff.preserveTeamRoster ?? true,
                ...(draft.orchestrator.handoff.defaultTargetProvider?.trim()
                  ? {
                      defaultTargetProvider:
                        draft.orchestrator.handoff.defaultTargetProvider.trim(),
                    }
                  : {}),
                ...(draft.orchestrator.handoff.defaultTargetModel?.trim()
                  ? { defaultTargetModel: draft.orchestrator.handoff.defaultTargetModel.trim() }
                  : {}),
                ...(draft.orchestrator.handoff.instructions?.trim()
                  ? { instructions: draft.orchestrator.handoff.instructions.trim() }
                  : {}),
              },
            }
          : {}),
      },
      members: draft.members.map((m) => ({
        id: m.id.trim(),
        role: m.role.trim(),
        provider: m.provider.trim(),
        model: m.model.trim(),
        prompt: m.prompt,
      })),
      ...(excludedIds.length > 0 ? { excludeMembers: excludedIds } : {}),
      ...(Object.keys(cleanedOverrides).length > 0 ? { overrideMembers: cleanedOverrides } : {}),
    };

    const parsed = GlobalTeamSchema.safeParse(normalized);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const pathStr = firstIssue?.path.length ? `${firstIssue.path.join(".")}: ` : "";
      setValidationError(`${pathStr}${firstIssue?.message ?? t("globalTeams.invalidConfig")}`);
      return;
    }

    setValidationError(null);
    saveMutation.mutate(parsed.data);
  };

  const updateMember = (index: number, patch: Partial<TeamMember>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const members = prev.members.map((m, idx) => (idx === index ? { ...m, ...patch } : m));
      return { ...prev, members };
    });
  };

  const removeMember = (index: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, members: prev.members.filter((_, idx) => idx !== index) };
    });
  };

  const addMember = () => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        members: [...prev.members, createEmptyMemberDraft(prev.members.length, defaultSelection)],
      };
    });
  };

  if (teamsQuery.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <Loading />
      </View>
    );
  }

  const padding = layout.compact ? 14 : 20;
  const showListPane = !layout.compact || draft === null;
  const showEditorPane = !layout.compact || draft !== null;
  const readyProviderCount = providers.filter((p) => p.enabled && p.status === "ready").length;

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: padding,
          paddingVertical: 14,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexShrink: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text
              style={{
                color: theme.colors.foreground,
                fontSize: layout.compact ? 18 : 20,
                fontWeight: "700",
              }}
            >
              {t("globalTeams.title")}
            </Text>
            <SourceBadge
              label={t("globalTeams.providersCount", { count: readyProviderCount })}
              variant={readyProviderCount > 0 ? "good" : "warn"}
              theme={theme}
            />
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {teamsQuery.data?.storageDir ?? "~/.paseo/team-forge/teams"}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <LanguagePickerBar i18n={i18n} theme={theme} compact={layout.compact} />
          <ActionButton
            label={t("common.refresh")}
            theme={theme}
            compact
            onPress={() => {
              void teamsQuery.refetch();
              void providersQuery.refetch();
            }}
          />
          <ActionButton
            label={promptOpen ? t("globalTeams.hidePromptBuilder") : t("globalTeams.promptBuilder")}
            theme={theme}
            compact
            onPress={() => {
              if (!draft) {
                handleStartCreate(true);
              } else {
                setPromptOpen((open) => !open);
              }
            }}
          />
          <ActionButton
            label={t("globalTeams.newTeam")}
            theme={theme}
            variant="primary"
            compact
            onPress={() => handleStartCreate(false)}
          />
        </View>
      </View>

      {teamsQuery.error ? (
        <View style={{ padding }}>
          <ErrorBanner
            message={
              teamsQuery.error instanceof Error
                ? teamsQuery.error.message
                : String(teamsQuery.error)
            }
            theme={theme}
          />
        </View>
      ) : null}

      <View style={{ flex: 1, flexDirection: layout.compact ? "column" : "row" }}>
        {showListPane ? (
          <View
            style={{
              width: layout.compact ? "100%" : 280,
              flex: layout.compact ? 1 : undefined,
              borderRightWidth: layout.compact ? 0 : 1,
              borderColor: theme.colors.border,
            }}
          >
            <ScrollView contentContainerStyle={{ padding, gap: 10 }}>
              <WarningBanner
                warnings={teamsQuery.data?.warnings ?? []}
                title={t("common.warnings")}
                theme={theme}
              />

              {teams.length === 0 ? (
                <SectionCard
                  title={t("globalTeams.teamsListTitle", { count: 0 })}
                  subtitle={t("globalTeams.noTeams")}
                  theme={theme}
                >
                  <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                    <ActionButton
                      label={t("globalTeams.buildWithPrompt")}
                      variant="primary"
                      theme={theme}
                      onPress={() => handleStartCreate(true)}
                    />
                    <ActionButton
                      label={t("globalTeams.createManually")}
                      theme={theme}
                      onPress={() => handleStartCreate(false)}
                    />
                  </View>
                </SectionCard>
              ) : (
                teams.map((team) => {
                  const active = !isCreating && selectedId === team.id;
                  const resolved = resolvedTeamsById.get(team.id);
                  const effectiveMemberCount = resolved?.team.members.length ?? team.members.length;
                  const childCount = findDirectChildTeams(teams, team.id).length;
                  return (
                    <Pressable
                      key={team.id}
                      accessibilityRole="button"
                      accessibilityLabel={`Select global team ${team.name}`}
                      onPress={() => handleSelectTeam(team)}
                      style={({ pressed }) => ({
                        backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        borderRadius: 10,
                        padding: 12,
                        gap: 6,
                        opacity: pressed ? 0.85 : 1,
                      })}
                    >
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <Text
                          style={{
                            color: theme.colors.foreground,
                            fontSize: 14,
                            fontWeight: "700",
                            flexShrink: 1,
                          }}
                        >
                          {team.name}
                        </Text>
                        <SourceBadge
                          label={t("globalTeams.membersCountBadge", { count: effectiveMemberCount })}
                          variant="global"
                          theme={theme}
                        />
                      </View>
                      {(team.extends || childCount > 0) ? (
                        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                          {team.extends ? (
                            <SourceBadge
                              label={t("globalTeams.extendsBadge", { parent: team.extends })}
                              variant="override"
                              theme={theme}
                            />
                          ) : null}
                          {childCount > 0 ? (
                            <SourceBadge
                              label={t("globalTeams.subTeamsCountBadge", { count: childCount })}
                              variant="local"
                              theme={theme}
                            />
                          ) : null}
                        </View>
                      ) : null}
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        ID: {team.id}
                      </Text>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        {t("workspace.orchestratorMeta", {
                          provider: team.orchestrator.provider,
                          model: team.orchestrator.model,
                        })}
                      </Text>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        ) : null}

        {showEditorPane ? (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding, gap: 14 }}>
            {layout.compact ? (
              <View style={{ flexDirection: "row" }}>
                <ActionButton
                  label={t("globalTeams.backToTeams")}
                  theme={theme}
                  compact
                  onPress={() => {
                    setDraft(null);
                    setIsCreating(false);
                    setValidationError(null);
                    setConfirmDelete(false);
                  }}
                />
              </View>
            ) : null}

            {!draft ? (
              <SectionCard
                title={t("globalTeams.selectTeamTitle")}
                subtitle={t("globalTeams.selectOrCreate")}
                theme={theme}
              >
                <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                  <ActionButton
                    label={t("globalTeams.buildWithPrompt")}
                    variant="primary"
                    theme={theme}
                    onPress={() => handleStartCreate(true)}
                  />
                  <ActionButton
                    label={t("globalTeams.newTeam")}
                    theme={theme}
                    onPress={() => handleStartCreate(false)}
                  />
                </View>
              </SectionCard>
            ) : (
              <>
                <ErrorBanner message={validationError} theme={theme} />

                {generationSummary ? (
                  <View
                    style={{
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.accent,
                      borderRadius: 10,
                      padding: 12,
                      gap: 4,
                    }}
                  >
                    <Text
                      style={{
                        color: theme.colors.accent,
                        fontSize: 12,
                        fontWeight: "700",
                      }}
                    >
                      {t("globalTeams.generatedFromPromptTitle")}
                    </Text>
                    <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
                      {generationSummary}
                    </Text>
                  </View>
                ) : null}

                {promptOpen ? (
                  <SectionCard
                    title={t("globalTeams.promptBuilderTitle")}
                    subtitle={t("globalTeams.promptBuilderSubtitle")}
                    trailing={
                      <ActionButton
                        label={
                          showGeneratorModel
                            ? t("globalTeams.hideModel")
                            : t("globalTeams.generatorModel")
                        }
                        compact
                        theme={theme}
                        onPress={() => setShowGeneratorModel((v) => !v)}
                      />
                    }
                    theme={theme}
                  >
                    <TextField
                      label={t("globalTeams.promptBuilderLabel")}
                      value={promptText}
                      placeholder={t("globalTeams.promptBuilderPlaceholder")}
                      multiline
                      minHeight={76}
                      onChangeText={setPromptText}
                      theme={theme}
                    />

                    {showGeneratorModel ? (
                      <ProviderModelPicker
                        label={t("globalTeams.generatorModel")}
                        providers={providers}
                        provider={generatorSelection?.provider ?? defaultSelection?.provider ?? ""}
                        model={generatorSelection?.model ?? defaultSelection?.model ?? ""}
                        onChange={setGeneratorSelection}
                        theme={theme}
                        compact={layout.compact}
                      />
                    ) : (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        {t("globalTeams.generatorLabel", {
                          target: generatorSelection
                            ? `${generatorSelection.provider}/${generatorSelection.model}`
                            : defaultSelection
                              ? `${defaultSelection.provider}/${defaultSelection.model}`
                              : t("globalTeams.defaultPaseoProvider"),
                        })}
                      </Text>
                    )}

                    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                      <ActionButton
                        label={
                          generateMutation.isPending
                            ? t("globalTeams.generating")
                            : t("globalTeams.generateNewDraft")
                        }
                        variant="primary"
                        disabled={generateMutation.isPending || promptText.trim().length === 0}
                        theme={theme}
                        onPress={() => generateMutation.mutate("new")}
                      />
                      {!isCreating ? (
                        <ActionButton
                          label={
                            generateMutation.isPending
                              ? t("globalTeams.refining")
                              : t("globalTeams.refineCurrentDraft")
                          }
                          disabled={generateMutation.isPending || promptText.trim().length === 0}
                          theme={theme}
                          onPress={() => generateMutation.mutate("refine")}
                        />
                      ) : null}
                    </View>
                  </SectionCard>
                ) : null}

                <SectionCard
                  title={
                    isCreating
                      ? t("globalTeams.newTeamTitle")
                      : t("globalTeams.editTeamTitle", { id: draft.name || draft.id })
                  }
                  subtitle="~/.paseo/team-forge/teams/<id>.json"
                  trailing={
                    !isCreating && selectedId ? (
                      <ActionButton
                        label={t("globalTeams.createSubTeam")}
                        compact
                        theme={theme}
                        onPress={() => {
                          const current = teams.find((item) => item.id === selectedId);
                          if (current) handleStartCreateSubTeam(current);
                        }}
                      />
                    ) : undefined
                  }
                  theme={theme}
                >
                  <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                    <TextField
                      label={t("globalTeams.teamIdLabel")}
                      hint={
                        isCreating
                          ? t("globalTeams.teamIdHintCreate")
                          : t("globalTeams.teamIdHintImmutable")
                      }
                      value={draft.id}
                      editable={isCreating}
                      placeholder="core-engineering"
                      onChangeText={(id) => setDraft((prev) => (prev ? { ...prev, id } : prev))}
                      theme={theme}
                    />
                    <TextField
                      label={t("globalTeams.teamNameLabel")}
                      value={draft.name}
                      placeholder="Core Engineering"
                      onChangeText={(name) => setDraft((prev) => (prev ? { ...prev, name } : prev))}
                      theme={theme}
                    />
                  </View>

                  <TextField
                    label={t("globalTeams.descriptionLabel")}
                    value={draft.description ?? ""}
                    placeholder={t("globalTeams.descriptionPlaceholder")}
                    onChangeText={(description) =>
                      setDraft((prev) => (prev ? { ...prev, description } : prev))
                    }
                    theme={theme}
                  />

                  <View style={{ gap: 6 }}>
                    <Text
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {t("globalTeams.parentTeamLabel")}
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {t("globalTeams.parentTeamHint")}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  extends: undefined,
                                  excludeMembers: [],
                                  overrideMembers: {},
                                }
                              : prev,
                          )
                        }
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 7,
                          borderWidth: 1,
                          borderColor: !draft.extends ? theme.colors.accent : theme.colors.border,
                          backgroundColor: !draft.extends
                            ? theme.colors.surface2
                            : theme.colors.surface0,
                        }}
                      >
                        <Text
                          style={{
                            color: !draft.extends
                              ? theme.colors.foreground
                              : theme.colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: !draft.extends ? "700" : "500",
                          }}
                        >
                          {t("globalTeams.parentTeamNone")}
                        </Text>
                      </Pressable>

                      {validParentTeams.map((candidate) => {
                        const selected = draft.extends === candidate.id;
                        return (
                          <Pressable
                            key={candidate.id}
                            accessibilityRole="button"
                            onPress={() =>
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      extends: candidate.id,
                                    }
                                  : prev,
                              )
                            }
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 7,
                              borderWidth: 1,
                              borderColor: selected ? theme.colors.accent : theme.colors.border,
                              backgroundColor: selected
                                ? theme.colors.surface2
                                : theme.colors.surface0,
                            }}
                          >
                            <Text
                              style={{
                                color: selected
                                  ? theme.colors.foreground
                                  : theme.colors.foregroundMuted,
                                fontSize: 12,
                                fontWeight: selected ? "700" : "500",
                              }}
                            >
                              {candidate.name} ({candidate.id})
                              {candidate.extends ? ` ↳ ${candidate.extends}` : ""}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {resolvedParent ? (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 2 }}>
                        <SourceBadge
                          label={t("globalTeams.inheritanceChainLabel", {
                            chain: [
                              ...resolvedParent.inheritanceChain,
                              draft.id.trim() || "new-sub-team",
                            ].join(" → "),
                          })}
                          variant="override"
                          theme={theme}
                        />
                      </View>
                    ) : null}
                  </View>
                </SectionCard>

                <SectionCard
                  title={t("globalTeams.orchestratorSection")}
                  subtitle={t("globalTeams.orchestratorSubtitle")}
                  theme={theme}
                >
                  <ProviderModelPicker
                    label={t("globalTeams.orchestratorPickerLabel")}
                    providers={providers}
                    provider={draft.orchestrator.provider}
                    model={draft.orchestrator.model}
                    onChange={({ provider, model }) =>
                      setDraft((prev) =>
                        prev
                          ? {
                              ...prev,
                              orchestrator: { ...prev.orchestrator, provider, model },
                            }
                          : prev,
                      )
                    }
                    theme={theme}
                    compact={layout.compact}
                  />

                  <TextField
                    label={t("globalTeams.basePromptLabel")}
                    hint={draft.extends ? t("globalTeams.basePromptInheritHint") : undefined}
                    value={draft.orchestrator.basePrompt}
                    placeholder={t("globalTeams.basePromptPlaceholder")}
                    multiline
                    onChangeText={(basePrompt) =>
                      setDraft((prev) =>
                        prev
                          ? { ...prev, orchestrator: { ...prev.orchestrator, basePrompt } }
                          : prev,
                      )
                    }
                    theme={theme}
                  />
                </SectionCard>

                <SectionCard
                  title={t("handoff.configTitle")}
                  subtitle={t("handoff.configSubtitle")}
                  trailing={
                    <ActionButton
                      label={
                        draft.orchestrator.handoff?.enabled
                          ? t("common.enabled")
                          : t("common.disabled")
                      }
                      variant={draft.orchestrator.handoff?.enabled ? "primary" : "secondary"}
                      compact
                      theme={theme}
                      onPress={() =>
                        setDraft((prev) => {
                          if (!prev) return prev;
                          const nextEnabled = !(prev.orchestrator.handoff?.enabled ?? false);
                          return {
                            ...prev,
                            orchestrator: {
                              ...prev.orchestrator,
                              handoff: {
                                preserveTeamRoster: true,
                                ...(prev.orchestrator.handoff ?? {}),
                                enabled: nextEnabled,
                              },
                            },
                          };
                        })
                      }
                    />
                  }
                  theme={theme}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                    {draft.orchestrator.handoff?.enabled
                      ? t("handoff.globalEnabledHint")
                      : t("handoff.globalDisabledHint")}
                  </Text>

                  {draft.orchestrator.handoff?.enabled ? (
                    <View style={{ gap: 10 }}>
                      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                        <ActionButton
                          label={
                            (draft.orchestrator.handoff.preserveTeamRoster ?? true)
                              ? t("handoff.preserveRosterOn")
                              : t("handoff.preserveRosterOff")
                          }
                          compact
                          theme={theme}
                          onPress={() =>
                            setDraft((prev) => {
                              if (!prev) return prev;
                              const cur = prev.orchestrator.handoff ?? { enabled: true };
                              return {
                                ...prev,
                                orchestrator: {
                                  ...prev.orchestrator,
                                  handoff: {
                                    ...cur,
                                    preserveTeamRoster: !(cur.preserveTeamRoster ?? true),
                                  },
                                },
                              };
                            })
                          }
                        />
                      </View>

                      <ProviderModelPicker
                        label={t("handoff.defaultReceivingLabel")}
                        providers={providers}
                        provider={draft.orchestrator.handoff.defaultTargetProvider ?? ""}
                        model={draft.orchestrator.handoff.defaultTargetModel ?? ""}
                        allowInherit
                        inheritLabel={t("handoff.sameAsOrchestrator", {
                          target: `${draft.orchestrator.provider}/${draft.orchestrator.model}`,
                        })}
                        onChange={({ provider, model }) =>
                          setDraft((prev) => {
                            if (!prev) return prev;
                            const cur = prev.orchestrator.handoff ?? { enabled: true };
                            return {
                              ...prev,
                              orchestrator: {
                                ...prev.orchestrator,
                                handoff: {
                                  ...cur,
                                  defaultTargetProvider: provider || undefined,
                                  defaultTargetModel: model || undefined,
                                },
                              },
                            };
                          })
                        }
                        theme={theme}
                        compact={layout.compact}
                      />

                      <TextField
                        label={t("handoff.customInstructionsLabel")}
                        value={draft.orchestrator.handoff.instructions ?? ""}
                        placeholder={t("handoff.customInstructionsPlaceholder")}
                        multiline
                        minHeight={64}
                        onChangeText={(instructions) =>
                          setDraft((prev) => {
                            if (!prev) return prev;
                            const cur = prev.orchestrator.handoff ?? { enabled: true };
                            return {
                              ...prev,
                              orchestrator: {
                                ...prev.orchestrator,
                                handoff: {
                                  ...cur,
                                  instructions,
                                },
                              },
                            };
                          })
                        }
                        theme={theme}
                      />
                    </View>
                  ) : null}
                </SectionCard>

                {resolvedParent ? (
                  <SectionCard
                    title={t("globalTeams.inheritedMembersTitle", {
                      count: resolvedParent.team.members.length,
                    })}
                    subtitle={t("globalTeams.inheritedMembersSubtitle", {
                      parent: `${resolvedParent.team.name} (${resolvedParent.team.id})`,
                    })}
                    theme={theme}
                  >
                    {resolvedParent.team.members.length === 0 ? (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                        {t("globalTeams.noMembers")}
                      </Text>
                    ) : (
                      resolvedParent.team.members.map((member) => {
                        const isExcluded = (draft.excludeMembers ?? []).includes(member.id);
                        const override = draft.overrideMembers?.[member.id] ?? {};
                        const hasOverride = cleanMemberOverride(override) !== null;
                        const expanded = Boolean(expandedInheritedOverrides[member.id]);
                        const origin = resolvedParent.memberOrigins[member.id];

                        return (
                          <View
                            key={member.id}
                            style={{
                              backgroundColor: theme.colors.surface0,
                              borderWidth: 1,
                              borderColor: isExcluded
                                ? theme.colors.statusDanger
                                : hasOverride
                                  ? theme.colors.statusWarning
                                  : theme.colors.border,
                              borderRadius: 8,
                              padding: 12,
                              gap: 10,
                              opacity: isExcluded ? 0.72 : 1,
                            }}
                          >
                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                flexWrap: "wrap",
                              }}
                            >
                              <View
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                  flexShrink: 1,
                                }}
                              >
                                <Text
                                  style={{
                                    color: theme.colors.foreground,
                                    fontSize: 13,
                                    fontWeight: "700",
                                  }}
                                >
                                  {member.role} ({member.id})
                                </Text>
                                <SourceBadge
                                  label={
                                    isExcluded
                                      ? t("workspace.badgeExcluded")
                                      : hasOverride
                                        ? t("workspace.badgeOverride")
                                        : t("globalTeams.inheritedFromBadge", {
                                            team: origin?.definedInTeamId ?? resolvedParent.team.id,
                                          })
                                  }
                                  variant={
                                    isExcluded ? "excluded" : hasOverride ? "override" : "global"
                                  }
                                  theme={theme}
                                />
                              </View>
                              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                                {!isExcluded ? (
                                  <ActionButton
                                    label={
                                      expanded
                                        ? t("workspace.hideOverride")
                                        : t("workspace.overrideAction")
                                    }
                                    compact
                                    theme={theme}
                                    onPress={() =>
                                      setExpandedInheritedOverrides((prev) => ({
                                        ...prev,
                                        [member.id]: !prev[member.id],
                                      }))
                                    }
                                  />
                                ) : null}
                                <ActionButton
                                  label={
                                    isExcluded
                                      ? t("workspace.restoreAction")
                                      : t("workspace.excludeMember")
                                  }
                                  variant={isExcluded ? "primary" : "danger"}
                                  compact
                                  theme={theme}
                                  onPress={() => toggleExcludeInheritedMember(member.id)}
                                />
                              </View>
                            </View>

                            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                              {member.provider}/{member.model}
                            </Text>

                            {!isExcluded && expanded ? (
                              <View
                                style={{
                                  gap: 10,
                                  paddingTop: 8,
                                  borderTopWidth: 1,
                                  borderColor: theme.colors.border,
                                }}
                              >
                                <TextField
                                  label={t("globalTeams.memberRoleLabel")}
                                  value={override.role ?? ""}
                                  placeholder={member.role}
                                  onChangeText={(role) =>
                                    updateInheritedOverride(member.id, { role })
                                  }
                                  theme={theme}
                                />
                                <ProviderModelPicker
                                  label={t("workspace.overridePickerLabel")}
                                  providers={providers}
                                  provider={override.provider ?? ""}
                                  model={override.model ?? ""}
                                  allowInherit
                                  inheritLabel={t("workspace.inheritModelLabel", {
                                    provider: member.provider,
                                    model: member.model,
                                  })}
                                  onChange={({ provider, model }) =>
                                    updateInheritedOverride(member.id, {
                                      provider: provider || undefined,
                                      model: model || undefined,
                                    })
                                  }
                                  theme={theme}
                                  compact={layout.compact}
                                />
                                <TextField
                                  label={t("workspace.appendPromptLabel")}
                                  value={override.appendPrompt ?? ""}
                                  placeholder={t("workspace.appendPromptPlaceholder")}
                                  multiline
                                  minHeight={64}
                                  onChangeText={(appendPrompt) =>
                                    updateInheritedOverride(member.id, { appendPrompt })
                                  }
                                  theme={theme}
                                />
                                <TextField
                                  label={t("workspace.replacePromptLabel")}
                                  value={override.replacePrompt ?? ""}
                                  placeholder={t("workspace.replacePromptPlaceholder")}
                                  multiline
                                  minHeight={64}
                                  onChangeText={(replacePrompt) =>
                                    updateInheritedOverride(member.id, { replacePrompt })
                                  }
                                  theme={theme}
                                />
                                {hasOverride ? (
                                  <View style={{ flexDirection: "row" }}>
                                    <ActionButton
                                      label={t("workspace.resetOverride")}
                                      compact
                                      theme={theme}
                                      onPress={() => resetInheritedOverride(member.id)}
                                    />
                                  </View>
                                ) : null}
                              </View>
                            ) : null}
                          </View>
                        );
                      })
                    )}
                  </SectionCard>
                ) : null}

                <SectionCard
                  title={
                    draft.extends
                      ? t("globalTeams.ownMembersTitle", { count: draft.members.length })
                      : t("globalTeams.membersSection", { count: draft.members.length })
                  }
                  subtitle={
                    draft.extends
                      ? t("globalTeams.ownMembersSubtitle")
                      : t("globalTeams.membersSubtitle")
                  }
                  trailing={
                    <ActionButton
                      label={t("globalTeams.addMember")}
                      theme={theme}
                      compact
                      onPress={addMember}
                    />
                  }
                  theme={theme}
                >
                  {draft.members.length === 0 ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                      {t("globalTeams.noMembers")}
                    </Text>
                  ) : (
                    draft.members.map((member, index) => (
                      <View
                        key={`member-${index}`}
                        style={{
                          backgroundColor: theme.colors.surface0,
                          borderWidth: 1,
                          borderColor: theme.colors.border,
                          borderRadius: 8,
                          padding: 12,
                          gap: 10,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Text
                              style={{
                                color: theme.colors.foreground,
                                fontSize: 13,
                                fontWeight: "700",
                              }}
                            >
                              {t("globalTeams.memberHeader", { index: index + 1 })}
                            </Text>
                            <SourceBadge
                              label={t("workspace.badgeGlobal")}
                              variant="global"
                              theme={theme}
                            />
                          </View>
                          <ActionButton
                            label={t("common.remove")}
                            variant="danger"
                            compact
                            theme={theme}
                            onPress={() => removeMember(index)}
                          />
                        </View>

                        <View style={{ flexDirection: layout.compact ? "column" : "row", gap: 10 }}>
                          <TextField
                            label={t("globalTeams.memberIdLabel")}
                            value={member.id}
                            placeholder="architect"
                            onChangeText={(id) => updateMember(index, { id })}
                            theme={theme}
                          />
                          <TextField
                            label={t("globalTeams.memberRoleLabel")}
                            value={member.role}
                            placeholder="Software Architect"
                            onChangeText={(role) => updateMember(index, { role })}
                            theme={theme}
                          />
                        </View>

                        <ProviderModelPicker
                          label={t("globalTeams.memberPickerLabel")}
                          providers={providers}
                          provider={member.provider}
                          model={member.model}
                          onChange={({ provider, model }) =>
                            updateMember(index, { provider, model })
                          }
                          theme={theme}
                          compact={layout.compact}
                        />

                        <TextField
                          label={t("globalTeams.memberPromptLabel")}
                          value={member.prompt}
                          placeholder={t("globalTeams.memberPromptPlaceholder")}
                          multiline
                          minHeight={72}
                          onChangeText={(prompt) => updateMember(index, { prompt })}
                          theme={theme}
                        />
                      </View>
                    ))
                  )}
                </SectionCard>

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                    paddingBottom: 24,
                  }}
                >
                  <ActionButton
                    label={
                      saveMutation.isPending ? t("common.saving") : t("globalTeams.saveTeam")
                    }
                    variant="primary"
                    disabled={saveMutation.isPending}
                    theme={theme}
                    onPress={handleSave}
                  />

                  {!isCreating && selectedId ? (
                    directChildTeams.length > 0 ? (
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                        {t("globalTeams.deleteBlockedByChildren", {
                          children: directChildTeams.map((c) => c.id).join(", "),
                        })}
                      </Text>
                    ) : confirmDelete ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                          {t("globalTeams.confirmDeletePrompt", { id: selectedId })}
                        </Text>
                        <ActionButton
                          label={
                            deleteMutation.isPending
                              ? t("common.deleting")
                              : t("globalTeams.confirmDeleteButton")
                          }
                          variant="danger"
                          compact
                          disabled={deleteMutation.isPending}
                          theme={theme}
                          onPress={() => deleteMutation.mutate(selectedId)}
                        />
                        <ActionButton
                          label={t("common.cancel")}
                          compact
                          theme={theme}
                          onPress={() => setConfirmDelete(false)}
                        />
                      </View>
                    ) : (
                      <ActionButton
                        label={t("globalTeams.deleteTeam")}
                        variant="danger"
                        theme={theme}
                        onPress={() => setConfirmDelete(true)}
                      />
                    )
                  ) : null}
                </View>
              </>
            )}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}
