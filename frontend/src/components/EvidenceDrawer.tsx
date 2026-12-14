"use client";

import React from "react";
import {
  X,
  CheckCircle2,
  XCircle,
  HelpCircle,
  FileText,
  Sparkles,
  Trophy,
  Megaphone,
  AlertTriangle,
} from "lucide-react";
import {
  ActionAuditRecord,
  ClauseResult,
  GateMeta,
  GateVerdict,
} from "@/lib/types";
import { StatusPill } from "./FunnelMatrix";

interface EvidenceDrawerProps {
  open: boolean;
  onClose: () => void;
  activeGates: GateMeta[];
  actionId: string | null;
  actionTitle: string;
  record: ActionAuditRecord | null;
  liveVerdicts?: Record<string, GateVerdict>;
  focusGate: string | null;
}

function ClauseBadge({ result }: { result: ClauseResult }) {
  if (result === "TRUE") {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
        <CheckCircle2 className="h-3 w-3" />
        TRUE
      </span>
    );
  }
  if (result === "FALSE") {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
        <XCircle className="h-3 w-3" />
        FALSE
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800 ring-1 ring-amber-300">
      <HelpCircle className="h-3 w-3" />
      UNKNOWN
    </span>
  );
}

export function EvidenceDrawer({
  open,
  onClose,
  activeGates,
  actionId,
  actionTitle,
  record,
  liveVerdicts,
  focusGate,
}: EvidenceDrawerProps) {
  if (!open || !actionId) return null;

  const gatesMap = record?.gates || liveVerdicts || {};
  const orderedGates: GateMeta[] = focusGate
    ? [
        ...activeGates.filter((g) => g.gate_id === focusGate),
        ...activeGates.filter((g) => g.gate_id !== focusGate),
      ]
    : activeGates;

  const arb = record?.arbitration || null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold text-slate-500">
                {actionId}
              </span>
              {record && (
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-bold text-white ${
                    record.survived_funnel ? "bg-emerald-600" : "bg-rose-600"
                  }`}
                >
                  {record.survived_funnel
                    ? record.rank
                      ? `RANK #${record.rank} · SURVIVED`
                      : "SURVIVED"
                    : "REJECTED"}
                </span>
              )}
              {record?.primary_blocking_gate && (
                <span className="rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                  Blocked at {record.primary_blocking_gate}
                </span>
              )}
            </div>
            <h2 className="mt-1 text-base font-semibold text-slate-900">
              {actionTitle}
            </h2>
            <p className="text-xs text-slate-500">
              {record?.issue_name ? (
                <span>
                  {record.issue_name}
                  {record.group_name ? ` ▸ ${record.group_name}` : ""} ·{" "}
                </span>
              ) : null}
              Glass-Box Clause-by-Clause &amp; Propensity Audit Trail
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Evidence Drawer"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto bg-slate-50 p-6">
          {/* Phase 2: Propensity & Arbitration Breakdown Card */}
          {arb && (
            <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-indigo-600" />
                  <h3 className="text-sm font-bold text-slate-900">
                    Propensity &amp; Arbitration Breakdown
                  </h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-700">
                    {arb.propensity_mode_used}
                  </span>
                  {arb.fallback_triggered && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-amber-300">
                      <AlertTriangle className="h-3 w-3" />
                      Fallback
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                    <Trophy className="h-3 w-3" />
                    Rank #{arb.rank}
                  </span>
                </div>
              </div>

              {/* Formula & Hierarchical Levers */}
              <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Propensity (P)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-indigo-700 tabular-nums">
                    {arb.final_propensity.toFixed(4)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Value (V)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {arb.business_value}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Context (C)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-700 tabular-nums">
                    {arb.context_weight.toFixed(2)}x
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase text-slate-400">
                    Eff. Lever
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-emerald-700 tabular-nums">
                    {arb.effective_lever.toFixed(2)}x
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase text-emerald-700">
                    Priority
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-emerald-900 tabular-nums">
                    {arb.priority_score.toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="mt-2.5 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 font-mono text-[11px] text-slate-600">
                Hierarchical Lever: Issue ({arb.issue_lever.toFixed(2)}x) × Group (
                {arb.group_lever.toFixed(2)}x) × Action ({arb.action_lever.toFixed(2)}x) ={" "}
                <strong className="text-slate-900">
                  {arb.effective_lever.toFixed(4)}x
                </strong>
                {arb.base_prior !== null && arb.llm_delta !== null && (
                  <span className="ml-2 text-indigo-700">
                    · Bayesian Prior {arb.base_prior.toFixed(4)}{" "}
                    {arb.llm_delta >= 0 ? "+" : ""}
                    {arb.llm_delta.toFixed(4)} Δ
                  </span>
                )}
              </div>

              {/* Resolved Channel Treatment */}
              {arb.selected_treatment && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-indigo-100 bg-indigo-50/40 px-3 py-2 text-xs">
                  <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                    <Megaphone className="h-3 w-3" />
                    {arb.selected_treatment.channel}
                  </span>
                  <span className="font-semibold text-slate-800">
                    {arb.selected_treatment.headline}
                  </span>
                  <span className="rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                    {arb.selected_treatment.cta_text}
                  </span>
                </div>
              )}

              {/* Strategy-Specific Glass-Box Drivers Table */}
              {arb.drivers.length > 0 && (
                <div className="mt-3 overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="px-3 py-2">Propensity Driver</th>
                        <th className="px-3 py-2 text-right">Contribution</th>
                        <th className="px-3 py-2">Evidence Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {arb.drivers.map((drv, i) => (
                        <tr key={i}>
                          <td className="px-3 py-2 font-semibold text-slate-800">
                            {drv.label}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-[11px] font-bold tabular-nums">
                            <span
                              className={
                                drv.score_contribution >= 0
                                  ? "text-emerald-700"
                                  : "text-rose-700"
                              }
                            >
                              {drv.score_contribution >= 0 ? "+" : ""}
                              {drv.score_contribution.toFixed(4)}
                            </span>
                            {drv.max_weight !== null &&
                              drv.max_weight !== undefined && (
                                <span className="text-[10px] font-normal text-slate-400">
                                  {" "}
                                  / {drv.max_weight.toFixed(2)}
                                </span>
                              )}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-600">
                            {drv.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {arb.rationale && (
                <div className="mt-2.5 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">
                    Scoring Rationale:{" "}
                  </span>
                  {arb.rationale}
                </div>
              )}
            </div>
          )}

          {/* Policy Gate Audit Cards */}
          {orderedGates.map((gate) => {
            const verdict = gatesMap[gate.gate_id];
            const isFocused = focusGate === gate.gate_id;

            return (
              <div
                key={gate.gate_id}
                className={`rounded-xl border bg-white p-4 shadow-xs ${
                  isFocused
                    ? "border-slate-900 ring-2 ring-slate-900/10"
                    : "border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      {gate.label} Gate
                    </h3>
                    {isFocused && (
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                        Focused
                      </span>
                    )}
                  </div>
                  {verdict ? (
                    <StatusPill status={verdict.status} />
                  ) : (
                    <span className="text-xs text-slate-400">Pending</span>
                  )}
                </div>

                {verdict && (
                  <div className="mt-3 space-y-3">
                    <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                      <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        <FileText className="h-3 w-3" />
                        Evaluated Plain-English Rule
                      </span>
                      <p className="mt-1 text-xs font-medium text-slate-800">
                        {verdict.evaluated_rule || "N/A"}
                      </p>
                    </div>

                    {verdict.atomic_clauses.length > 0 ? (
                      <div className="overflow-hidden rounded-lg border border-slate-200">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                              <th className="px-3 py-2">Atomic Clause</th>
                              <th className="px-3 py-2">Result</th>
                              <th className="px-3 py-2">Cited Field</th>
                              <th className="px-3 py-2">Observed Value</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {verdict.atomic_clauses.map((clause, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2 text-slate-800">
                                  {clause.clause_text}
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap">
                                  <ClauseBadge result={clause.result} />
                                </td>
                                <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                                  {clause.cited_field}
                                </td>
                                <td className="px-3 py-2 font-mono text-[11px] font-semibold text-slate-900">
                                  {clause.cited_value}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="text-xs italic text-slate-500">
                        No atomic clauses evaluated (vacuous auto-pass or skipped).
                      </p>
                    )}

                    <div className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">
                        Sub-Agent Explanation:{" "}
                      </span>
                      {verdict.reason}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-white px-6 py-3 text-xs text-slate-500">
          <span>
            {arb ? (
              <>
                Final Score:{" "}
                <code className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-indigo-700">
                  P={arb.final_propensity.toFixed(4)} · Priority={arb.priority_score.toFixed(2)}
                </code>
              </>
            ) : (
              <>
                Propensity:{" "}
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                  null (blocked in funnel)
                </code>
              </>
            )}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
