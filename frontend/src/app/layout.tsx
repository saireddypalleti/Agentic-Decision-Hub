import type { Metadata } from "next";
import "./globals.css";
import { WorkspaceProvider } from "@/lib/workspace-context";
import { AppShell } from "@/components/AppShell";

export const metadata: Metadata = {
  title: "Agentic Decisioning Harness — AI Proposition & Policy Rule Engine",
  description:
    "Domain-agnostic, configurable Agentic Decisioning Harness for AI proposition evaluation and policy rule funnels.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <WorkspaceProvider>
          <AppShell>{children}</AppShell>
        </WorkspaceProvider>
      </body>
    </html>
  );
}
