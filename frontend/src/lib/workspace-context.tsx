"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { TemplateSummary } from "./types";
import { fetchTemplates } from "./api";

interface WorkspaceContextValue {
  templates: TemplateSummary[];
  activeTemplateId: string;
  activeTemplate: TemplateSummary | null;
  setActiveTemplateId: (id: string) => void;
  refreshTemplates: (selectId?: string) => Promise<void>;
  isLoadingTemplates: boolean;
  openWizard: () => void;
  wizardOpen: boolean;
  closeWizard: () => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const STORAGE_KEY = "nba_active_template_id";

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [activeTemplateId, setActiveTemplateIdState] = useState<string>("");
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);

  const setActiveTemplateId = useCallback((id: string) => {
    setActiveTemplateIdState(id);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, id);
    }
  }, []);

  const refreshTemplates = useCallback(
    async (selectId?: string) => {
      try {
        const list = await fetchTemplates();
        setTemplates(list);
        if (selectId && list.some((t) => t.template_id === selectId)) {
          setActiveTemplateId(selectId);
        } else {
          setActiveTemplateIdState((prev) => {
            if (prev && list.some((t) => t.template_id === prev)) return prev;
            const stored =
              typeof window !== "undefined"
                ? window.localStorage.getItem(STORAGE_KEY)
                : null;
            if (stored && list.some((t) => t.template_id === stored)) {
              return stored;
            }
            const defaultTpl =
              list.find((t) => t.is_system_default) || list[0];
            return defaultTpl ? defaultTpl.template_id : "";
          });
        }
      } catch (err) {
        console.error("Failed to fetch templates:", err);
      } finally {
        setIsLoadingTemplates(false);
      }
    },
    [setActiveTemplateId]
  );

  useEffect(() => {
    refreshTemplates();
  }, [refreshTemplates]);

  const activeTemplate =
    templates.find((t) => t.template_id === activeTemplateId) || null;

  return (
    <WorkspaceContext.Provider
      value={{
        templates,
        activeTemplateId,
        activeTemplate,
        setActiveTemplateId,
        refreshTemplates,
        isLoadingTemplates,
        openWizard: () => setWizardOpen(true),
        wizardOpen,
        closeWizard: () => setWizardOpen(false),
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider");
  }
  return ctx;
}
