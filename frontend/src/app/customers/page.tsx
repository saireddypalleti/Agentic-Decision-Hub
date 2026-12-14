"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Code2,
  Plus,
  Save,
  Trash2,
  Users,
} from "lucide-react";
import {
  ActionItem,
  CustomerHydratedResponse,
  CustomerListItem,
} from "@/lib/types";
import {
  clearInteractions,
  createCustomer,
  deleteCustomer,
  fetchActions,
  fetchCustomerHydrated,
  fetchCustomers,
  seedInteractions,
  updateCustomer,
} from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";
import {
  AttrRow,
  AttributeBuilder,
  attrRowsToProfile,
  profileToAttrRows,
} from "@/components/AttributeBuilder";

export default function CustomersPage() {
  const { activeTemplateId, activeTemplate, refreshTemplates } = useWorkspace();

  const [customers, setCustomers] = useState<CustomerListItem[]>([]);
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [hydrated, setHydrated] = useState<CustomerHydratedResponse | null>(
    null
  );
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  // Profile editor state
  const [entityIdInput, setEntityIdInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [attrRows, setAttrRows] = useState<AttrRow[]>([]);
  const [jsonMode, setJsonMode] = useState(false);
  const [rawJsonText, setRawJsonText] = useState("{}");

  // Telemetry simulator state
  const [simActionId, setSimActionId] = useState("");
  const [simImpressions, setSimImpressions] = useState(3);
  const [simClicks, setSimClicks] = useState(0);
  const [simDaysAgo, setSimDaysAgo] = useState(2);

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!activeTemplateId) return;
    try {
      const [custList, actList] = await Promise.all([
        fetchCustomers(activeTemplateId),
        fetchActions(activeTemplateId),
      ]);
      setCustomers(custList);
      setActions(actList);
      if (actList.length > 0 && !simActionId) {
        setSimActionId(actList[0].action_id);
      }
      if (custList.length > 0) {
        setSelectedId((prev) =>
          custList.some((c) => c.customer_id === prev)
            ? prev
            : custList[0].customer_id
        );
        setIsCreatingNew(false);
      } else {
        setSelectedId("");
        setIsCreatingNew(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load entities");
    }
  }, [activeTemplateId, simActionId]);

  useEffect(() => {
    setCustomers([]);
    setSelectedId("");
    setHydrated(null);
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (
      !activeTemplateId ||
      !selectedId ||
      isCreatingNew ||
      !customers.some((c) => c.customer_id === selectedId)
    ) {
      setHydrated(null);
      return;
    }
    fetchCustomerHydrated(activeTemplateId, selectedId)
      .then((data) => {
        setHydrated(data);
        setEntityIdInput(data.customer_id);
        setNameInput(data.full_name);
        setAttrRows(profileToAttrRows(data.profile));
        setRawJsonText(JSON.stringify(data.profile, null, 2));
      })
      .catch((err) =>
        setError(err instanceof Error ? err.message : "Failed to load entity")
      );
  }, [activeTemplateId, selectedId, customers, isCreatingNew]);

  const startCreateNew = () => {
    setIsCreatingNew(true);
    setEntityIdInput(`ENT_${customers.length + 101}`);
    setNameInput("");
    const starter: AttrRow[] = [
      { id: "new_1", key: "account_status", type: "string", value: "Active" },
      { id: "new_2", key: "risk_flag", type: "boolean", value: "false" },
    ];
    setAttrRows(starter);
    setRawJsonText(JSON.stringify(attrRowsToProfile(starter), null, 2));
    setNotice(null);
    setError(null);
  };

  const toggleJsonMode = () => {
    if (!jsonMode) {
      setRawJsonText(JSON.stringify(attrRowsToProfile(attrRows), null, 2));
      setJsonMode(true);
    } else {
      try {
        const parsed = JSON.parse(rawJsonText);
        setAttrRows(profileToAttrRows(parsed));
        setJsonMode(false);
        setError(null);
      } catch {
        setError("Invalid JSON — please fix syntax before switching back.");
      }
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      let profileObj: Record<string, unknown>;
      if (jsonMode) {
        profileObj = JSON.parse(rawJsonText);
      } else {
        profileObj = attrRowsToProfile(attrRows);
      }

      if (isCreatingNew) {
        const created = await createCustomer(activeTemplateId, {
          customer_id: entityIdInput.trim(),
          full_name: nameInput.trim(),
          profile: profileObj,
        });
        setCustomers((prev) => [...prev, created]);
        setSelectedId(created.customer_id);
        setIsCreatingNew(false);
        await refreshTemplates(activeTemplateId);
        setNotice(`Created entity ${created.customer_id}.`);
      } else if (selectedId) {
        const updated = await updateCustomer(activeTemplateId, selectedId, {
          full_name: nameInput.trim(),
          profile: profileObj,
        });
        setCustomers((prev) =>
          prev.map((c) => (c.customer_id === updated.customer_id ? updated : c))
        );
        const fresh = await fetchCustomerHydrated(activeTemplateId, selectedId);
        setHydrated(fresh);
        setNotice(`Saved profile for ${updated.customer_id}.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save entity");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (customerId: string) => {
    if (!window.confirm(`Delete entity "${customerId}"?`)) return;
    try {
      await deleteCustomer(activeTemplateId, customerId);
      const remaining = customers.filter((c) => c.customer_id !== customerId);
      setCustomers(remaining);
      setSelectedId(remaining[0]?.customer_id || "");
      if (remaining.length === 0) startCreateNew();
      await refreshTemplates(activeTemplateId);
      setNotice(`Deleted entity ${customerId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete entity");
    }
  };

  const handleAddTelemetry = async () => {
    if (!selectedId || !simActionId) return;
    try {
      const fresh = await seedInteractions(activeTemplateId, selectedId, {
        action_id: simActionId,
        impressions: simImpressions,
        clicks: simClicks,
        days_ago: simDaysAgo,
      });
      setHydrated(fresh);
      setNotice(`Logged ${simImpressions} impressions / ${simClicks} clicks for ${simActionId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to log telemetry");
    }
  };

  const handleClearTelemetry = async () => {
    if (!selectedId) return;
    try {
      const fresh = await clearInteractions(activeTemplateId, selectedId);
      setHydrated(fresh);
      setNotice(`Cleared 30-day interaction telemetry for ${selectedId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear telemetry");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <Users className="h-5 w-5 text-slate-700" />
            Customers / Entities &amp; Telemetry — {activeTemplate?.name}
          </h1>
          <p className="text-xs text-slate-500">
            Configure entity profiles with any custom attributes and simulate 30-day interaction history.
          </p>
        </div>
        <button
          type="button"
          onClick={startCreateNew}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800"
        >
          <Plus className="h-4 w-4" />
          New Entity
        </button>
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
        {/* Entity List */}
        <div className="space-y-2 lg:col-span-4">
          {customers.map((c) => {
            const active = !isCreatingNew && c.customer_id === selectedId;
            const attrCount = Object.keys(c.profile || {}).length;
            return (
              <div
                key={c.customer_id}
                onClick={() => {
                  setIsCreatingNew(false);
                  setSelectedId(c.customer_id);
                  setNotice(null);
                  setError(null);
                }}
                className={`cursor-pointer rounded-xl border p-3.5 transition ${
                  active
                    ? "border-slate-900 bg-white ring-2 ring-slate-900/10"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold text-slate-500">
                    {c.customer_id}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                    {attrCount} attrs
                  </span>
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900">
                  {c.full_name}
                </div>
              </div>
            );
          })}
        </div>

        {/* Entity Editor + Telemetry Simulator */}
        <div className="space-y-5 lg:col-span-8">
          <form
            onSubmit={handleSave}
            className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h2 className="text-sm font-semibold text-slate-900">
                {isCreatingNew
                  ? "Create New Entity / Customer"
                  : `Edit Entity: ${selectedId}`}
              </h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleJsonMode}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  {jsonMode ? "Visual Builder" : "Raw JSON"}
                </button>
                {!isCreatingNew && selectedId && (
                  <button
                    type="button"
                    onClick={() => handleDelete(selectedId)}
                    className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </button>
                )}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Entity / Customer ID *
                </label>
                <input
                  type="text"
                  required
                  disabled={!isCreatingNew}
                  value={entityIdInput}
                  onChange={(e) => setEntityIdInput(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 font-mono text-xs disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Display Name *
                </label>
                <input
                  type="text"
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="e.g. Alex Rivera"
                  className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
            </div>

            <div className="mt-5">
              {jsonMode ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Profile JSON
                  </label>
                  <textarea
                    rows={10}
                    value={rawJsonText}
                    onChange={(e) => setRawJsonText(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-slate-950 p-3 font-mono text-xs text-emerald-300 focus:outline-none"
                  />
                </div>
              ) : (
                <AttributeBuilder rows={attrRows} onChange={setAttrRows} />
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-slate-900 px-5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {isCreatingNew ? "Create Entity" : "Save Entity Profile"}
              </button>
            </div>
          </form>

          {/* 30-Day Telemetry Simulator */}
          {!isCreatingNew && hydrated && (
            <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                    <Activity className="h-4 w-4 text-slate-600" />
                    30-Day Interaction Telemetry Simulator
                  </h3>
                  <p className="text-xs text-slate-500">
                    Log test impressions and clicks to test Contact Policy fatigue caps.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleClearTelemetry}
                  className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-600"
                >
                  Clear All Logs
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Action
                  </label>
                  <select
                    value={simActionId}
                    onChange={(e) => setSimActionId(e.target.value)}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs"
                  >
                    {actions.map((a) => (
                      <option key={a.action_id} value={a.action_id}>
                        {a.action_id}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Impressions
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={simImpressions}
                    onChange={(e) => setSimImpressions(Number(e.target.value))}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2 text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Clicks
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={simClicks}
                    onChange={(e) => setSimClicks(Number(e.target.value))}
                    className="mt-1 h-8 w-full rounded-md border border-slate-300 px-2 text-xs"
                  />
                </div>
                <div className="sm:col-span-3 flex items-end">
                  <button
                    type="button"
                    onClick={handleAddTelemetry}
                    className="h-8 w-full rounded-md bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    + Log Events
                  </button>
                </div>
              </div>

              <div className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50 px-3">
                {Object.entries(hydrated.interaction_summary_30d).map(
                  ([aid, stats]) => (
                    <div
                      key={aid}
                      className="flex items-center justify-between py-2 text-xs"
                    >
                      <span className="font-mono text-[11px] font-medium text-slate-700">
                        {aid}
                      </span>
                      <span className="tabular-nums text-slate-600">
                        {stats.impressions_30d} imp / {stats.clicks_30d} clk (
                        {stats.days_since_last_impression !== null
                          ? `${stats.days_since_last_impression}d ago`
                          : "never"}
                        )
                      </span>
                    </div>
                  )
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
