"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  GitBranch,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
import { PolicyGate } from "@/lib/types";
import {
  createGate,
  deleteGate,
  fetchGates,
  reorderGates,
  updateGate,
  updateTemplate,
} from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

export default function PolicyGatesPage() {
  const { activeTemplateId, activeTemplate, refreshTemplates } = useWorkspace();
  const [gates, setGates] = useState<PolicyGate[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add Custom Gate form
  const [newLabel, setNewLabel] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);

  // Glossary editor
  const [glossary, setGlossary] = useState("");
  const [savingGlossary, setSavingGlossary] = useState(false);

  const loadGates = useCallback(async () => {
    if (!activeTemplateId) return;
    setLoading(true);
    try {
      const list = await fetchGates(activeTemplateId);
      setGates(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load gates");
    } finally {
      setLoading(false);
    }
  }, [activeTemplateId]);

  useEffect(() => {
    loadGates();
  }, [loadGates]);

  useEffect(() => {
    setGlossary(activeTemplate?.domain_glossary || "");
  }, [activeTemplate]);

  const handleToggle = async (gate: PolicyGate) => {
    setError(null);
    try {
      const updated = await updateGate(activeTemplateId, gate.gate_id, {
        enabled: !gate.enabled,
      });
      setGates((prev) =>
        prev.map((g) => (g.gate_id === gate.gate_id ? updated : g))
      );
      await refreshTemplates(activeTemplateId);
      setNotice(
        `${updated.label} is now ${updated.enabled ? "Enabled" : "Disabled"}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle gate");
    }
  };

  const handleSaveDescription = async (gate: PolicyGate, desc: string) => {
    try {
      const updated = await updateGate(activeTemplateId, gate.gate_id, {
        description: desc,
      });
      setGates((prev) =>
        prev.map((g) => (g.gate_id === gate.gate_id ? updated : g))
      );
      setNotice(`Saved description for ${updated.label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update gate");
    }
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= gates.length) return;
    const next = [...gates];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setGates(next);
    try {
      const saved = await reorderGates(
        activeTemplateId,
        next.map((g) => g.gate_id)
      );
      setGates(saved);
      setNotice("Updated funnel gate order.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reorder gates");
      loadGates();
    }
  };

  const handleCreateGate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabel.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createGate(activeTemplateId, {
        label: newLabel.trim(),
        description: newDesc.trim(),
        enabled: true,
      });
      setGates((prev) => [...prev, created]);
      setNewLabel("");
      setNewDesc("");
      await refreshTemplates(activeTemplateId);
      setNotice(`Added custom gate "${created.label}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create gate");
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (gate: PolicyGate) => {
    if (
      !window.confirm(
        `Delete gate "${gate.label}" from ${activeTemplate?.name || "this template"}?`
      )
    ) {
      return;
    }
    try {
      await deleteGate(activeTemplateId, gate.gate_id);
      setGates((prev) => prev.filter((g) => g.gate_id !== gate.gate_id));
      await refreshTemplates(activeTemplateId);
      setNotice(`Deleted gate "${gate.label}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete gate");
    }
  };

  const handleSaveGlossary = async () => {
    if (!activeTemplateId) return;
    setSavingGlossary(true);
    try {
      await updateTemplate(activeTemplateId, { domain_glossary: glossary });
      await refreshTemplates(activeTemplateId);
      setNotice("Saved Workspace Domain Glossary.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save glossary");
    } finally {
      setSavingGlossary(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <GitBranch className="h-5 w-5 text-slate-700" />
            Policy Gates Pipeline — {activeTemplate?.name}
          </h1>
          <p className="text-xs text-slate-500">
            Enable, disable, reorder, or add custom gates. The LLM Harness and Workbench adapt automatically to this sequence.
          </p>
        </div>
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700">
          {gates.filter((g) => g.enabled).length} of {gates.length} gates enabled
        </span>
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
        {/* Gate List */}
        <div className="space-y-3 lg:col-span-8">
          {loading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-500">
              Loading policy gates...
            </div>
          ) : (
            gates.map((gate, idx) => (
              <div
                key={gate.gate_id}
                className={`rounded-xl border bg-white p-4 shadow-xs transition ${
                  gate.enabled
                    ? "border-slate-200"
                    : "border-slate-200 bg-slate-50/80 opacity-70"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 font-mono text-xs font-bold text-slate-700">
                      {idx + 1}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-semibold text-slate-900">
                          {gate.label}
                        </h2>
                        <span className="font-mono text-[11px] text-slate-400">
                          {gate.gate_id}
                        </span>
                        {gate.is_default ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            CDH Default
                          </span>
                        ) : (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                            Custom Gate
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, -1)}
                      title="Move up"
                      className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === gates.length - 1}
                      onClick={() => handleMove(idx, 1)}
                      title="Move down"
                      className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggle(gate)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                        gate.enabled
                          ? "bg-emerald-600 text-white hover:bg-emerald-700"
                          : "bg-slate-200 text-slate-700 hover:bg-slate-300"
                      }`}
                    >
                      {gate.enabled ? "Enabled" : "Disabled"}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDelete(gate)}
                      title="Delete gate"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-2 pl-10">
                  <input
                    type="text"
                    defaultValue={gate.description}
                    onBlur={(e) => {
                      if (e.target.value !== gate.description) {
                        handleSaveDescription(gate, e.target.value);
                      }
                    }}
                    placeholder="Gate evaluation intent / description..."
                    className="h-8 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700 focus:border-slate-900 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>
            ))
          )}
        </div>

        {/* Right Column: Add Custom Gate + Domain Glossary */}
        <div className="space-y-5 lg:col-span-4">
          <form
            onSubmit={handleCreateGate}
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              Add Custom Policy Gate
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Extend the funnel with domain-specific checks (e.g. Inventory Check, Margin Guardrail, Consent Check).
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Gate Label *
                </label>
                <input
                  type="text"
                  required
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="e.g. Margin Guardrail"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Gate Intent / Description
                </label>
                <textarea
                  rows={2}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Describe what this policy gate verifies..."
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs focus:border-slate-900 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={creating || !newLabel.trim()}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                Add Gate to Pipeline
              </button>
            </div>
          </form>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <h2 className="text-sm font-semibold text-slate-900">
              Workspace Domain Glossary
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Optional shared terminology passed to all policy sub-agents for this template.
            </p>
            <textarea
              rows={3}
              value={glossary}
              onChange={(e) => setGlossary(e.target.value)}
              placeholder="e.g. LTV = lifetime_value_usd; VIP = tier in ['Gold', 'Platinum']"
              className="mt-3 w-full rounded-lg border border-slate-300 p-2.5 text-xs focus:border-slate-900 focus:outline-none"
            />
            <button
              type="button"
              disabled={savingGlossary}
              onClick={handleSaveGlossary}
              className="mt-2.5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              <Save className="h-3.5 w-3.5" />
              Save Glossary
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
