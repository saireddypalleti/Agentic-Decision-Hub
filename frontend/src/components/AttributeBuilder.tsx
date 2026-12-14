"use client";

import React from "react";
import { Plus, Trash2 } from "lucide-react";

export type AttrType = "string" | "number" | "boolean" | "list" | "null";

export interface AttrRow {
  id: string;
  key: string;
  type: AttrType;
  value: string;
}

export function profileToAttrRows(profile: Record<string, unknown>): AttrRow[] {
  return Object.entries(profile).map(([key, val], idx) => {
    if (val === null || val === undefined) {
      return { id: `attr_${idx}_${key}`, key, type: "null", value: "" };
    }
    if (typeof val === "boolean") {
      return {
        id: `attr_${idx}_${key}`,
        key,
        type: "boolean",
        value: val ? "true" : "false",
      };
    }
    if (typeof val === "number") {
      return {
        id: `attr_${idx}_${key}`,
        key,
        type: "number",
        value: String(val),
      };
    }
    if (Array.isArray(val)) {
      return {
        id: `attr_${idx}_${key}`,
        key,
        type: "list",
        value: val.map(String).join(", "),
      };
    }
    return {
      id: `attr_${idx}_${key}`,
      key,
      type: "string",
      value: String(val),
    };
  });
}

export function attrRowsToProfile(rows: AttrRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (!k) continue;
    switch (row.type) {
      case "null":
        out[k] = null;
        break;
      case "boolean":
        out[k] = row.value === "true";
        break;
      case "number": {
        const n = Number(row.value);
        out[k] = Number.isNaN(n) ? 0 : n;
        break;
      }
      case "list":
        out[k] = row.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      default:
        out[k] = row.value;
    }
  }
  return out;
}

interface AttributeBuilderProps {
  rows: AttrRow[];
  onChange: (rows: AttrRow[]) => void;
}

export function AttributeBuilder({ rows, onChange }: AttributeBuilderProps) {
  const addRow = () => {
    onChange([
      ...rows,
      {
        id: `attr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        key: "",
        type: "string",
        value: "",
      },
    ]);
  };

  const updateRow = (id: string, patch: Partial<AttrRow>) => {
    onChange(
      rows.map((r) => {
        if (r.id !== id) return r;
        const next = { ...r, ...patch };
        if (patch.type === "boolean" && next.value !== "true" && next.value !== "false") {
          next.value = "false";
        }
        if (patch.type === "null") {
          next.value = "";
        }
        return next;
      })
    );
  };

  const removeRow = (id: string) => {
    onChange(rows.filter((r) => r.id !== id));
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-700">
          Entity Attributes (Key-Value Builder)
        </span>
        <button
          type="button"
          onClick={addRow}
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Attribute
        </button>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
          No attributes yet. Click &quot;Add Attribute&quot; to define fields (e.g.{" "}
          <code className="font-mono">tier</code>,{" "}
          <code className="font-mono">score</code>,{" "}
          <code className="font-mono">active_items</code>).
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <div
              key={row.id}
              className="grid grid-cols-12 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2"
            >
              <input
                type="text"
                placeholder="attribute_name"
                value={row.key}
                onChange={(e) => updateRow(row.id, { key: e.target.value })}
                className="col-span-4 h-8 rounded-md border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <select
                value={row.type}
                onChange={(e) =>
                  updateRow(row.id, { type: e.target.value as AttrType })
                }
                className="col-span-3 h-8 rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-slate-900 focus:outline-none"
              >
                <option value="string">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Boolean</option>
                <option value="list">Tag List</option>
                <option value="null">Null (Missing)</option>
              </select>

              <div className="col-span-4">
                {row.type === "null" ? (
                  <div className="flex h-8 items-center rounded-md border border-amber-200 bg-amber-50 px-2.5 font-mono text-xs font-semibold text-amber-800">
                    null (fail-closed)
                  </div>
                ) : row.type === "boolean" ? (
                  <select
                    value={row.value}
                    onChange={(e) => updateRow(row.id, { value: e.target.value })}
                    className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="false">false</option>
                    <option value="true">true</option>
                  </select>
                ) : (
                  <input
                    type={row.type === "number" ? "number" : "text"}
                    placeholder={
                      row.type === "list" ? "Item_A, Item_B" : "Value"
                    }
                    value={row.value}
                    onChange={(e) => updateRow(row.id, { value: e.target.value })}
                    className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                )}
              </div>

              <div className="col-span-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => removeRow(row.id)}
                  aria-label="Remove attribute"
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
