"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  X,
  ChevronRight,
  ChevronLeft,
  CheckCircle2,
  Plus,
  Trash2,
  Loader2,
  Sparkles,
} from "lucide-react";
import { createTemplate } from "@/lib/api";
import { PropensityMode } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace-context";
import {
  AttrRow,
  AttributeBuilder,
  attrRowsToProfile,
} from "./AttributeBuilder";

interface WizardGate {
  tempId: string;
  gate_id?: string;
  label: string;
  description: string;
  enabled: boolean;
  is_default: boolean;
}

const DEFAULT_WIZARD_GATES: WizardGate[] = [
  {
    tempId: "g_elig",
    gate_id: "Eligibility",
    label: "Eligibility",
    description:
      "Core qualification criteria (region, tier, tenure, age, or status).",
    enabled: true,
    is_default: true,
  },
  {
    tempId: "g_app",
    gate_id: "Applicability",
    label: "Applicability",
    description:
      "Logical relevance, prerequisites, and duplicate-holding exclusions.",
    enabled: true,
    is_default: true,
  },
  {
    tempId: "g_suit",
    gate_id: "Suitability",
    label: "Suitability",
    description: "Risk, health, ethical, or appropriateness guardrails.",
    enabled: true,
    is_default: true,
  },
  {
    tempId: "g_cp",
    gate_id: "Contact_Policy",
    label: "Contact Policy",
    description:
      "30-day impression fatigue caps and cooldown suppression windows.",
    enabled: true,
    is_default: true,
  },
];

export function TemplateWizardModal() {
  const { wizardOpen, closeWizard, refreshTemplates } = useWorkspace();
  const router = useRouter();

  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [domainGlossary, setDomainGlossary] = useState("");
  const [propensityMode, setPropensityMode] =
    useState<PropensityMode>("LLM_RUBRIC");
  const [defaultTopK, setDefaultTopK] = useState(3);

  const [gates, setGates] = useState<WizardGate[]>(DEFAULT_WIZARD_GATES);
  const [newGateLabel, setNewGateLabel] = useState("");
  const [newGateDesc, setNewGateDesc] = useState("");

  // Step 3: First Action
  const [actionId, setActionId] = useState("ACT_OFFER_01");
  const [actionTitle, setActionTitle] = useState("Priority Upgrade Offer");
  const [actionCategory, setActionCategory] = useState("Growth");
  const [actionRules, setActionRules] = useState<Record<string, string>>({
    Eligibility: "account_status must be Active.",
    Applicability: "N/A",
    Suitability: "risk_flag must be false.",
    Contact_Policy:
      "Suppress if received 3 or more impressions in the last 30 days with 0 clicks.",
  });

  // Step 4: First Entity
  const [entityId, setEntityId] = useState("ENT_101");
  const [entityName, setEntityName] = useState("Sample Entity 1");
  const [attrRows, setAttrRows] = useState<AttrRow[]>([
    { id: "r1", key: "account_status", type: "string", value: "Active" },
    { id: "r2", key: "risk_flag", type: "boolean", value: "false" },
    { id: "r3", key: "tier", type: "string", value: "Gold" },
  ]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!wizardOpen) return null;

  const enabledGates = gates.filter((g) => g.enabled);

  const getGateKey = (g: WizardGate) =>
    g.gate_id ||
    g.label
      .trim()
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "") ||
    g.tempId;

  const handleAddCustomGate = () => {
    const label = newGateLabel.trim();
    if (!label) return;
    const slug = label
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    setGates((prev) => [
      ...prev,
      {
        tempId: `custom_${Date.now()}`,
        gate_id: slug,
        label,
        description: newGateDesc.trim(),
        enabled: true,
        is_default: false,
      },
    ]);
    setNewGateLabel("");
    setNewGateDesc("");
  };

  const canProceed = () => {
    if (step === 1) return name.trim().length >= 2;
    if (step === 2) return enabledGates.length >= 1;
    if (step === 3) return actionId.trim().length > 0 && actionTitle.trim().length > 0;
    if (step === 4) return entityId.trim().length > 0 && entityName.trim().length > 0;
    return true;
  };

  const resetAndClose = () => {
    setStep(1);
    setName("");
    setDescription("");
    setDomainGlossary("");
    setGates(DEFAULT_WIZARD_GATES);
    setErrorMsg(null);
    closeWizard();
  };

  const handleCreate = async () => {
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const normalizedRules: Record<string, string> = {};
      for (const g of gates) {
        const key = getGateKey(g);
        normalizedRules[key] = actionRules[key] ?? "N/A";
      }

      const created = await createTemplate({
        name: name.trim(),
        description: description.trim(),
        domain_glossary: domainGlossary.trim(),
        propensity_mode: propensityMode,
        default_top_k: defaultTopK,
        gates: gates.map((g) => ({
          gate_id: getGateKey(g),
          label: g.label,
          description: g.description,
          enabled: g.enabled,
          is_default: g.is_default,
        })),
        actions: [
          {
            action_id: actionId.trim(),
            title: actionTitle.trim(),
            category: actionCategory.trim() || "General",
            is_active: true,
            rules: normalizedRules,
            treatments: [
              {
                treatment_id: `TRT_${actionId
                  .trim()
                  .replace(/[^a-zA-Z0-9]+/g, "_")
                  .toUpperCase()}_WEB`,
                channel: "WEB",
                headline: actionTitle.trim(),
                cta_text: "Get Started",
                enabled: true,
              },
            ],
          },
        ],
        customers: [
          {
            customer_id: entityId.trim(),
            full_name: entityName.trim(),
            profile: attrRowsToProfile(attrRows),
          },
        ],
        initial_interactions: {},
      });

      await refreshTemplates(created.template_id);
      resetAndClose();
      router.push("/");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to create template."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const stepTitles = [
    "1. Template Basics",
    "2. Policy Gates",
    "3. First Action",
    "4. First Entity",
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Create Custom Decisioning Context
              </h2>
              <p className="text-xs text-slate-500">
                Guided setup for your domain&apos;s gates, actions, and entities.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close Template Wizard"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Stepper Bar */}
        <div className="grid grid-cols-4 gap-1 border-b border-slate-200 bg-slate-50 px-6 py-2.5">
          {stepTitles.map((title, i) => {
            const num = i + 1;
            const active = step === num;
            const done = step > num;
            return (
              <div
                key={title}
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-semibold ${
                  active
                    ? "bg-white text-slate-900 shadow-xs ring-1 ring-slate-200"
                    : done
                    ? "text-emerald-700"
                    : "text-slate-400"
                }`}
              >
                {done && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{title}</span>
              </div>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {errorMsg && (
            <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
              {errorMsg}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-800">
                  Context Name <span className="text-rose-600">*</span>
                </label>
                <p className="text-[11px] text-slate-500">
                  Give your workspace a clear domain name (e.g. &quot;E-Commerce Retention&quot;, &quot;Telecom Upsell&quot;, &quot;SaaS Expansion&quot;).
                </p>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. E-Commerce Retention"
                  className="mt-1.5 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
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
                  placeholder="Briefly describe what decisions this template evaluates..."
                  className="mt-1.5 w-full rounded-lg border border-slate-300 p-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-800">
                  Optional Domain Glossary / Context
                </label>
                <p className="text-[11px] text-slate-500">
                  Optional definitions for internal acronyms (e.g. &quot;LTV = lifetime_value_usd; VIP = loyalty_tier in [Gold, Platinum]&quot;).
                </p>
                <textarea
                  rows={2}
                  value={domainGlossary}
                  onChange={(e) => setDomainGlossary(e.target.value)}
                  placeholder="Optional terminology notes passed to policy sub-agents..."
                  className="mt-1.5 w-full rounded-lg border border-slate-300 p-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-800">
                    Propensity Strategy
                  </label>
                  <select
                    value={propensityMode}
                    onChange={(e) =>
                      setPropensityMode(e.target.value as PropensityMode)
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                  >
                    <option value="LLM_RUBRIC">
                      LLM Rubric (Structured AI Sub-Scores)
                    </option>
                    <option value="TELEMETRY_BAYESIAN_LLM">
                      Telemetry Bayesian + AI Delta
                    </option>
                    <option value="EXTERNAL_ML_WEBHOOK">
                      External ML Webhook (Local Mock Ready)
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-800">
                    Default Top-K
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={defaultTopK}
                    onChange={(e) =>
                      setDefaultTopK(
                        Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 3))
                      )
                    }
                    className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                The 4 standard CDH gates are pre-selected by default. Toggle any gate on/off or add your own custom gates below. You can also edit or reorder gates anytime on the{" "}
                <strong>Policy Gates</strong> page.
              </p>

              <div className="space-y-2">
                {gates.map((g) => (
                  <div
                    key={g.tempId}
                    className={`flex items-start justify-between gap-3 rounded-lg border p-3 ${
                      g.enabled
                        ? "border-slate-200 bg-white"
                        : "border-slate-200 bg-slate-50 opacity-60"
                    }`}
                  >
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={g.enabled}
                        onChange={(e) =>
                          setGates((prev) =>
                            prev.map((item) =>
                              item.tempId === g.tempId
                                ? { ...item, enabled: e.target.checked }
                                : item
                            )
                          )
                        }
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-slate-900"
                      />
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-900">
                            {g.label}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {getGateKey(g)}
                          </span>
                          {!g.is_default && (
                            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                              Custom
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500">
                          {g.description || "Custom policy gate"}
                        </p>
                      </div>
                    </label>
                    {!g.is_default && (
                      <button
                        type="button"
                        onClick={() =>
                          setGates((prev) =>
                            prev.filter((item) => item.tempId !== g.tempId)
                          )
                        }
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Add Custom Gate */}
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3.5">
                <span className="text-xs font-semibold text-slate-700">
                  + Add Custom Gate
                </span>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <input
                    type="text"
                    value={newGateLabel}
                    onChange={(e) => setNewGateLabel(e.target.value)}
                    placeholder="Gate Name (e.g. Inventory Check)"
                    className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs sm:col-span-4"
                  />
                  <input
                    type="text"
                    value={newGateDesc}
                    onChange={(e) => setNewGateDesc(e.target.value)}
                    placeholder="Intent (e.g. Verify SKU stock > 0)"
                    className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-xs sm:col-span-6"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomGate}
                    className="inline-flex h-8 items-center justify-center gap-1 rounded-md bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 sm:col-span-2"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Define your first candidate Action and its plain-English rules for each enabled gate. You can add more actions anytime on the{" "}
                <strong>Actions &amp; Rules</strong> page.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Action ID *
                  </label>
                  <input
                    type="text"
                    value={actionId}
                    onChange={(e) => setActionId(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Title *
                  </label>
                  <input
                    type="text"
                    value={actionTitle}
                    onChange={(e) => setActionTitle(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Category
                  </label>
                  <input
                    type="text"
                    value={actionCategory}
                    onChange={(e) => setActionCategory(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2.5 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-3 pt-1">
                {enabledGates.map((g) => {
                  const key = getGateKey(g);
                  return (
                    <div key={g.tempId}>
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-semibold text-slate-800">
                          {g.label} Rule
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setActionRules((prev) => ({ ...prev, [key]: "N/A" }))
                          }
                          className="text-[11px] font-medium text-indigo-600 hover:underline"
                        >
                          Set N/A (Auto-Pass)
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={actionRules[key] ?? ""}
                        onChange={(e) =>
                          setActionRules((prev) => ({
                            ...prev,
                            [key]: e.target.value,
                          }))
                        }
                        placeholder={`Plain-English rule for ${g.label}...`}
                        className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600">
                Define your first test Entity / Customer with any attributes your rules reference. You can add more entities and 30-day telemetry anytime on the{" "}
                <strong>Customers / Entities</strong> page.
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Entity / Customer ID *
                  </label>
                  <input
                    type="text"
                    value={entityId}
                    onChange={(e) => setEntityId(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700">
                    Display Name *
                  </label>
                  <input
                    type="text"
                    value={entityName}
                    onChange={(e) => setEntityName(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2.5 text-xs"
                  />
                </div>
              </div>

              <AttributeBuilder rows={attrRows} onChange={setAttrRows} />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Back
          </button>

          <div className="flex items-center gap-2">
            {step < 4 ? (
              <button
                type="button"
                disabled={!canProceed()}
                onClick={() => setStep((s) => s + 1)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
              >
                Next Step
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={isSubmitting || !canProceed()}
                onClick={handleCreate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Creating Template...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Create &amp; Launch Context
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
