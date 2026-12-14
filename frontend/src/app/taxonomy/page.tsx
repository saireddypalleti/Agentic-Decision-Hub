"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  FolderTree,
  Layers,
  Plus,
  Sliders,
  Trash2,
} from "lucide-react";
import { TaxonomyGroup, TaxonomyIssue } from "@/lib/types";
import {
  createGroup,
  createIssue,
  deleteGroup,
  deleteIssue,
  fetchGroups,
  fetchIssues,
  updateGroup,
  updateIssue,
} from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

export default function TaxonomyPage() {
  const { activeTemplateId, activeTemplate, refreshTemplates } = useWorkspace();

  const [issues, setIssues] = useState<TaxonomyIssue[]>([]);
  const [groups, setGroups] = useState<TaxonomyGroup[]>([]);
  const [loading, setLoading] = useState(false);

  // New Issue form
  const [newIssueName, setNewIssueName] = useState("");
  const [newIssueDesc, setNewIssueDesc] = useState("");
  const [newIssueLever, setNewIssueLever] = useState(1.0);

  // New Group form (per issue)
  const [addingGroupForIssue, setAddingGroupForIssue] = useState<string | null>(
    null
  );
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [newGroupLever, setNewGroupLever] = useState(1.0);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTaxonomy = useCallback(async () => {
    if (!activeTemplateId) return;
    setLoading(true);
    try {
      const [issList, grpList] = await Promise.all([
        fetchIssues(activeTemplateId),
        fetchGroups(activeTemplateId),
      ]);
      setIssues(issList);
      setGroups(grpList);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load taxonomy");
    } finally {
      setLoading(false);
    }
  }, [activeTemplateId]);

  useEffect(() => {
    loadTaxonomy();
  }, [loadTaxonomy]);

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIssueName.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const created = await createIssue(activeTemplateId, {
        name: newIssueName.trim(),
        description: newIssueDesc.trim(),
        issue_lever: newIssueLever,
      });
      setIssues((prev) => [...prev, created]);
      setNewIssueName("");
      setNewIssueDesc("");
      setNewIssueLever(1.0);
      await refreshTemplates(activeTemplateId);
      setNotice(`Created Issue "${created.name}" (${created.issue_lever.toFixed(2)}x).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create issue");
    }
  };

  const handleIssueLeverCommit = async (issueId: string, lever: number) => {
    setError(null);
    try {
      const updated = await updateIssue(activeTemplateId, issueId, {
        issue_lever: lever,
      });
      setIssues((prev) =>
        prev.map((i) => (i.issue_id === issueId ? updated : i))
      );
      setNotice(
        `Updated "${updated.name}" lever to ${updated.issue_lever.toFixed(2)}x.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update issue lever");
    }
  };

  const handleDeleteIssue = async (issue: TaxonomyIssue) => {
    if (
      !window.confirm(
        `Delete Issue "${issue.name}" and its child groups? Linked actions will be unassigned.`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await deleteIssue(activeTemplateId, issue.issue_id);
      setIssues((prev) => prev.filter((i) => i.issue_id !== issue.issue_id));
      setGroups((prev) => prev.filter((g) => g.issue_id !== issue.issue_id));
      await refreshTemplates(activeTemplateId);
      setNotice(`Deleted Issue "${issue.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete issue");
    }
  };

  const handleCreateGroup = async (issueId: string) => {
    if (!newGroupName.trim()) return;
    setError(null);
    setNotice(null);
    try {
      const created = await createGroup(activeTemplateId, {
        issue_id: issueId,
        name: newGroupName.trim(),
        description: newGroupDesc.trim(),
        group_lever: newGroupLever,
      });
      setGroups((prev) => [...prev, created]);
      setAddingGroupForIssue(null);
      setNewGroupName("");
      setNewGroupDesc("");
      setNewGroupLever(1.0);
      await refreshTemplates(activeTemplateId);
      setNotice(`Created Group "${created.name}" (${created.group_lever.toFixed(2)}x).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create group");
    }
  };

  const handleGroupLeverCommit = async (groupId: string, lever: number) => {
    setError(null);
    try {
      const updated = await updateGroup(activeTemplateId, groupId, {
        group_lever: lever,
      });
      setGroups((prev) =>
        prev.map((g) => (g.group_id === groupId ? updated : g))
      );
      setNotice(
        `Updated "${updated.name}" group lever to ${updated.group_lever.toFixed(2)}x.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update group lever");
    }
  };

  const handleDeleteGroup = async (group: TaxonomyGroup) => {
    if (
      !window.confirm(
        `Delete Group "${group.name}"? Linked actions will be unassigned from this group.`
      )
    ) {
      return;
    }
    setError(null);
    try {
      await deleteGroup(activeTemplateId, group.group_id);
      setGroups((prev) => prev.filter((g) => g.group_id !== group.group_id));
      await refreshTemplates(activeTemplateId);
      setNotice(`Deleted Group "${group.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete group");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
            <FolderTree className="h-5 w-5 text-indigo-600" />
            Action Taxonomy &amp; Hierarchical Levers — {activeTemplate?.name}
          </h1>
          <p className="text-xs text-slate-500">
            Organize propositions into{" "}
            <strong className="text-slate-700">Issue ▸ Group ▸ Action ▸ Treatment</strong>.
            Arbitration multiplies{" "}
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">
              L_eff = L_issue × L_group × L_action
            </code>{" "}
            deterministically.
          </p>
        </div>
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

      {/* Create New Issue Card */}
      <form
        onSubmit={handleCreateIssue}
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
          <Plus className="h-3.5 w-3.5 text-indigo-600" />
          Add Business Issue (Level 1)
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-700">
              Issue Name *
            </label>
            <input
              type="text"
              required
              value={newIssueName}
              onChange={(e) => setNewIssueName(e.target.value)}
              placeholder="e.g. Retention"
              className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="block text-[11px] font-semibold text-slate-700">
              Description
            </label>
            <input
              type="text"
              value={newIssueDesc}
              onChange={(e) => setNewIssueDesc(e.target.value)}
              placeholder="Strategic intent of this business issue..."
              className="mt-1 h-9 w-full rounded-lg border border-slate-300 px-3 text-xs"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
              <span>Issue Lever</span>
              <span className="font-mono text-indigo-700">
                {newIssueLever.toFixed(2)}x
              </span>
            </label>
            <input
              type="range"
              min="0.2"
              max="3.0"
              step="0.05"
              value={newIssueLever}
              onChange={(e) => setNewIssueLever(parseFloat(e.target.value))}
              className="mt-2.5 w-full accent-indigo-600"
            />
          </div>
          <div className="flex items-end sm:col-span-2">
            <button
              type="submit"
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Issue
            </button>
          </div>
        </div>
      </form>

      {/* Issue -> Group Hierarchy Cards */}
      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
          Loading taxonomy hierarchy...
        </div>
      ) : issues.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
          No Business Issues configured yet. Add your first Issue above to start organizing Groups and Actions.
        </div>
      ) : (
        <div className="space-y-4">
          {issues.map((issue) => {
            const childGroups = groups.filter(
              (g) => g.issue_id === issue.issue_id
            );
            return (
              <section
                key={issue.issue_id}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
              >
                {/* Issue Header */}
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-slate-50/80 px-5 py-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-[10px] font-bold text-indigo-700">
                        {issue.issue_id}
                      </span>
                      <h2 className="text-sm font-bold text-slate-900">
                        {issue.name}
                      </h2>
                      <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                        {childGroups.length} groups · {issue.action_count} actions
                      </span>
                    </div>
                    {issue.description && (
                      <p className="mt-0.5 text-xs text-slate-500">
                        {issue.description}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    {/* Issue Lever Slider */}
                    <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5">
                      <Sliders className="h-3.5 w-3.5 text-indigo-600" />
                      <span className="text-[11px] font-semibold text-slate-600">
                        Issue Lever
                      </span>
                      <input
                        type="range"
                        aria-label={`${issue.name} Issue Lever`}
                        min="0.2"
                        max="3.0"
                        step="0.05"
                        value={issue.issue_lever}
                        onChange={(e) => {
                          const val = parseFloat(e.target.value);
                          setIssues((prev) =>
                            prev.map((i) =>
                              i.issue_id === issue.issue_id
                                ? { ...i, issue_lever: val }
                                : i
                            )
                          );
                        }}
                        onMouseUp={(e) =>
                          handleIssueLeverCommit(
                            issue.issue_id,
                            parseFloat((e.target as HTMLInputElement).value)
                          )
                        }
                        onTouchEnd={(e) =>
                          handleIssueLeverCommit(
                            issue.issue_id,
                            parseFloat((e.target as HTMLInputElement).value)
                          )
                        }
                        onKeyUp={(e) =>
                          handleIssueLeverCommit(
                            issue.issue_id,
                            parseFloat((e.target as HTMLInputElement).value)
                          )
                        }
                        className="w-28 accent-indigo-600"
                      />
                      <span className="w-11 text-right font-mono text-xs font-bold text-indigo-700 tabular-nums">
                        {issue.issue_lever.toFixed(2)}x
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setAddingGroupForIssue(
                          addingGroupForIssue === issue.issue_id
                            ? null
                            : issue.issue_id
                        );
                        setNewGroupName("");
                        setNewGroupDesc("");
                        setNewGroupLever(1.0);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:border-indigo-500 hover:text-indigo-700"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Group
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteIssue(issue)}
                      title="Delete Issue"
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Inline Add Group Form */}
                {addingGroupForIssue === issue.issue_id && (
                  <div className="border-b border-indigo-100 bg-indigo-50/40 px-5 py-3.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                      <input
                        type="text"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        placeholder="Group Name (e.g. Auto Loans)"
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs sm:col-span-3"
                      />
                      <input
                        type="text"
                        value={newGroupDesc}
                        onChange={(e) => setNewGroupDesc(e.target.value)}
                        placeholder="Group description..."
                        className="h-8 rounded-lg border border-slate-300 bg-white px-2.5 text-xs sm:col-span-4"
                      />
                      <div className="flex items-center gap-2 sm:col-span-3">
                        <span className="text-[11px] font-medium text-slate-600">
                          Lever:
                        </span>
                        <input
                          type="range"
                          min="0.2"
                          max="3.0"
                          step="0.05"
                          value={newGroupLever}
                          onChange={(e) =>
                            setNewGroupLever(parseFloat(e.target.value))
                          }
                          className="flex-1 accent-indigo-600"
                        />
                        <span className="font-mono text-xs font-bold text-indigo-700">
                          {newGroupLever.toFixed(2)}x
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCreateGroup(issue.issue_id)}
                        className="h-8 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white hover:bg-indigo-700 sm:col-span-2"
                      >
                        Save Group
                      </button>
                    </div>
                  </div>
                )}

                {/* Child Groups List */}
                <div className="divide-y divide-slate-100 px-5 py-2">
                  {childGroups.length === 0 ? (
                    <div className="py-4 text-center text-xs text-slate-400">
                      No Groups under this Issue yet. Click &quot;+ Add Group&quot; above.
                    </div>
                  ) : (
                    childGroups.map((group) => {
                      const combined = issue.issue_lever * group.group_lever;
                      return (
                        <div
                          key={group.group_id}
                          className="flex flex-wrap items-center justify-between gap-4 py-3"
                        >
                          <div className="flex items-start gap-2.5">
                            <Layers className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[10px] font-semibold text-slate-500">
                                  {group.group_id}
                                </span>
                                <span className="text-xs font-semibold text-slate-900">
                                  {group.name}
                                </span>
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                  {group.action_count} actions
                                </span>
                              </div>
                              {group.description && (
                                <p className="text-[11px] text-slate-500">
                                  {group.description}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-3">
                            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1">
                              <span className="text-[11px] font-medium text-slate-600">
                                Group Lever
                              </span>
                              <input
                                type="range"
                                aria-label={`${group.name} Group Lever`}
                                min="0.2"
                                max="3.0"
                                step="0.05"
                                value={group.group_lever}
                                onChange={(e) => {
                                  const val = parseFloat(e.target.value);
                                  setGroups((prev) =>
                                    prev.map((g) =>
                                      g.group_id === group.group_id
                                        ? { ...g, group_lever: val }
                                        : g
                                    )
                                  );
                                }}
                                onMouseUp={(e) =>
                                  handleGroupLeverCommit(
                                    group.group_id,
                                    parseFloat((e.target as HTMLInputElement).value)
                                  )
                                }
                                onTouchEnd={(e) =>
                                  handleGroupLeverCommit(
                                    group.group_id,
                                    parseFloat((e.target as HTMLInputElement).value)
                                  )
                                }
                                onKeyUp={(e) =>
                                  handleGroupLeverCommit(
                                    group.group_id,
                                    parseFloat((e.target as HTMLInputElement).value)
                                  )
                                }
                                className="w-24 accent-indigo-600"
                              />
                              <span className="w-10 text-right font-mono text-xs font-semibold text-slate-800 tabular-nums">
                                {group.group_lever.toFixed(2)}x
                              </span>
                            </div>

                            <span
                              title="Combined Issue × Group Multiplier"
                              className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 font-mono text-[11px] font-bold text-emerald-800 tabular-nums"
                            >
                              {combined.toFixed(2)}x net
                            </span>

                            <button
                              type="button"
                              onClick={() => handleDeleteGroup(group)}
                              title="Delete Group"
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
