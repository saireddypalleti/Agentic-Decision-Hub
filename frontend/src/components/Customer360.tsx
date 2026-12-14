"use client";

import React, { useState } from "react";
import {
  User,
  AlertTriangle,
  Activity,
  Code2,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  ShieldAlert,
  Tags,
} from "lucide-react";
import { CustomerHydratedResponse } from "@/lib/types";

interface Customer360Props {
  customer: CustomerHydratedResponse | null;
  isLoading: boolean;
}

function humanizeKey(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function isRiskKey(key: string): boolean {
  const lower = key.toLowerCase();
  return (
    lower.includes("risk") ||
    lower.includes("distress") ||
    lower.includes("fraud") ||
    lower.includes("blocked") ||
    lower.includes("churn")
  );
}

export function Customer360({ customer, isLoading }: Customer360Props) {
  const [showRawJson, setShowRawJson] = useState(false);

  if (isLoading || !customer) {
    return (
      <aside className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="animate-pulse space-y-4">
          <div className="h-5 w-40 rounded bg-slate-200" />
          <div className="h-24 rounded-lg bg-slate-100" />
          <div className="h-32 rounded-lg bg-slate-100" />
        </div>
      </aside>
    );
  }

  const { profile, interaction_summary_30d, hydrated_snapshot } = customer;
  const entries = Object.entries(profile || {});
  const scalarEntries = entries.filter(([, v]) => !Array.isArray(v));
  const arrayEntries = entries.filter(([, v]) => Array.isArray(v)) as Array<
    [string, unknown[]]
  >;

  const hasNullField = scalarEntries.some(
    ([, v]) => v === null || v === undefined
  );

  return (
    <aside className="flex flex-col gap-4">
      {/* Entity Identity Header */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-700">
              <User className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {customer.full_name}
              </h2>
              <p className="font-mono text-xs text-slate-500">
                {customer.customer_id}
              </p>
            </div>
          </div>
          {hasNullField && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              <AlertTriangle className="h-3 w-3" />
              Partial Data
            </span>
          )}
        </div>

        {/* Dynamic Scalar Attributes */}
        {scalarEntries.length > 0 && (
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            {scalarEntries.map(([key, val]) => {
              const isNull = val === null || val === undefined;
              const isBool = typeof val === "boolean";
              const riskyTrue = isBool && val === true && isRiskKey(key);

              return (
                <div
                  key={key}
                  className={`rounded-lg border px-3 py-2 ${
                    isNull
                      ? "border-amber-300 bg-amber-50/80"
                      : riskyTrue
                      ? "border-rose-200 bg-rose-50"
                      : "border-slate-100 bg-slate-50"
                  }`}
                >
                  <span
                    className="block truncate text-[11px] text-slate-500"
                    title={key}
                  >
                    {humanizeKey(key)}
                  </span>

                  {isNull ? (
                    <span className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs font-semibold text-amber-800">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      null (Missing)
                    </span>
                  ) : isBool ? (
                    <span
                      className={`mt-0.5 inline-flex items-center gap-1 text-xs font-semibold ${
                        riskyTrue
                          ? "text-rose-800"
                          : val
                          ? "text-emerald-800"
                          : "text-slate-700"
                      }`}
                    >
                      {riskyTrue ? (
                        <ShieldAlert className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      {val ? "True" : "False"}
                    </span>
                  ) : typeof val === "number" ? (
                    <span className="mt-0.5 block truncate text-sm font-semibold text-slate-900 tabular-nums">
                      {val.toLocaleString()}
                    </span>
                  ) : (
                    <span className="mt-0.5 block truncate text-xs font-semibold text-slate-900">
                      {String(val)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Dynamic Tag List / Array Attributes */}
        {arrayEntries.map(([key, items]) => (
          <div key={key} className="mt-4">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <Tags className="h-3.5 w-3.5" />
              {humanizeKey(key)} ({items.length})
            </span>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {items.length > 0 ? (
                items.map((item, idx) => (
                  <span
                    key={`${key}_${idx}`}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-700"
                  >
                    {String(item)}
                  </span>
                ))
              ) : (
                <span className="text-xs text-slate-400">None</span>
              )}
            </div>
          </div>
        ))}
      </section>

      {/* 30-Day Telemetry Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Activity className="h-3.5 w-3.5" />
            30-Day Action Telemetry
          </h3>
          <span className="text-[10px] font-medium text-slate-400">
            Deterministic Rollup
          </span>
        </div>

        <div className="mt-3 divide-y divide-slate-100">
          {Object.entries(interaction_summary_30d).length === 0 ? (
            <p className="py-2 text-xs text-slate-400">No active actions.</p>
          ) : (
            Object.entries(interaction_summary_30d).map(([actionId, stats]) => {
              const isFatigued =
                stats.impressions_30d >= 3 && stats.clicks_30d === 0;
              return (
                <div
                  key={actionId}
                  className="flex items-center justify-between py-2 text-xs"
                >
                  <span className="truncate font-mono text-[11px] font-medium text-slate-700">
                    {actionId}
                  </span>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                        isFatigued
                          ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {stats.impressions_30d} imp / {stats.clicks_30d} clk
                    </span>
                    <span className="w-12 text-right text-[11px] text-slate-400">
                      {stats.days_since_last_impression !== null
                        ? `${stats.days_since_last_impression}d ago`
                        : "never"}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Raw Hydrated JSON Toggle */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
        <button
          type="button"
          onClick={() => setShowRawJson((prev) => !prev)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <span className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-slate-500" />
            Raw Hydrated JSON Snapshot
          </span>
          {showRawJson ? (
            <ChevronUp className="h-4 w-4 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-400" />
          )}
        </button>
        {showRawJson && (
          <div className="border-t border-slate-100 bg-slate-950 p-3">
            <pre className="max-h-72 overflow-auto font-mono text-[11px] leading-relaxed text-emerald-300">
              {JSON.stringify(hydrated_snapshot, null, 2)}
            </pre>
          </div>
        )}
      </section>
    </aside>
  );
}
