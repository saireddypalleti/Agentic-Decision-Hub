"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Plus,
  Save,
  ScrollText,
  Trash2,
  Megaphone,
  Sliders,
} from "lucide-react";
import {
  ALL_CHANNELS,
  ActionItem,
  ChannelType,
  PolicyGate,
  TaxonomyGroup,
  TaxonomyIssue,
  TreatmentSchema,
} from "@/lib/types";
import {
  createAction,
  deleteAction,
  fetchActions,
  fetchGates,
  fetchGroups,
  fetchIssues,
  updateAction,
} from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

export default function ActionsPage() {
  const { activeTemplateId, activeTemplate, refreshTemplates } = useWorkspace();

  const [gates, setGates] = useState<PolicyGate[]>([]);
  const [issues, setIssues] = useState<TaxonomyIssue[]>([]);
  const [groups, setGroups] = useState<TaxonomyGroup[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [selectedActionId, setSelectedActionId] = useState<string>("");
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  // Editor fields
  const [actionIdInput, setActionIdInput] = useState("");
  const [titleInput, setTitleInput] = useState("");
  const [categoryInput, setCategoryInput] = useState("General");
  const [isActiveInput, setIsActiveInput] = useState(true);
  const [issueIdInput, setIssueIdInput] = useState<string>("");
  const [groupIdInput, setGroupIdInput] = useState<string>("");
  const [businessValueInput, setBusinessValueInput] = useState<number>(100);
  const [actionLeverInput, setActionLeverInput] = useState<number>(1.0);
  const [treatmentsInput, setTreatmentsInput] = useState<TreatmentSchema[]>([]);
  const [rulesInput, setRulesInput] = useState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!activeTemplateId) return;
    try {
      const [gateList, issueList, groupList, actionList] = await Promise.all([
        fetchGates(activeTemplateId),
        fetchIssues(activeTemplateId),
        fetchGroups(activeTemplateId),
        fetchActions(activeTemplateId),
      ]);
      setGates(gateList);
      setIssues(issueList);
      setGroups(groupList);
      setActions(actionList);
      if (actionList.length > 0) {
        setSelectedActionId((prev) =>
          actionList.some((a) => a.action_id === prev)
            ? prev
            : actionList[0].action_id
        );
        setIsCreatingNew(false);
      } else {
        setSelectedActionId("");
        setIsCreatingNew(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load actions");
    }
  }, [activeTemplateId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedAction = actions.find((a) => a.action_id === selectedActionId);

  useEffect(() => {
    if (isCreatingNew) {
      setActionIdInput(`ACT_NEW_${actions.length + 1}`);
      setTitleInput("");
      setCategoryInput("General");
      setIsActiveInput(true);
      setIssueIdInput(issues[0]?.issue_id || "");
      const firstGroup = groups.find((g) => g.issue_id === issues[0]?.issue_id);
      setGroupIdInput(firstGroup?.group_id || "");
      setBusinessValueInput(150);
      setActionLeverInput(1.0);
      setTreatmentsInput([
        {
          treatment_id: `TRT_WEB_${Date.now().toString().slice(-4)}`,
          channel: "WEB",
          headline: "Explore your personalized offer",
          cta_text: "Learn More",
          enabled: true,
        },
      ]);
      const defaults: Record<string, string> = {};
      for (const g of gates) defaults[g.gate_id] = "N/A";
      setRulesInput(defaults);
    } else if (selectedAction) {
      setActionIdInput(selectedAction.action_id);
      setTitleInput(selectedAction.title);
      setCategoryInput(selectedAction.category);
      setIsActiveInput(selectedAction.is_active);
      setIssueIdInput(selectedAction.issue_id || "");
      setGroupIdInput(selectedAction.group_id || "");
      setBusinessValueInput(selectedAction.business_value ?? 100);
      setActionLeverInput(selectedAction.action_lever ?? 1.0);
      setTreatmentsInput(selectedAction.treatments ? [...selectedAction.treatments] : []);
      setRulesInput({ ...selectedAction.rules });
    }
  }, [isCreatingNew, selectedAction, gates, issues, groups, actions.length]);

  const filteredGroups = useMemo(
    () =>
      issueIdInput
        ? groups.filter((g) => g.issue_id === issueIdInput)
        : groups,
    [groups, issueIdInput]
  );

  const selectedIssueObj = issues.find((i) => i.issue_id === issueIdInput);
  const selectedGroupObj = groups.find((g) => g.group_id === groupIdInput);
  const liveIssueLever = selectedIssueObj?.issue_lever ?? 1.0;
  const liveGroupLever = selectedGroupObj?.group_lever ?? 1.0;
  const liveEffectiveLever = Number(
    (liveIssueLever * liveGroupLever * actionLeverInput).toFixed(4)
  );

  const handleAddTreatment = () => {
    const used = new Set(treatmentsInput.map((t) => t.channel));
    const nextChannel: ChannelType =
      ALL_CHANNELS.find((c) => !used.has(c)) || "WEB";
    setTreatmentsInput((prev) => [
      ...prev,
      {
        treatment_id: `TRT_${nextChannel}_${Math.floor(100 + Math.random() * 900)}`,
        channel: nextChannel,
        headline: "",
        cta_text: "Get Started",
        enabled: true,
      },
    ]);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (isCreatingNew) {
        const created = await createAction(activeTemplateId, {
          action_id: actionIdInput.trim(),
          title: titleInput.trim(),
          category: categoryInput.trim() || "General",
          is_active: isActiveInput,
          issue_id: issueIdInput || null,
          group_id: groupIdInput || null,
          business_value: businessValueInput,
          action_lever: actionLeverInput,
          treatments: treatmentsInput,
          rules: rulesInput,
        });
        setActions((prev) => [...prev, created]);
        setSelectedActionId(created.action_id);
        setIsCreatingNew(false);
        await refreshTemplates(activeTemplateId);
        setNotice(`Created action ${created.action_id}.`);
      } else if (selectedAction) {
        const updated = await updateAction(
          activeTemplateId,
          selectedAction.action_id,
          {
            title: titleInput.trim(),
            category: categoryInput.trim() || "General",
            is_active: isActiveInput,
            issue_id: issueIdInput || null,
            group_id: groupIdInput || null,
            business_value: businessValueInput,
            action_lever: actionLeverInput,
            treatments: treatmentsInput,
            rules: rulesInput,
          }
        );
        setActions((prev) =>
          prev.map((a) => (a.action_id === updated.action_id ? updated : a))
        );
        setNotice(`Saved taxonomy, treatments & rules for ${updated.action_id}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save action");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (actionId: string) => {
    if (!window.confirm(`Delete action "${actionId}"?`)) return;
    try {
      await deleteAction(activeTemplateId, actionId);
      const remaining = actions.filter((a) => a.action_id !== actionId);
      setActions(remaining);
      setSelectedActionId(remaining[0]?.action_id || "");
      if (remaining.length === 0) setIsCreatingNew(true);
      await refreshTemplates(activeTemplateId);
      setNotice(`Deleted action ${actionId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete action");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <ScrollText className="h-5 w-5 text-slate-700" />
            Actions, Treatments &amp; Rules — {activeTemplate?.name}
          </h1>
          <p className="text-xs text-slate-500">
            Assign Taxonomy hierarchy, Business Value (V), Action Lever, Channel Treatments, and Plain-English Policy Rules.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setIsCreatingNew(true);
            setNotice(null);
            setError(null);
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800"
        >
          <Plus className="h-4 w-4" />
          New Action
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Action List */}
        <div className="space-y-2 lg:col-span-4">
          {actions.map((a) => {
            const active = !isCreatingNew && a.action_id === selectedActionId;
            return (
              <div
                key={a.action_id}
                onClick={() => {
                  setIsCreatingNew(false);
                  setSelectedActionId(a.action_id);
                  setNotice(null);
                  setError(null);
                }}
                className={`cursor-pointer rounded-xl border p-3.5 transition ${
                  active
                    ? "border-slate-900 bg-white ring-2 ring-slate-900/10"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-slate-500">
                    {a.action_id}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      a.is_active
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {a.is_active ? "Active" : "Inactive"}
                  </span>
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {a.title}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                  {a.issue_name ? (
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                      {a.issue_name}
                      {a.group_name ? ` ▸ ${a.group_name}` : ""}
                    </span>
                  ) : (
                    <span>{a.category}</span>
                  )}
                  <span className="font-mono text-[10px] font-semibold text-slate-600">
                    V={a.business_value} · L={a.effective_lever.toFixed(2)}x
                  </span>
                </div>
                {a.treatments && a.treatments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {a.treatments
                      .filter((t) => t.enabled)
                      .map((t) => (
                        <span
                          key={t.treatment_id}
                          className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-600"
                        >
                          {t.channel}
                        </span>
                      ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Right Editor Form */}
        <form
          onSubmit={handleSave}
          className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-8"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-4">
            <h2 className="text-sm font-semibold text-slate-900">
              {isCreatingNew
                ? "Create New Candidate Action"
                : `Edit Action: ${selectedAction?.action_id}`}
            </h2>
            {!isCreatingNew && selectedAction && (
              <button
                type="button"
                onClick={() => handleDelete(selectedAction.action_id)}
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Action ID *
              </label>
              <input
                type="text"
                required
                disabled={!isCreatingNew}
                value={actionIdInput}
                onChange={(e) => setActionIdInput(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono text-xs disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Title *
              </label>
              <input
                type="text"
                required
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                placeholder="e.g. Upgrade to Pro Plan"
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Category
              </label>
              <input
                type="text"
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
              />
            </div>
          </div>

          {/* Taxonomy & Arbitration Parameters */}
          <div className="mt-5 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-indigo-950">
                <Sliders className="h-3.5 w-3.5 text-indigo-600" />
                Taxonomy &amp; Arbitration Levers
              </span>
              <span className="rounded-md border border-indigo-200 bg-white px-2.5 py-1 font-mono text-[11px] font-bold text-indigo-700 tabular-nums">
                L_eff = {liveIssueLever.toFixed(2)} × {liveGroupLever.toFixed(2)} ×{" "}
                {actionLeverInput.toFixed(2)} = {liveEffectiveLever.toFixed(2)}x
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-700">
                  Business Issue
                </label>
                <select
                  value={issueIdInput}
                  onChange={(e) => {
                    const nextIss = e.target.value;
                    setIssueIdInput(nextIss);
                    const validGroup = groups.find(
                      (g) => g.issue_id === nextIss && g.group_id === groupIdInput
                    );
                    if (!validGroup) {
                      const first = groups.find((g) => g.issue_id === nextIss);
                      setGroupIdInput(first?.group_id || "");
                    }
                  }}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">— Unassigned —</option>
                  {issues.map((iss) => (
                    <option key={iss.issue_id} value={iss.issue_id}>
                      {iss.name} ({iss.issue_lever.toFixed(2)}x)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700">
                  Taxonomy Group
                </label>
                <select
                  value={groupIdInput}
                  onChange={(e) => setGroupIdInput(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                >
                  <option value="">— Unassigned —</option>
                  {filteredGroups.map((grp) => (
                    <option key={grp.group_id} value={grp.group_id}>
                      {grp.name} ({grp.group_lever.toFixed(2)}x)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700">
                  Business Value (V)
                </label>
                <input
                  type="number"
                  min="0"
                  step="10"
                  value={businessValueInput}
                  onChange={(e) =>
                    setBusinessValueInput(Math.max(0, parseFloat(e.target.value) || 0))
                  }
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs"
                />
              </div>

              <div>
                <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
                  <span>Action Lever</span>
                  <span className="font-mono text-indigo-700">
                    {actionLeverInput.toFixed(2)}x
                  </span>
                </label>
                <input
                  type="range"
                  min="0.2"
                  max="3.0"
                  step="0.05"
                  value={actionLeverInput}
                  onChange={(e) =>
                    setActionLeverInput(parseFloat(e.target.value))
                  }
                  className="mt-2.5 w-full accent-indigo-600"
                />
              </div>
            </div>
          </div>

          <label className="mt-4 inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={isActiveInput}
              onChange={(e) => setIsActiveInput(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-slate-900"
            />
            Active (included as a candidate when running the Rule Funnel)
          </label>

          {/* Multi-Channel Treatments Editor */}
          <div className="mt-6 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <Megaphone className="h-3.5 w-3.5 text-indigo-600" />
                Channel Treatments ({treatmentsInput.length})
              </h3>
              <button
                type="button"
                onClick={handleAddTreatment}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-indigo-500 hover:text-indigo-700"
              >
                <Plus className="h-3 w-3" />
                Add Channel Treatment
              </button>
            </div>

            {treatmentsInput.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
                No channel treatments configured. Specific channel runs (WEB, MOBILE, EMAIL, SMS, AGENT) will filter this action out.
              </div>
            ) : (
              <div className="space-y-2">
                {treatmentsInput.map((trt, idx) => (
                  <div
                    key={`${trt.treatment_id}_${idx}`}
                    className="grid grid-cols-1 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 sm:grid-cols-12"
                  >
                    <select
                      value={trt.channel}
                      onChange={(e) => {
                        const ch = e.target.value as ChannelType;
                        setTreatmentsInput((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, channel: ch } : item
                          )
                        );
                      }}
                      className="h-8 rounded-md border border-slate-300 bg-white px-2 font-mono text-[11px] font-semibold sm:col-span-2"
                    >
                      {ALL_CHANNELS.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text"
                      value={trt.headline}
                      onChange={(e) =>
                        setTreatmentsInput((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, headline: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Channel headline / creative copy..."
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs sm:col-span-5"
                    />

                    <input
                      type="text"
                      value={trt.cta_text}
                      onChange={(e) =>
                        setTreatmentsInput((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, cta_text: e.target.value } : item
                          )
                        )
                      }
                      placeholder="CTA Label"
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs sm:col-span-3"
                    />

                    <div className="flex items-center justify-end gap-2 sm:col-span-2">
                      <label className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                        <input
                          type="checkbox"
                          checked={trt.enabled}
                          onChange={(e) =>
                            setTreatmentsInput((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, enabled: e.target.checked }
                                  : item
                              )
                            )
                          }
                          className="h-3.5 w-3.5 accent-indigo-600"
                        />
                        On
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setTreatmentsInput((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Dynamic Per-Gate Rule Textareas */}
          <div className="mt-6 space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Plain-English Rules by Policy Gate
            </h3>

            {gates.map((gate, idx) => (
              <div
                key={gate.gate_id}
                className={`rounded-lg border p-3.5 ${
                  gate.enabled
                    ? "border-slate-200 bg-slate-50/50"
                    : "border-slate-200 bg-slate-100/60 opacity-65"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {idx + 1}. {gate.label}
                    </span>
                    {!gate.enabled && (
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                        Gate Disabled
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setRulesInput((prev) => ({ ...prev, [gate.gate_id]: "N/A" }))
                    }
                    className="text-[11px] font-medium text-indigo-600 hover:underline"
                  >
                    Set N/A (Auto-Pass)
                  </button>
                </div>
                {gate.description && (
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {gate.description}
                  </p>
                )}
                <textarea
                  rows={2}
                  value={rulesInput[gate.gate_id] ?? ""}
                  onChange={(e) =>
                    setRulesInput((prev) => ({
                      ...prev,
                      [gate.gate_id]: e.target.value,
                    }))
                  }
                  placeholder={`Plain-English rule for ${gate.label} (or N/A for auto-pass)...`}
                  className="mt-2 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            ))}
          </div>

          <div className="mt-6 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {isCreatingNew ? "Create Action" : "Save Action & Rules"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
