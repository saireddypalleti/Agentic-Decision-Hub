"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  FolderTree,
  GitBranch,
  ScrollText,
  Users,
  Settings2,
} from "lucide-react";
import { useWorkspace } from "@/lib/workspace-context";
import { TemplateWizardModal } from "./TemplateWizardModal";
import { TemplateSettingsModal } from "./TemplateSettingsModal";

const NAV_ITEMS = [
  { href: "/", label: "Workbench", icon: LayoutDashboard },
  { href: "/taxonomy", label: "Taxonomy", icon: FolderTree },
  { href: "/gates", label: "Policy Gates", icon: GitBranch },
  { href: "/actions", label: "Actions & Rules", icon: ScrollText },
  { href: "/customers", label: "Customers / Entities", icon: Users },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    templates,
    activeTemplateId,
    activeTemplate,
    setActiveTemplateId,
    openWizard,
  } = useWorkspace();

  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleContextChange = (value: string) => {
    if (value === "__CREATE_NEW__") {
      openWizard();
      return;
    }
    setActiveTemplateId(value);
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Slim Top Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-5 py-2.5">
          <Link href="/" className="block">
            <div className="text-sm font-bold leading-tight tracking-tight text-slate-900">
              Agentic Decisioning Harness
            </div>
            <div className="text-[11px] text-slate-500">
              Glass-Box Policy Funnel, Propensity &amp; NBA Arbitration Engine
            </div>
          </Link>

          <div className="flex items-center gap-2">
            <select
              id="template-switcher"
              aria-label="Active Context"
              value={activeTemplateId}
              onChange={(e) => handleContextChange(e.target.value)}
              className="h-8 max-w-[260px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-900 shadow-xs focus:border-indigo-600 focus:outline-none"
            >
              {templates.map((t) => (
                <option key={t.template_id} value={t.template_id}>
                  {t.name}
                  {t.is_system_default ? " (Default)" : ""}
                </option>
              ))}
              <option disabled>────────────────────────</option>
              <option value="__CREATE_NEW__">+ Create New Context...</option>
            </select>

            {activeTemplate && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                title="Open Context Settings & Propensity Strategy"
                aria-label="Open Context Settings"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 shadow-xs transition hover:border-indigo-500 hover:bg-slate-50 hover:text-indigo-600"
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Settings</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Command Rail Layout */}
      <div className="mx-auto grid max-w-[1600px] grid-cols-1 gap-5 px-5 py-5 lg:grid-cols-12">
        <aside className="lg:col-span-2">
          <div className="sticky top-18 rounded-xl border border-slate-200 bg-white p-3 shadow-xs">
            <div className="px-2.5 pb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Navigation
            </div>
            <nav aria-label="Primary Navigation" className="space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === "/"
                    ? pathname === "/"
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                      active
                        ? "bg-indigo-50 font-semibold text-indigo-700 ring-1 ring-indigo-200/70"
                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-indigo-600" : "text-slate-400"
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            {activeTemplate && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Active Scope
                </div>
                <div className="mt-1.5 space-y-1 px-2.5 text-[11px] text-slate-600">
                  <div className="flex justify-between">
                    <span>Issues / Groups</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {activeTemplate.issue_count} / {activeTemplate.group_count}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Enabled Gates</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {activeTemplate.enabled_gate_count}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Actions</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {activeTemplate.action_count}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Entities</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {activeTemplate.customer_count}
                    </span>
                  </div>
                  <div className="mt-2 rounded-md border border-indigo-100 bg-indigo-50/60 px-2 py-1 text-[10px] font-semibold text-indigo-700">
                    {activeTemplate.propensity_mode === "TELEMETRY_BAYESIAN_LLM"
                      ? "Bayesian + AI Propensity"
                      : activeTemplate.propensity_mode === "EXTERNAL_ML_WEBHOOK"
                      ? "External ML Webhook"
                      : "LLM Rubric Propensity"}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0 lg:col-span-10">{children}</main>
      </div>

      <TemplateWizardModal />
      <TemplateSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
