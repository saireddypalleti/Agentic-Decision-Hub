"use client";

import React, { useState } from "react";
import {
  Trophy,
  Sparkles,
  MousePointerClick,
  Eye,
  AlertTriangle,
  Megaphone,
  Search,
  Check,
} from "lucide-react";
import { ActionAuditRecord, DecisionLedger } from "@/lib/types";

interface ArbitrationLeaderboardProps {
  ledger: DecisionLedger | null;
  onLogFeedback: (
    actionId: string,
    eventType: "IMPRESSION" | "CLICK"
  ) => Promise<void>;
  onInspect: (actionId: string) => void;
}

function formatModeLabel(mode: string): string {
  switch (mode) {
    case "TELEMETRY_BAYESIAN_LLM":
      return "Bayesian + AI";
    case "EXTERNAL_ML_WEBHOOK":
      return "External ML";
    default:
      return "LLM Rubric";
  }
}

export function ArbitrationLeaderboard({
  ledger,
  onLogFeedback,
  onInspect,
}: ArbitrationLeaderboardProps) {
  const [loggingKey, setLoggingKey] = useState<string | null>(null);
  const [justLoggedKey, setJustLoggedKey] = useState<string | null>(null);

  if (!ledger) return null;

  const rankedSurvivors: ActionAuditRecord[] = ledger.audit_records
    .filter((r) => r.survived_funnel && r.arbitration !== null)
    .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));

  if (rankedSurvivors.length === 0) {
    return (
      <section className="rounded-xl border border-amber-200 bg-amber-50/70 px-5 py-4 shadow-xs">
        <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          No Next-Best-Action Selected (0 Funnel Survivors)
        </div>
        <p className="mt-1 text-xs text-amber-800">
          All {ledger.total_candidates} candidate actions were blocked by Channel Availability or Policy Gates. Propensity scoring was skipped (0 tokens).
        </p>
      </section>
    );
  }

  const topKRecords = rankedSurvivors.slice(0, Math.max(1, ledger.top_k));
  const winner = topKRecords[0];
  const runnersUp = topKRecords.slice(1);
  const winnerArb = winner.arbitration!;

  const triggerFeedback = async (
    e: React.MouseEvent,
    actionId: string,
    eventType: "IMPRESSION" | "CLICK"
  ) => {
    e.stopPropagation();
    const key = `${actionId}_${eventType}`;
    setLoggingKey(key);
    try {
      await onLogFeedback(actionId, eventType);
      setJustLoggedKey(key);
      setTimeout(() => {
        setJustLoggedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } finally {
      setLoggingKey(null);
    }
  };

  return (
    <section className="space-y-3">
      {/* #1 Next-Best-Action Winner Card */}
      <div
        onClick={() => onInspect(winner.action_id)}
        className="cursor-pointer overflow-hidden rounded-xl border-2 border-indigo-600/80 bg-gradient-to-br from-indigo-50/80 via-white to-emerald-50/40 p-5 shadow-sm transition hover:shadow-md"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-2.5 py-0.5 text-[11px] font-bold text-white shadow-xs">
                <Trophy className="h-3 w-3" />
                #1 Next-Best-Action
              </span>
              <span className="font-mono text-[11px] font-semibold text-slate-500">
                {winner.action_id}
              </span>
              {(winner.issue_name || winner.group_name) && (
                <span className="rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                  {winner.issue_name || "Issue"}
                  {winner.group_name ? ` ▸ ${winner.group_name}` : ""}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                <Sparkles className="h-3 w-3 text-indigo-500" />
                {formatModeLabel(winnerArb.propensity_mode_used)}
              </span>
              {winnerArb.fallback_triggered && (
                <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  Webhook Fallback
                </span>
              )}
            </div>

            <h2 className="text-lg font-bold tracking-tight text-slate-900">
              {winner.title}
            </h2>

            {/* Resolved Channel Treatment Preview */}
            {winnerArb.selected_treatment && (
              <div className="mt-2 flex flex-wrap items-center gap-2.5 rounded-lg border border-indigo-100 bg-white/90 px-3 py-2">
                <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                  <Megaphone className="h-3 w-3" />
                  {winnerArb.selected_treatment.channel}
                </span>
                <span className="text-xs font-semibold text-slate-800">
                  &ldquo;{winnerArb.selected_treatment.headline}&rdquo;
                </span>
                <span className="rounded-md bg-indigo-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                  {winnerArb.selected_treatment.cta_text}
                </span>
              </div>
            )}

            {/* Deterministic Arbitration Formula */}
            <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs text-slate-700">
              <span className="rounded bg-white px-2 py-1 ring-1 ring-slate-200">
                P: <strong className="text-indigo-700">{winnerArb.final_propensity.toFixed(4)}</strong>
              </span>
              <span className="text-slate-400">×</span>
              <span className="rounded bg-white px-2 py-1 ring-1 ring-slate-200">
                V: <strong className="text-slate-900">{winnerArb.business_value}</strong>
              </span>
              <span className="text-slate-400">×</span>
              <span
                title="Context Weight fixed at 1.0x in Phase 2 (Phase 3 boundary)"
                className="rounded bg-white px-2 py-1 ring-1 ring-slate-200"
              >
                C: <strong className="text-slate-700">{winnerArb.context_weight.toFixed(2)}x</strong>
              </span>
              <span className="text-slate-400">×</span>
              <span
                title={`Issue (${winnerArb.issue_lever}x) × Group (${winnerArb.group_lever}x) × Action (${winnerArb.action_lever}x)`}
                className="rounded bg-white px-2 py-1 ring-1 ring-slate-200"
              >
                L_eff: <strong className="text-emerald-700">{winnerArb.effective_lever.toFixed(2)}x</strong>
              </span>
              <span className="text-slate-400">=</span>
              <span className="rounded-md bg-emerald-600 px-2.5 py-1 font-bold text-white shadow-xs">
                Priority {winnerArb.priority_score.toFixed(2)}
              </span>
            </div>
          </div>

          {/* Feedback & Inspect Actions */}
          <div className="flex flex-col items-end gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={loggingKey !== null}
                onClick={(e) =>
                  triggerFeedback(e, winner.action_id, "IMPRESSION")
                }
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-indigo-400 hover:text-indigo-700 disabled:opacity-50"
              >
                {justLoggedKey === `${winner.action_id}_IMPRESSION` ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
                + Log Impression
              </button>
              <button
                type="button"
                disabled={loggingKey !== null}
                onClick={(e) => triggerFeedback(e, winner.action_id, "CLICK")}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {justLoggedKey === `${winner.action_id}_CLICK` ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <MousePointerClick className="h-3.5 w-3.5" />
                )}
                + Log Click
              </button>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
              <Search className="h-3 w-3" />
              Click card for Glass-Box drivers
            </span>
          </div>
        </div>
      </div>

      {/* Top-K Runner-Up Cards */}
      {runnersUp.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {runnersUp.map((rec) => {
            const arb = rec.arbitration!;
            return (
              <div
                key={rec.action_id}
                onClick={() => onInspect(rec.action_id)}
                className="flex cursor-pointer flex-col justify-between gap-2.5 rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-indigo-300 hover:bg-slate-50/40"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                        #{rec.rank}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-slate-500">
                        {rec.action_id}
                      </span>
                      {(rec.issue_name || rec.group_name) && (
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                          {rec.issue_name}
                          {rec.group_name ? ` ▸ ${rec.group_name}` : ""}
                        </span>
                      )}
                    </div>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-900">
                      {arb.priority_score.toFixed(2)}
                    </span>
                  </div>

                  <div className="mt-1 text-sm font-semibold text-slate-900">
                    {rec.title}
                  </div>

                  {arb.selected_treatment && (
                    <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-600">
                      <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[9px] font-bold text-slate-700">
                        {arb.selected_treatment.channel}
                      </span>
                      <span className="truncate">
                        {arb.selected_treatment.headline}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                  <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                    P={arb.final_propensity.toFixed(3)} × V={arb.business_value} × C=1.0 × L={arb.effective_lever.toFixed(2)}x
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={loggingKey !== null}
                      onClick={(e) =>
                        triggerFeedback(e, rec.action_id, "IMPRESSION")
                      }
                      className="inline-flex h-7 items-center gap-1 rounded border border-slate-200 bg-white px-2 text-[10px] font-semibold text-slate-600 hover:border-indigo-400 hover:text-indigo-700"
                    >
                      {justLoggedKey === `${rec.action_id}_IMPRESSION`
                        ? "Logged"
                        : "+ Impr"}
                    </button>
                    <button
                      type="button"
                      disabled={loggingKey !== null}
                      onClick={(e) => triggerFeedback(e, rec.action_id, "CLICK")}
                      className="inline-flex h-7 items-center gap-1 rounded bg-emerald-600 px-2 text-[10px] font-semibold text-white hover:bg-emerald-700"
                    >
                      {justLoggedKey === `${rec.action_id}_CLICK`
                        ? "Logged!"
                        : "+ Log Click"}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
