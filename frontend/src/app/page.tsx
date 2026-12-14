"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, Filter, Layers, Loader2, Play, Radio } from "lucide-react";
import {
  ALL_CHANNELS,
  ActionItem,
  CustomerHydratedResponse,
  CustomerListItem,
  DecisionLedger,
  ExecutionMode,
  GateMeta,
  GateVerdict,
  PolicyGate,
  RequestedChannel,
  TimelineStepStatus,
} from "@/lib/types";
import {
  fetchActions,
  fetchCustomerHydrated,
  fetchCustomers,
  fetchGates,
  seedInteractions,
  streamDecisionEvaluation,
} from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";
import { Customer360 } from "@/components/Customer360";
import { ExecutionTimeline } from "@/components/ExecutionTimeline";
import { ArbitrationLeaderboard } from "@/components/ArbitrationLeaderboard";
import { FunnelMatrix } from "@/components/FunnelMatrix";
import { EvidenceDrawer } from "@/components/EvidenceDrawer";

function formatPropensityMode(mode?: string): string {
  switch (mode) {
    case "TELEMETRY_BAYESIAN_LLM":
      return "Bayesian + AI";
    case "EXTERNAL_ML_WEBHOOK":
      return "External ML Webhook";
    default:
      return "LLM Rubric";
  }
}

export default function WorkbenchPage() {
  const { activeTemplateId, activeTemplate, isLoadingTemplates } = useWorkspace();

  const [gates, setGates] = useState<PolicyGate[]>([]);
  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>("");
  const [hydratedCustomer, setHydratedCustomer] =
    useState<CustomerHydratedResponse | null>(null);
  const [isLoadingCustomer, setIsLoadingCustomer] = useState(false);

  const [actions, setActions] = useState<ActionItem[]>([]);
  const [executionMode, setExecutionMode] =
    useState<ExecutionMode>("SEQUENTIAL_PRUNING");
  const [selectedChannel, setSelectedChannel] =
    useState<RequestedChannel>("ALL");

  // Live SSE / Ledger state
  const [isRunning, setIsRunning] = useState(false);
  const [snapshotStatus, setSnapshotStatus] =
    useState<TimelineStepStatus>("idle");
  const [gateStatuses, setGateStatuses] = useState<
    Record<string, TimelineStepStatus>
  >({});
  const [gateDurations, setGateDurations] = useState<Record<string, number>>(
    {}
  );
  const [propensityStatus, setPropensityStatus] =
    useState<TimelineStepStatus>("idle");
  const [propensityDuration, setPropensityDuration] = useState<number | null>(
    null
  );
  const [liveVerdicts, setLiveVerdicts] = useState<
    Record<string, Record<string, GateVerdict>>
  >({});
  const [ledger, setLedger] = useState<DecisionLedger | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Evidence Drawer
  const [inspectedActionId, setInspectedActionId] = useState<string | null>(
    null
  );
  const [inspectedGate, setInspectedGate] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const activeGates: GateMeta[] = useMemo(
    () =>
      gates
        .filter((g) => g.enabled)
        .sort((a, b) => a.order_index - b.order_index)
        .map((g) => ({
          gate_id: g.gate_id,
          label: g.label,
          description: g.description,
        })),
    [gates]
  );

  const resetRunState = useCallback(() => {
    setSnapshotStatus("idle");
    setGateStatuses({});
    setGateDurations({});
    setPropensityStatus("idle");
    setPropensityDuration(null);
    setLiveVerdicts({});
    setLedger(null);
    setErrorBanner(null);
  }, []);

  // Load template data whenever activeTemplateId changes
  useEffect(() => {
    if (!activeTemplateId) return;
    let cancelled = false;
    abortRef.current?.abort();
    resetRunState();
    setCustomers([]);
    setHydratedCustomer(null);
    setSelectedCustomerId("");

    async function loadTemplateData() {
      try {
        const [gateList, custList, actList] = await Promise.all([
          fetchGates(activeTemplateId),
          fetchCustomers(activeTemplateId),
          fetchActions(activeTemplateId),
        ]);
        if (cancelled) return;
        setGates(gateList);
        setCustomers(custList);
        setActions(actList);
        if (custList.length > 0) {
          setSelectedCustomerId(custList[0].customer_id);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Failed to load template data from backend."
          );
        }
      }
    }

    loadTemplateData();
    return () => {
      cancelled = true;
    };
  }, [activeTemplateId, resetRunState]);

  // Hydrate selected entity
  useEffect(() => {
    if (
      !activeTemplateId ||
      !selectedCustomerId ||
      !customers.some((c) => c.customer_id === selectedCustomerId)
    ) {
      return;
    }
    let cancelled = false;
    setIsLoadingCustomer(true);
    resetRunState();

    fetchCustomerHydrated(activeTemplateId, selectedCustomerId)
      .then((data) => {
        if (!cancelled) setHydratedCustomer(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error ? err.message : "Failed to load entity."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingCustomer(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTemplateId, selectedCustomerId, customers, resetRunState]);

  const handleRunFunnel = useCallback(async () => {
    if (!activeTemplateId || !selectedCustomerId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    resetRunState();
    setIsRunning(true);
    setSnapshotStatus("running");

    try {
      await streamDecisionEvaluation(
        activeTemplateId,
        selectedCustomerId,
        executionMode,
        {
          onSnapshotReady: () => {
            setSnapshotStatus("completed");
          },
          onGateStarted: ({ gate }) => {
            setGateStatuses((prev) => ({ ...prev, [gate]: "running" }));
          },
          onGateCompleted: ({ gate, verdicts, duration_ms }) => {
            setGateStatuses((prev) => ({ ...prev, [gate]: "completed" }));
            setGateDurations((prev) => ({ ...prev, [gate]: duration_ms }));
            setLiveVerdicts((prev) => {
              const next = { ...prev };
              for (const [actionId, verdict] of Object.entries(verdicts)) {
                next[actionId] = {
                  ...(next[actionId] || {}),
                  [gate]: verdict,
                };
              }
              return next;
            });
          },
          onPropensityStarted: () => {
            setPropensityStatus("running");
          },
          onPropensityCompleted: ({ duration_ms }) => {
            setPropensityStatus("completed");
            setPropensityDuration(duration_ms);
          },
          onPropensitySkipped: () => {
            setPropensityStatus("skipped");
          },
          onDecisionFinalized: (finalLedger) => {
            setLedger(finalLedger);
            setSnapshotStatus("completed");
            setGateStatuses((prev) => {
              const next = { ...prev };
              for (const g of finalLedger.active_gates) {
                if (!next[g.gate_id] || next[g.gate_id] === "idle") {
                  next[g.gate_id] = "skipped";
                }
              }
              return next;
            });
          },
          onError: (message) => {
            setErrorBanner(message);
          },
        },
        {
          channel: selectedChannel,
          topK: activeTemplate?.default_top_k,
          signal: controller.signal,
        }
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setErrorBanner(
          err instanceof Error ? err.message : "Stream connection failed."
        );
      }
    } finally {
      setIsRunning(false);
    }
  }, [
    activeTemplateId,
    selectedCustomerId,
    executionMode,
    selectedChannel,
    activeTemplate?.default_top_k,
    resetRunState,
  ]);

  const handleLogFeedback = useCallback(
    async (actionId: string, eventType: "IMPRESSION" | "CLICK") => {
      if (!activeTemplateId || !selectedCustomerId) return;
      const updated = await seedInteractions(
        activeTemplateId,
        selectedCustomerId,
        {
          action_id: actionId,
          impressions: eventType === "IMPRESSION" ? 1 : 0,
          clicks: eventType === "CLICK" ? 1 : 0,
          days_ago: 0,
        }
      );
      setHydratedCustomer(updated);
    },
    [activeTemplateId, selectedCustomerId]
  );

  const activeActions = actions.filter((a) => a.is_active);
  const displayGates = ledger?.active_gates?.length
    ? ledger.active_gates
    : activeGates;
  const propensityModeLabel = formatPropensityMode(
    ledger?.propensity_mode || activeTemplate?.propensity_mode
  );

  const inspectedAction = actions.find(
    (a) => a.action_id === inspectedActionId
  );
  const inspectedRecord =
    ledger?.audit_records.find((r) => r.action_id === inspectedActionId) || null;

  if (isLoadingTemplates) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
        Loading workspace templates...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Workbench Run Control Strip */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5 shadow-xs">
        <div>
          <h1 className="text-sm font-semibold text-slate-900">
            {activeTemplate?.name || "Decision Workbench"}
          </h1>
          <p className="text-xs text-slate-500">
            {activeTemplate?.description ||
              "Select an entity, inbound channel, and run the Policy Funnel & NBA Arbitration."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Entity Selector */}
          <div className="flex items-center gap-2">
            <label
              htmlFor="customer-select"
              className="text-xs font-medium text-slate-500"
            >
              Entity
            </label>
            <select
              id="customer-select"
              value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              disabled={isRunning || customers.length === 0}
              className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900 shadow-xs focus:border-slate-900 focus:outline-none disabled:opacity-60"
            >
              {customers.length === 0 ? (
                <option value="">No entities configured</option>
              ) : (
                customers.map((c) => (
                  <option key={c.customer_id} value={c.customer_id}>
                    {c.customer_id} — {c.full_name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Inbound Channel Selector */}
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="channel-select"
              className="flex items-center gap-1 text-xs font-medium text-slate-500"
            >
              <Radio className="h-3.5 w-3.5 text-indigo-500" />
              Channel
            </label>
            <select
              id="channel-select"
              value={selectedChannel}
              onChange={(e) =>
                setSelectedChannel(e.target.value as RequestedChannel)
              }
              disabled={isRunning}
              className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs font-semibold text-slate-900 shadow-xs focus:border-indigo-600 focus:outline-none disabled:opacity-60"
            >
              <option value="ALL">ALL</option>
              {ALL_CHANNELS.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
          </div>

          {/* Execution Mode Toggle */}
          <div
            role="group"
            aria-label="Execution Mode"
            className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5"
          >
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setExecutionMode("SEQUENTIAL_PRUNING")}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-all ${
                executionMode === "SEQUENTIAL_PRUNING"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              Sequential Pruning
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setExecutionMode("FULL_AUDIT")}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-all ${
                executionMode === "FULL_AUDIT"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Full {activeGates.length}-Gate Audit
            </button>
          </div>

          {/* Run CTA */}
          <button
            type="button"
            onClick={handleRunFunnel}
            disabled={
              isRunning ||
              !selectedCustomerId ||
              activeGates.length === 0 ||
              activeActions.length === 0
            }
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isRunning ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Evaluating...
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                Run Decision Engine
              </>
            )}
          </button>
        </div>
      </section>

      {errorBanner && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 shadow-xs">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <span className="font-semibold">Unable to complete evaluation: </span>
              {errorBanner}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunFunnel}
              disabled={isRunning}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {activeGates.length === 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          No Policy Gates are currently enabled in this template.{" "}
          <Link href="/gates" className="font-semibold underline">
            Enable or add gates on the Policy Gates page
          </Link>
          .
        </div>
      )}

      {/* 3-Zone Enterprise Workbench */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-4 xl:col-span-3">
          {customers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
              No entities in this template yet.{" "}
              <Link
                href="/customers"
                className="font-semibold text-slate-900 underline"
              >
                Create one on Customers / Entities
              </Link>
              .
            </div>
          ) : (
            <Customer360
              customer={hydratedCustomer}
              isLoading={isLoadingCustomer}
            />
          )}
        </div>

        <div className="space-y-5 lg:col-span-8 xl:col-span-9">
          <ExecutionTimeline
            activeGates={displayGates}
            snapshotStatus={snapshotStatus}
            gateStatuses={gateStatuses}
            gateDurations={gateDurations}
            propensityStatus={propensityStatus}
            propensityDuration={propensityDuration}
            propensityModeLabel={propensityModeLabel}
            liveVerdicts={liveVerdicts}
            ledger={ledger}
            totalCandidates={activeActions.length}
          />

          <ArbitrationLeaderboard
            ledger={ledger}
            onLogFeedback={handleLogFeedback}
            onInspect={(actionId) => {
              setInspectedActionId(actionId);
              setInspectedGate(null);
            }}
          />

          <FunnelMatrix
            activeGates={displayGates}
            actions={activeActions}
            liveVerdicts={liveVerdicts}
            auditRecords={ledger?.audit_records || null}
            propensityModeLabel={propensityModeLabel}
            isRunning={isRunning}
            onInspect={(actionId, focusGate) => {
              setInspectedActionId(actionId);
              setInspectedGate(focusGate || null);
            }}
          />
        </div>
      </div>

      <EvidenceDrawer
        open={Boolean(inspectedActionId)}
        onClose={() => {
          setInspectedActionId(null);
          setInspectedGate(null);
        }}
        activeGates={displayGates}
        actionId={inspectedActionId}
        actionTitle={inspectedAction?.title || ""}
        record={inspectedRecord}
        liveVerdicts={
          inspectedActionId ? liveVerdicts[inspectedActionId] : undefined
        }
        focusGate={inspectedGate}
      />
    </div>
  );
}
