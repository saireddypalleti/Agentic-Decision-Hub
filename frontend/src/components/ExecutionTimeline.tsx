"use client";

import React from "react";
import {
  CheckCircle2,
  Circle,
  Loader2,
  MinusCircle,
  Database,
  ArrowRight,
  Sparkles,
} from "lucide-react";
import {
  DecisionLedger,
  GateMeta,
  GateVerdict,
  TimelineStepStatus,
} from "@/lib/types";

interface ExecutionTimelineProps {
  activeGates: GateMeta[];
  snapshotStatus: TimelineStepStatus;
  gateStatuses: Record<string, TimelineStepStatus>;
  gateDurations: Record<string, number>;
  propensityStatus: TimelineStepStatus;
  propensityDuration: number | null;
  propensityModeLabel?: string;
  liveVerdicts: Record<string, Record<string, GateVerdict>>;
  ledger: DecisionLedger | null;
  totalCandidates: number;
}

function StepIcon({ status }: { status: TimelineStepStatus }) {
  if (status === "running") {
    return <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />;
  }
  if (status === "completed") {
    return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />;
  }
  if (status === "skipped") {
    return <MinusCircle className="h-3.5 w-3.5 text-slate-400" />;
  }
  return <Circle className="h-3.5 w-3.5 text-slate-300" />;
}

export function ExecutionTimeline({
  activeGates,
  snapshotStatus,
  gateStatuses,
  gateDurations,
  propensityStatus,
  propensityDuration,
  propensityModeLabel,
  liveVerdicts,
  ledger,
  totalCandidates,
}: ExecutionTimelineProps) {
  // Compute progressive survival counts at each gate for Visual Funnel Drop-Off bars
  const survivalCounts: Record<string, number | null> = {};
  if (totalCandidates > 0) {
    const records = ledger?.audit_records;
    const actionIds = records
      ? records.map((r) => r.action_id)
      : Object.keys(liveVerdicts);

    let survivingIds = new Set(actionIds);
    for (const gate of activeGates) {
      const status = gateStatuses[gate.gate_id] || "idle";
      if (status !== "completed" && !ledger) {
        survivalCounts[gate.gate_id] = null;
        continue;
      }
      const nextSurviving = new Set<string>();
      for (const aid of survivingIds) {
        const verdict = records
          ? records.find((r) => r.action_id === aid)?.gates[gate.gate_id]
          : liveVerdicts[aid]?.[gate.gate_id];
        if (verdict && verdict.status === "PASS") {
          nextSurviving.add(aid);
        }
      }
      survivingIds = nextSurviving;
      survivalCounts[gate.gate_id] = survivingIds.size;
    }
  }

  const steps: Array<{
    key: string;
    label: string;
    status: TimelineStepStatus;
    count: number | null;
    meta?: string;
    isPropensity?: boolean;
  }> = [
    {
      key: "snapshot",
      label: "Snapshot",
      status: snapshotStatus,
      count: snapshotStatus === "completed" ? totalCandidates : null,
      meta: snapshotStatus === "completed" ? "Hydrated" : undefined,
    },
    ...activeGates.map((gate) => {
      const status = gateStatuses[gate.gate_id] || "idle";
      return {
        key: gate.gate_id,
        label: gate.label,
        status,
        count: survivalCounts[gate.gate_id] ?? null,
        meta:
          gateDurations[gate.gate_id] !== undefined
            ? `${gateDurations[gate.gate_id]} ms`
            : status === "skipped"
            ? "Pruned"
            : undefined,
      };
    }),
    {
      key: "propensity_arbitration",
      label: "Propensity & Arbitration",
      status: propensityStatus,
      count: ledger ? ledger.surviving_action_ids.length : null,
      meta:
        propensityDuration !== null
          ? `${propensityDuration} ms`
          : propensityStatus === "skipped"
          ? "0 survivors"
          : propensityModeLabel,
      isPropensity: true,
    },
  ];

  const totalPossibleChecks = totalCandidates * activeGates.length;
  const survivingCount = ledger ? ledger.surviving_action_ids.length : null;
  const rejectedCount = ledger ? ledger.rejected_action_ids.length : null;
  const checksExecuted = ledger ? ledger.checks_executed : null;
  const checksSkipped = ledger ? ledger.checks_skipped : null;

  return (
    <div className="space-y-4">
      {/* Live Funnel Drop-Off Stepper */}
      <section className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Database className="h-3.5 w-3.5 text-indigo-600" />
            Live Policy Funnel &amp; Arbitration Pipeline ({activeGates.length} Gates + NBA)
          </span>
          <div className="flex items-center gap-3 text-[11px] text-slate-500">
            {ledger && (
              <span>
                Channel: <strong className="text-slate-800">{ledger.requested_channel}</strong> ·{" "}
                {totalCandidates} candidates →{" "}
                <strong className="text-emerald-700">
                  {ledger.surviving_action_ids.length} survived
                </strong>
              </span>
            )}
            {ledger && (
              <span className="font-mono text-slate-400">
                {ledger.decision_run_id}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {steps.map((step, idx) => {
            const pct =
              step.count !== null && totalCandidates > 0
                ? Math.max(8, Math.round((step.count / totalCandidates) * 100))
                : 0;
            return (
              <React.Fragment key={step.key}>
                <div
                  className={`flex min-w-[125px] flex-1 flex-col gap-1.5 rounded-lg border px-3 py-2.5 transition-all ${
                    step.status === "running"
                      ? "border-indigo-300 bg-indigo-50/70 ring-2 ring-indigo-100"
                      : step.status === "completed"
                      ? step.isPropensity
                        ? "border-indigo-200 bg-indigo-50/40"
                        : "border-emerald-200 bg-emerald-50/30"
                      : step.status === "skipped"
                      ? "border-slate-200 bg-slate-50 opacity-75"
                      : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {step.isPropensity && step.status === "idle" ? (
                        <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                      ) : (
                        <StepIcon status={step.status} />
                      )}
                      <span className="truncate text-xs font-semibold text-slate-800">
                        {step.label}
                      </span>
                    </div>
                    {step.count !== null && (
                      <span className="font-mono text-[11px] font-bold text-slate-700 tabular-nums">
                        {step.count}/{totalCandidates}
                      </span>
                    )}
                  </div>

                  {/* Funnel Drop-off Bar */}
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        step.status === "running"
                          ? "w-1/2 animate-pulse bg-indigo-500"
                          : step.status === "completed"
                          ? step.isPropensity
                            ? "bg-indigo-600"
                            : "bg-emerald-500"
                          : "bg-slate-200"
                      }`}
                      style={
                        step.status === "completed"
                          ? { width: `${pct}%` }
                          : undefined
                      }
                    />
                  </div>

                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {step.meta ??
                      (step.status === "running"
                        ? "Evaluating..."
                        : step.status === "idle"
                        ? "Ready"
                        : "")}
                  </div>
                </div>
                {idx < steps.length - 1 && (
                  <ArrowRight className="hidden h-4 w-4 shrink-0 text-slate-300 xl:block" />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </section>

      {/* Summary KPI Strip */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <span className="text-[11px] font-medium text-slate-500">
            Surviving Actions
          </span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-emerald-700 tabular-nums">
              {survivingCount !== null ? survivingCount : "—"}
            </span>
            <span className="text-xs text-slate-400">
              / {totalCandidates} candidates
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <span className="text-[11px] font-medium text-slate-500">
            Rejected Actions
          </span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-rose-700 tabular-nums">
              {rejectedCount !== null ? rejectedCount : "—"}
            </span>
            <span className="text-xs text-slate-400">blocked or missing</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <span className="text-[11px] font-medium text-slate-500">
            Gate Checks Executed
          </span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-900 tabular-nums">
              {checksExecuted !== null ? checksExecuted : "—"}
            </span>
            <span className="text-xs text-slate-400">
              of {totalPossibleChecks} total
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
          <span className="text-[11px] font-medium text-slate-500">
            Checks Skipped (Saved)
          </span>
          <div className="mt-1 flex items-baseline gap-2">
            <span
              className={`text-2xl font-bold tabular-nums ${
                checksSkipped && checksSkipped > 0
                  ? "text-indigo-600"
                  : "text-slate-500"
              }`}
            >
              {checksSkipped !== null ? checksSkipped : "—"}
            </span>
            <span className="text-xs text-slate-400">
              {ledger?.execution_mode === "SEQUENTIAL_PRUNING"
                ? "pruning active"
                : "full audit"}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
