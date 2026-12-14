import {
  ActionItem,
  CustomerHydratedResponse,
  CustomerListItem,
  DecisionLedger,
  ExecutionMode,
  GateCompletedEvent,
  GateStartedEvent,
  MockMLScoreResponse,
  PolicyGate,
  PropensityCompletedEvent,
  PropensityMode,
  PropensitySkippedEvent,
  PropensityStartedEvent,
  RequestedChannel,
  SnapshotReadyEvent,
  TaxonomyGroup,
  TaxonomyIssue,
  TemplateSummary,
  TemplateWizardPayload,
  TreatmentSchema,
} from "./types";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8000";

async function parseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") return data.detail;
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`;
}

// --- Templates ---

export async function fetchTemplates(): Promise<TemplateSummary[]> {
  const res = await fetch(`${API_BASE}/api/templates`, { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load templates"));
  return res.json();
}

export async function createTemplate(
  payload: TemplateWizardPayload
): Promise<TemplateSummary> {
  const res = await fetch(`${API_BASE}/api/templates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create template"));
  return res.json();
}

export async function updateTemplate(
  templateId: string,
  payload: {
    name?: string;
    description?: string;
    domain_glossary?: string;
    propensity_mode?: PropensityMode;
    propensity_config?: Record<string, unknown>;
    default_top_k?: number;
  }
): Promise<TemplateSummary> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to update template"));
  return res.json();
}

export async function deleteTemplate(templateId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete template"));
}

// --- Taxonomy: Issues & Groups ---

export async function fetchIssues(templateId: string): Promise<TaxonomyIssue[]> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/issues`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load issues"));
  return res.json();
}

export async function createIssue(
  templateId: string,
  payload: {
    issue_id?: string;
    name: string;
    description?: string;
    issue_lever?: number;
    is_active?: boolean;
  }
): Promise<TaxonomyIssue> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/issues`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create issue"));
  return res.json();
}

export async function updateIssue(
  templateId: string,
  issueId: string,
  payload: {
    name?: string;
    description?: string;
    issue_lever?: number;
    is_active?: boolean;
  }
): Promise<TaxonomyIssue> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/issues/${encodeURIComponent(issueId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to update issue"));
  return res.json();
}

export async function deleteIssue(
  templateId: string,
  issueId: string
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/issues/${encodeURIComponent(issueId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete issue"));
}

export async function fetchGroups(
  templateId: string,
  issueId?: string
): Promise<TaxonomyGroup[]> {
  const qs = issueId ? `?issue_id=${encodeURIComponent(issueId)}` : "";
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/groups${qs}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load groups"));
  return res.json();
}

export async function createGroup(
  templateId: string,
  payload: {
    group_id?: string;
    issue_id: string;
    name: string;
    description?: string;
    group_lever?: number;
    is_active?: boolean;
  }
): Promise<TaxonomyGroup> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/groups`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create group"));
  return res.json();
}

export async function updateGroup(
  templateId: string,
  groupId: string,
  payload: {
    issue_id?: string;
    name?: string;
    description?: string;
    group_lever?: number;
    is_active?: boolean;
  }
): Promise<TaxonomyGroup> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/groups/${encodeURIComponent(groupId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to update group"));
  return res.json();
}

export async function deleteGroup(
  templateId: string,
  groupId: string
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/groups/${encodeURIComponent(groupId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete group"));
}

// --- Mock ML Webhook Test ---

export async function testMockMLWebhook(
  webhookUrl: string,
  templateId: string
): Promise<MockMLScoreResponse> {
  const target = webhookUrl.trim() || `${API_BASE}/api/mock-ml/score`;
  const res = await fetch(target, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      template_id: templateId,
      customer_id: "PING_TEST",
      requested_channel: "WEB",
      hydrated_customer: {
        credit_score: 760,
        annual_income_inr: 1200000,
        dti_ratio_pct: 20.0,
        engagement_score: 80,
      },
      candidate_actions: [
        {
          action_id: "ACT_PING_SAMPLE",
          title: "Sample Offer",
          category: "Test",
          business_value: 250.0,
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(await parseError(res, "Webhook test failed"));
  return res.json();
}

// --- Policy Gates ---

export async function fetchGates(templateId: string): Promise<PolicyGate[]> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/gates`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load policy gates"));
  return res.json();
}

export async function createGate(
  templateId: string,
  payload: { gate_id?: string; label: string; description: string; enabled: boolean }
): Promise<PolicyGate> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/gates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create gate"));
  return res.json();
}

export async function updateGate(
  templateId: string,
  gateId: string,
  payload: { label?: string; description?: string; enabled?: boolean }
): Promise<PolicyGate> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/gates/${encodeURIComponent(gateId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to update gate"));
  return res.json();
}

export async function reorderGates(
  templateId: string,
  gateIds: string[]
): Promise<PolicyGate[]> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/gates/reorder`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gate_ids: gateIds }),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to reorder gates"));
  return res.json();
}

export async function deleteGate(
  templateId: string,
  gateId: string
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/gates/${encodeURIComponent(gateId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete gate"));
}

// --- Actions ---

export async function fetchActions(templateId: string): Promise<ActionItem[]> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/actions`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load actions"));
  return res.json();
}

export async function createAction(
  templateId: string,
  payload: {
    action_id: string;
    title: string;
    category: string;
    is_active: boolean;
    rules: Record<string, string>;
    issue_id?: string | null;
    group_id?: string | null;
    business_value?: number;
    action_lever?: number;
    treatments?: TreatmentSchema[];
  }
): Promise<ActionItem> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create action"));
  return res.json();
}

export async function updateAction(
  templateId: string,
  actionId: string,
  payload: {
    title?: string;
    category?: string;
    is_active?: boolean;
    rules?: Record<string, string>;
    issue_id?: string | null;
    group_id?: string | null;
    business_value?: number;
    action_lever?: number;
    treatments?: TreatmentSchema[];
  }
): Promise<ActionItem> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/actions/${encodeURIComponent(actionId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to update action"));
  return res.json();
}

export async function deleteAction(
  templateId: string,
  actionId: string
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/actions/${encodeURIComponent(actionId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete action"));
}

// --- Customers / Entities & Telemetry ---

export async function fetchCustomers(
  templateId: string
): Promise<CustomerListItem[]> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/customers`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to load entities"));
  return res.json();
}

export async function fetchCustomerHydrated(
  templateId: string,
  customerId: string
): Promise<CustomerHydratedResponse> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/customers/${encodeURIComponent(customerId)}`,
    { cache: "no-store" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to load entity"));
  return res.json();
}

export async function createCustomer(
  templateId: string,
  payload: {
    customer_id: string;
    full_name: string;
    profile: Record<string, unknown>;
  }
): Promise<CustomerListItem> {
  const res = await fetch(`${API_BASE}/api/templates/${templateId}/customers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res, "Failed to create entity"));
  return res.json();
}

export async function updateCustomer(
  templateId: string,
  customerId: string,
  payload: { full_name?: string; profile?: Record<string, unknown> }
): Promise<CustomerListItem> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/customers/${encodeURIComponent(customerId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to update entity"));
  return res.json();
}

export async function deleteCustomer(
  templateId: string,
  customerId: string
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/customers/${encodeURIComponent(customerId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to delete entity"));
}

export async function seedInteractions(
  templateId: string,
  customerId: string,
  payload: { action_id: string; impressions: number; clicks: number; days_ago: number }
): Promise<CustomerHydratedResponse> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/customers/${encodeURIComponent(customerId)}/interactions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to add telemetry"));
  return res.json();
}

export async function clearInteractions(
  templateId: string,
  customerId: string
): Promise<CustomerHydratedResponse> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/customers/${encodeURIComponent(customerId)}/interactions`,
    { method: "DELETE" }
  );
  if (!res.ok) throw new Error(await parseError(res, "Failed to clear telemetry"));
  return res.json();
}

// --- Decision Evaluation SSE Stream ---

export interface DecisionStreamHandlers {
  onSnapshotReady?: (data: SnapshotReadyEvent) => void;
  onGateStarted?: (data: GateStartedEvent) => void;
  onGateCompleted?: (data: GateCompletedEvent) => void;
  onPropensityStarted?: (data: PropensityStartedEvent) => void;
  onPropensityCompleted?: (data: PropensityCompletedEvent) => void;
  onPropensitySkipped?: (data: PropensitySkippedEvent) => void;
  onDecisionFinalized?: (data: DecisionLedger) => void;
  onError?: (message: string) => void;
}

export async function streamDecisionEvaluation(
  templateId: string,
  customerId: string,
  executionMode: ExecutionMode,
  handlers: DecisionStreamHandlers,
  options?: {
    channel?: RequestedChannel;
    topK?: number;
    signal?: AbortSignal;
  }
): Promise<void> {
  const res = await fetch(
    `${API_BASE}/api/templates/${templateId}/decisions/evaluate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        customer_id: customerId,
        execution_mode: executionMode,
        channel: options?.channel || "ALL",
        top_k: options?.topK,
      }),
      signal: options?.signal,
    }
  );

  if (!res.ok || !res.body) {
    throw new Error(await parseError(res, "Evaluation request failed"));
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const dispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    switch (eventName) {
      case "snapshot_ready":
        handlers.onSnapshotReady?.(parsed as SnapshotReadyEvent);
        break;
      case "gate_started":
        handlers.onGateStarted?.(parsed as GateStartedEvent);
        break;
      case "gate_completed":
        handlers.onGateCompleted?.(parsed as GateCompletedEvent);
        break;
      case "propensity_started":
        handlers.onPropensityStarted?.(parsed as PropensityStartedEvent);
        break;
      case "propensity_completed":
        handlers.onPropensityCompleted?.(parsed as PropensityCompletedEvent);
        break;
      case "propensity_skipped":
        handlers.onPropensitySkipped?.(parsed as PropensitySkippedEvent);
        break;
      case "decision_finalized":
        handlers.onDecisionFinalized?.(parsed as DecisionLedger);
        break;
      case "error":
        handlers.onError?.(
          (parsed as { message?: string }).message || "Unknown evaluation error"
        );
        break;
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || "";
    for (const block of blocks) {
      if (block.trim()) dispatchBlock(block);
    }
  }
  if (buffer.trim()) dispatchBlock(buffer);
}
