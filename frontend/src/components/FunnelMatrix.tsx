"use client";

import React from "react";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  MinusCircle,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import {
  ActionAuditRecord,
  ActionItem,
  GateMeta,
  GateStatus,
  GateVerdict,
} from "@/lib/types";

interface FunnelMatrixProps {
  activeGates: GateMeta[];
  actions: ActionItem[];
  liveVerdicts: Record<string, Record<string, GateVerdict>>;
  auditRecords: ActionAuditRecord[] | null;
  propensityModeLabel?: string;
  isRunning: boolean;
  onInspect: (actionId: string, focusGate?: string) => void;
}

export function StatusPill({ status }: { status: GateStatus }) {
  switch (status) {
    case "PASS":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
          <CheckCircle2 className="h-3 w-3" />
          PASS
        </span>
      );
    case "FAIL":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[11px] font-semibold text-rose-800">
          <XCircle className="h-3 w-3" />
          FAIL
        </span>
      );
    case "MISSING_DATA":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
          <AlertTriangle className="h-3 w-3" />
          MISSING_DATA
        </span>
      );
    case "SKIPPED":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
          <MinusCircle className="h-3 w-3" />
          SKIPPED
        </span>
      );
  }
}

export function FunnelMatrix({
  activeGates,
  actions,
  liveVerdicts,
  auditRecords,
  propensityModeLabel,
  isRunning,
  onInspect,
}: FunnelMatrixProps) {
  const recordByActionId = new Map<string, ActionAuditRecord>();
  if (auditRecords) {
    for (const r of auditRecords) {
      recordByActionId.set(r.action_id, r);
    }
  }

  // Sort rows so ranked survivors appear at the top once arbitration completes
  const sortedActions = [...actions].sort((a, b) => {
    const ra = recordByActionId.get(a.action_id);
    const rb = recordByActionId.get(b.action_id);
    if (ra?.rank && rb?.rank) return ra.rank - rb.rank;
    if (ra?.rank) return -1;
    if (rb?.rank) return 1;
    return a.action_id.localeCompare(b.action_id);
  });

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Policy Funnel &amp; Arbitration Matrix ({activeGates.length} Gates)
          </h2>
          <p className="text-xs text-slate-500">
            Click any action row or gate badge to inspect clause-by-clause Glass-Box evidence &amp; Propensity drivers.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700">
          <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
          {propensityModeLabel || "Propensity Active"}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="px-5 py-3">Candidate Action</th>
              {activeGates.map((gate) => (
                <th key={gate.gate_id} className="px-2.5 py-3 text-center">
                  {gate.label}
                </th>
              ))}
              <th className="px-3 py-3 text-right">Propensity (P)</th>
              <th className="px-3 py-3 text-right">Priority</th>
              <th className="px-5 py-3 text-right">Rank / Verdict</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sortedActions.length === 0 ? (
              <tr>
                <td
                  colSpan={activeGates.length + 4}
                  className="px-5 py-8 text-center text-xs text-slate-500"
                >
                  No active actions configured in this template. Add actions on the{" "}
                  <strong>Actions &amp; Rules</strong> page.
                </td>
              </tr>
            ) : (
              sortedActions.map((action) => {
                const record = recordByActionId.get(action.action_id);
                const gatesMap =
                  record?.gates || liveVerdicts[action.action_id] || {};
                const hasAnyVerdict =
                  Boolean(record) || Object.keys(gatesMap).length > 0;
                const isWinner = record?.rank === 1;

                return (
                  <tr
                    key={action.action_id}
                    onClick={() => hasAnyVerdict && onInspect(action.action_id)}
                    className={`transition-colors ${
                      isWinner
                        ? "bg-indigo-50/40 hover:bg-indigo-50/70"
                        : hasAnyVerdict
                        ? "cursor-pointer hover:bg-slate-50"
                        : "hover:bg-slate-50/40"
                    } ${hasAnyVerdict ? "cursor-pointer" : ""}`}
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-slate-500">
                          {action.action_id}
                        </span>
                        {action.issue_name ? (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                            {action.issue_name}
                            {action.group_name ? ` ▸ ${action.group_name}` : ""}
                          </span>
                        ) : (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {action.category}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-sm font-medium text-slate-900">
                        {action.title}
                      </div>
                    </td>

                    {activeGates.map((gate) => {
                      const verdict = gatesMap[gate.gate_id];
                      return (
                        <td
                          key={gate.gate_id}
                          className="px-2.5 py-3.5 text-center"
                          onClick={(e) => {
                            if (verdict) {
                              e.stopPropagation();
                              onInspect(action.action_id, gate.gate_id);
                            }
                          }}
                        >
                          {verdict ? (
                            <button
                              type="button"
                              className="inline-flex transition-transform hover:scale-105 focus:outline-none"
                              title={`Inspect ${gate.label} evidence`}
                            >
                              <StatusPill status={verdict.status} />
                            </button>
                          ) : isRunning ? (
                            <span className="inline-block h-5 w-14 animate-pulse rounded-full bg-slate-100" />
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      );
                    })}

                    <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums">
                      {record?.propensity_score !== null &&
                      record?.propensity_score !== undefined ? (
                        <span className="font-semibold text-indigo-700">
                          {record.propensity_score.toFixed(4)}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums">
                      {record?.priority_score !== null &&
                      record?.priority_score !== undefined ? (
                        <span className="font-bold text-slate-900">
                          {record.priority_score.toFixed(2)}
                        </span>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>

                    <td className="px-5 py-3.5 text-right">
                      {record ? (
                        <div className="inline-flex items-center gap-2">
                          {record.survived_funnel ? (
                            record.rank === 1 ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-xs">
                                <Trophy className="h-3 w-3" />
                                #1 WINNER
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-xs">
                                #{record.rank} SURVIVED
                              </span>
                            )
                          ) : record.primary_blocking_gate ===
                            "Channel_Availability" ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-700">
                              NO CHANNEL TRT
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-xs">
                              REJECTED
                            </span>
                          )}
                          <Search className="h-3.5 w-3.5 text-slate-400" />
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">
                          {isRunning ? "Pending..." : "Not run"}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
