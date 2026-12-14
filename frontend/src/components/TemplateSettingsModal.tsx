"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Save,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  FolderOpen,
  Sparkles,
  BarChart3,
  Webhook,
  Zap,
} from "lucide-react";
import {
  API_BASE,
  deleteTemplate,
  testMockMLWebhook,
  updateTemplate,
} from "@/lib/api";
import { PropensityMode } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace-context";

interface RubricCriterion {
  key: string;
  label: string;
  max_weight: number;
  description?: string;
}

const DEFAULT_RUBRIC_CRITERIA: RubricCriterion[] = [
  {
    key: "profile_fit",
    label: "Profile Fit",
    max_weight: 0.45,
    description:
      "How strongly the entity's demographics, tier, or financial attributes align with this action.",
  },
  {
    key: "product_affinity",
    label: "Product Affinity",
    max_weight: 0.35,
    description:
      "Natural cross-sell/upsell synergy with currently held items or products.",
  },
  {
    key: "engagement_momentum",
    label: "Engagement Momentum",
    max_weight: 0.2,
    description:
      "Positive 30-day interaction momentum or freshness for this action.",
  },
];

interface TemplateSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

const STRATEGY_CARDS: Array<{
  mode: PropensityMode;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    mode: "LLM_RUBRIC",
    title: "LLM Rubric",
    subtitle: "Structured AI rubric sub-scores clamped & summed in Python.",
    icon: Sparkles,
  },
  {
    mode: "TELEMETRY_BAYESIAN_LLM",
    title: "Telemetry Bayesian + AI",
    subtitle: "Beta(α, β) prior from 30d clicks/impressions + bounded AI Δ.",
    icon: BarChart3,
  },
  {
    mode: "EXTERNAL_ML_WEBHOOK",
    title: "External ML Webhook",
    subtitle: "Live HTTP ML scorer (SHAP drivers) with automatic LLM fallback.",
    icon: Webhook,
  },
];

export function TemplateSettingsModal({
  open,
  onClose,
}: TemplateSettingsModalProps) {
  const { activeTemplate, refreshTemplates } = useWorkspace();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [domainGlossary, setDomainGlossary] = useState("");

  // Phase 2 Propensity & Arbitration settings
  const [propensityMode, setPropensityMode] =
    useState<PropensityMode>("LLM_RUBRIC");
  const [defaultTopK, setDefaultTopK] = useState<number>(3);

  // LLM Rubric config
  const [rubricCriteria, setRubricCriteria] = useState<RubricCriterion[]>(
    DEFAULT_RUBRIC_CRITERIA
  );

  // Bayesian config
  const [alpha, setAlpha] = useState<number>(1.0);
  const [beta, setBeta] = useState<number>(4.0);
  const [maxLlmDelta, setMaxLlmDelta] = useState<number>(0.2);

  // Webhook config
  const [webhookUrl, setWebhookUrl] = useState<string>(
    `${API_BASE}/api/mock-ml/score`
  );
  const [timeoutMs, setTimeoutMs] = useState<number>(4000);
  const [authHeader, setAuthHeader] = useState<string>("");
  const [fallbackMode, setFallbackMode] = useState<
    "LLM_RUBRIC" | "TELEMETRY_BAYESIAN_LLM"
  >("LLM_RUBRIC");

  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookTestMsg, setWebhookTestMsg] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeTemplateId = activeTemplate?.template_id;

  useEffect(() => {
    if (open && activeTemplate) {
      setName(activeTemplate.name);
      setDescription(activeTemplate.description || "");
      setDomainGlossary(activeTemplate.domain_glossary || "");
      setPropensityMode(activeTemplate.propensity_mode || "LLM_RUBRIC");
      setDefaultTopK(activeTemplate.default_top_k || 3);

      const cfg = activeTemplate.propensity_config || {};
      const rawCriteria = Array.isArray(cfg.criteria)
        ? (cfg.criteria as RubricCriterion[]).filter(
            (c) => c && typeof c.key === "string"
          )
        : [];
      setRubricCriteria(
        rawCriteria.length > 0
          ? rawCriteria.map((c) => ({
              key: c.key,
              label: c.label || c.key,
              max_weight:
                typeof c.max_weight === "number" ? c.max_weight : 0.33,
              description: c.description || "",
            }))
          : DEFAULT_RUBRIC_CRITERIA
      );
      setAlpha(typeof cfg.alpha === "number" ? cfg.alpha : 1.0);
      setBeta(typeof cfg.beta === "number" ? cfg.beta : 4.0);
      setMaxLlmDelta(
        typeof cfg.max_llm_delta === "number" ? cfg.max_llm_delta : 0.2
      );
      setWebhookUrl(
        typeof cfg.webhook_url === "string" && cfg.webhook_url
          ? cfg.webhook_url
          : `${API_BASE}/api/mock-ml/score`
      );
      setTimeoutMs(typeof cfg.timeout_ms === "number" ? cfg.timeout_ms : 4000);
      setAuthHeader(typeof cfg.auth_header === "string" ? cfg.auth_header : "");
      setFallbackMode(
        cfg.fallback_mode === "TELEMETRY_BAYESIAN_LLM"
          ? "TELEMETRY_BAYESIAN_LLM"
          : "LLM_RUBRIC"
      );

      setWebhookTestMsg(null);
      setConfirmingDelete(false);
      setNotice(null);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeTemplateId]);

  if (!open || !activeTemplate) return null;

  const rubricWeightSum = rubricCriteria.reduce(
    (acc, c) => acc + (Number.isFinite(c.max_weight) ? c.max_weight : 0),
    0
  );
  const rubricSumValid = Math.abs(rubricWeightSum - 1.0) <= 0.005;
  const bayesianColdStartPrior =
    Math.max(0.01, alpha) / (Math.max(0.01, alpha) + Math.max(0.01, beta));

  const buildPropensityConfig = (): Record<string, unknown> => {
    if (propensityMode === "TELEMETRY_BAYESIAN_LLM") {
      return {
        alpha,
        beta,
        max_llm_delta: maxLlmDelta,
      };
    }
    if (propensityMode === "EXTERNAL_ML_WEBHOOK") {
      return {
        webhook_url: webhookUrl.trim() || `${API_BASE}/api/mock-ml/score`,
        timeout_ms: timeoutMs,
        auth_header: authHeader.trim(),
        fallback_mode: fallbackMode,
      };
    }
    return {
      criteria: rubricCriteria.map((c) => ({
        key: c.key,
        label: c.label.trim() || c.key,
        max_weight: Number(c.max_weight.toFixed(2)),
        description: c.description || "",
      })),
    };
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await updateTemplate(activeTemplate.template_id, {
        name: name.trim(),
        description: description.trim(),
        domain_glossary: domainGlossary.trim(),
        propensity_mode: propensityMode,
        propensity_config: buildPropensityConfig(),
        default_top_k: defaultTopK,
      });
      await refreshTemplates(activeTemplate.template_id);
      setNotice("Context settings & propensity strategy updated.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to update template."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTestWebhook = async () => {
    setTestingWebhook(true);
    setWebhookTestMsg(null);
    setError(null);
    try {
      const res = await testMockMLWebhook(
        webhookUrl,
        activeTemplate.template_id
      );
      const first = res.scores[0];
      setWebhookTestMsg(
        `Connected (${res.model_name}): sample P=${first?.propensity.toFixed(4)} with ${first?.drivers.length || 0} SHAP drivers.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Webhook connectivity test failed."
      );
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      await deleteTemplate(activeTemplate.template_id);
      await refreshTemplates("tpl_generic");
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete template."
      );
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
              <FolderOpen className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Context Settings &amp; Propensity Strategy
                </h2>
                {activeTemplate.is_system_default && (
                  <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    System Default
                  </span>
                )}
              </div>
              <p className="font-mono text-[11px] text-slate-500">
                {activeTemplate.template_id}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Template Settings"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
              {error}
            </div>
          )}
          {notice && (
            <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4" />
              {notice}
            </div>
          )}

          {/* Update Form */}
          <form
            id="template-settings-form"
            onSubmit={handleSave}
            className="space-y-5"
          >
            {/* 3-Card Propensity Strategy Selector */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-800">
                  Propensity Engine Strategy
                </label>
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-medium text-slate-600">
                    Default Top-K:
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={defaultTopK}
                    onChange={(e) =>
                      setDefaultTopK(
                        Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1))
                      )
                    }
                    className="h-7 w-14 rounded-md border border-slate-300 px-2 text-center font-mono text-xs font-semibold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {STRATEGY_CARDS.map((card) => {
                  const Icon = card.icon;
                  const active = propensityMode === card.mode;
                  return (
                    <button
                      key={card.mode}
                      type="button"
                      onClick={() => setPropensityMode(card.mode)}
                      className={`flex flex-col items-start rounded-xl border p-3 text-left transition ${
                        active
                          ? "border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20"
                          : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <Icon
                          className={`h-4 w-4 ${
                            active ? "text-indigo-600" : "text-slate-400"
                          }`}
                        />
                        <span className="text-xs font-bold text-slate-900">
                          {card.title}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-500">
                        {card.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Mode-Specific Configuration */}
              {propensityMode === "LLM_RUBRIC" && (
                <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Rubric Dimension Weights
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                        rubricSumValid
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                          : "bg-amber-50 text-amber-800 ring-1 ring-amber-300"
                      }`}
                    >
                      Sum: {rubricWeightSum.toFixed(2)} / 1.00
                    </span>
                  </div>
                  <div className="space-y-2">
                    {rubricCriteria.map((crit, idx) => (
                      <div
                        key={crit.key}
                        className="grid grid-cols-12 items-center gap-2"
                      >
                        <input
                          type="text"
                          value={crit.label}
                          onChange={(e) =>
                            setRubricCriteria((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? { ...item, label: e.target.value }
                                  : item
                              )
                            )
                          }
                          className="col-span-6 h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
                        />
                        <input
                          type="range"
                          min="0.05"
                          max="0.80"
                          step="0.05"
                          value={crit.max_weight}
                          onChange={(e) =>
                            setRubricCriteria((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      max_weight: parseFloat(e.target.value),
                                    }
                                  : item
                              )
                            )
                          }
                          className="col-span-4 accent-indigo-600"
                        />
                        <span className="col-span-2 text-right font-mono text-xs font-bold text-indigo-700 tabular-nums">
                          {crit.max_weight.toFixed(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {propensityMode === "TELEMETRY_BAYESIAN_LLM" && (
                <div className="mt-3 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Beta Alpha (α)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0.1"
                        value={alpha}
                        onChange={(e) => setAlpha(parseFloat(e.target.value) || 1.0)}
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Beta Beta (β)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0.1"
                        value={beta}
                        onChange={(e) => setBeta(parseFloat(e.target.value) || 4.0)}
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Max AI Delta (±Δ)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0.0"
                        max="0.5"
                        value={maxLlmDelta}
                        onChange={(e) =>
                          setMaxLlmDelta(parseFloat(e.target.value) || 0.2)
                        }
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-indigo-100 bg-white px-3 py-1.5 font-mono text-[11px] text-slate-600">
                    <span>Cold-Start Baseline (0 clicks / 0 impr):</span>
                    <strong className="text-indigo-700 tabular-nums">
                      P_base = α / (α + β) = {bayesianColdStartPrior.toFixed(4)}
                    </strong>
                  </div>
                </div>
              )}

              {propensityMode === "EXTERNAL_ML_WEBHOOK" && (
                <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-8">
                      <label className="block text-[11px] font-semibold text-slate-700">
                        ML Scoring Webhook URL
                      </label>
                      <input
                        type="url"
                        value={webhookUrl}
                        onChange={(e) => setWebhookUrl(e.target.value)}
                        placeholder="http://localhost:8000/api/mock-ml/score"
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Timeout (ms)
                      </label>
                      <input
                        type="number"
                        step="500"
                        min="500"
                        value={timeoutMs}
                        onChange={(e) =>
                          setTimeoutMs(parseInt(e.target.value, 10) || 4000)
                        }
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-7">
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Authorization Header (Optional)
                      </label>
                      <input
                        type="text"
                        value={authHeader}
                        onChange={(e) => setAuthHeader(e.target.value)}
                        placeholder="Bearer sk-..."
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs"
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <label className="block text-[11px] font-semibold text-slate-700">
                        Fallback Strategy
                      </label>
                      <select
                        value={fallbackMode}
                        onChange={(e) =>
                          setFallbackMode(
                            e.target.value as
                              | "LLM_RUBRIC"
                              | "TELEMETRY_BAYESIAN_LLM"
                          )
                        }
                        className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs"
                      >
                        <option value="LLM_RUBRIC">LLM Rubric</option>
                        <option value="TELEMETRY_BAYESIAN_LLM">
                          Telemetry Bayesian + AI
                        </option>
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleTestWebhook}
                      disabled={testingWebhook}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-3 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                    >
                      {testingWebhook ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5" />
                      )}
                      Test Mock ML Webhook
                    </button>
                    {webhookTestMsg && (
                      <span className="text-[11px] font-medium text-emerald-700">
                        {webhookTestMsg}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* General Context Metadata */}
            <div>
              <label className="block text-xs font-semibold text-slate-800">
                Context Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800">
                Description
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800">
                Domain Glossary / Context
              </label>
              <textarea
                rows={2}
                value={domainGlossary}
                onChange={(e) => setDomainGlossary(e.target.value)}
                placeholder="Optional shared definitions passed to all policy sub-agents..."
                className="mt-1 w-full rounded-lg border border-slate-300 p-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </form>

          {/* Danger Zone */}
          <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-rose-900">
                  Danger Zone
                </h3>
                <p className="mt-0.5 text-[11px] text-rose-700">
                  {activeTemplate.is_system_default
                    ? "The system default Generic Starter Template cannot be deleted."
                    : "Deleting this template permanently removes all its taxonomy, gates, actions, entities, and decision history."}
                </p>
              </div>
              {!activeTemplate.is_system_default && !confirmingDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-600 hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Context
                </button>
              )}
            </div>

            {confirmingDelete && !activeTemplate.is_system_default && (
              <div className="mt-3 rounded-lg border border-rose-300 bg-white p-3.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-rose-900">
                      Warning: Permanent Deletion
                    </p>
                    <p className="text-xs text-slate-700">
                      Are you sure you want to permanently delete{" "}
                      <strong>{activeTemplate.name}</strong>? This action{" "}
                      <strong>cannot be undone</strong>.
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={handleConfirmDelete}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                      >
                        {deleting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        Yes, Permanently Delete
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => setConfirmingDelete(false)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
          <button
            type="submit"
            form="template-settings-form"
            disabled={saving || !name.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
}
