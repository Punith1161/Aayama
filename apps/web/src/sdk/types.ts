import type { ComponentType, ReactNode } from "react";

export type WorkspaceRole = "manager" | "editor" | "viewer" | "guest";
export type OrgRole = "owner" | "admin" | "member" | "guest";
export type ProjectRole = "owner" | "lead" | "contributor" | "viewer";

export interface ModuleManifest {
  key: string;
  version: string;
  name: string;
  category: "work" | "money" | "life" | "collaboration" | "system";
  description: string;
  icon: string;
  system: boolean;
  requires: string[];
  optional_with: string[];
  scopes: ("workspace" | "project")[];
  workspace_types: ("personal" | "organisation")[];
  recommended_for: ("personal" | "office" | "freelance" | "other")[];
  capabilities_provided: string[];
  nav: { label: string; path: string; icon?: string; order?: number }[];
  widgets: WidgetSpec[];
  permissions: string[];
}

export interface WidgetSpec {
  id: string;
  title: string;
  description: string;
  default_size: [number, number];
  min_size: [number, number];
  max_size: [number, number];
  capabilities_required: string[];
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
  type: "personal" | "organisation";
  org_id: string | null;
  org_slug: string | null;
  org_name: string | null;
  color: string;
  icon: string;
  description: string;
  archived_at: string | null;
  template: string | null;
  role: WorkspaceRole;
  modules: string[];
}

export interface UserInfo {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  timezone: string;
  currency: string;
}

export interface OrganisationInfo {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  role: OrgRole;
  member_count: number;
}

export interface Me {
  user: UserInfo;
  organisations: OrganisationInfo[];
  workspaces: WorkspaceInfo[];
  onboarding: { step: number; data: Record<string, unknown>; completed_at: string | null };
  needs_onboarding: boolean;
  invitations: { id: string; org_name: string; org_slug: string; role: OrgRole }[];
}

export interface PersonRef {
  id: string;
  display_name: string;
  avatar_url: string | null;
  email?: string;
  role?: string;
}

export interface Project {
  id: string;
  workspace_id: string;
  owner_id: string;
  name: string;
  slug: string;
  description: string;
  color: string;
  status: "planning" | "active" | "on_hold" | "completed" | "archived";
  start_date: string | null;
  target_date: string | null;
  client_id: string | null;
  budget_minor: number | null;
  budget_currency: string | null;
  my_role: ProjectRole | null;
  owner: PersonRef;
  member_count?: number;
  members_preview?: PersonRef[];
  progress?: { total: number; done: number; overdue: number; percent: number };
  created_at: string;
  updated_at: string;
}

/** Same shape the backend returns for links, search and pickers. */
export interface EntitySummary {
  type: string;
  id: string;
  workspace_id: string;
  workspace_slug?: string;
  project_id: string | null;
  title: string;
  subtitle: string;
  path: string;
  icon: string;
  status: string | null;
}

export interface ModulePageProps {
  workspace: WorkspaceInfo;
  /** URL segments after /w/[ws]/ — e.g. ["tasks", "board"]. */
  segments: string[];
  searchParams: URLSearchParams;
}

export interface WidgetProps {
  workspace: WorkspaceInfo;
  widgetId: string;
  size: { w: number; h: number };
}

export interface ProjectTabProps {
  workspace: WorkspaceInfo;
  project: Project;
}

export interface QuickCaptureContext {
  workspace: WorkspaceInfo;
  navigate: (href: string) => void;
}

export interface QuickCaptureProvider {
  id: string;
  label: string;
  /** 0..1 — how likely this text is meant for this provider (e.g. "₹500 lunch" → money). */
  match: (text: string) => number;
  /** Human-readable confirmation of what will be created (§20 phase 5: parser with confirmation). */
  preview: (text: string) => string;
  run: (text: string, ctx: QuickCaptureContext) => Promise<{ href?: string; message?: string }>;
}

/**
 * What modules/<key>/frontend/index.tsx default-exports. Everything is optional; the shell
 * renders only what a module provides. Never import another module's frontend directly.
 */
export interface FrontendModule {
  key: string;
  /** Pages keyed by the first URL segment declared in manifest `nav[].path`. */
  pages?: Record<string, ComponentType<ModulePageProps>>;
  /** Dashboard widgets keyed by widget id from the manifest. */
  widgets?: Record<string, ComponentType<WidgetProps>>;
  /** Tabs on project pages, at /w/[ws]/projects/[proj]/<key> (modules with scope "project"). */
  projectTabs?: { key: string; label: string; order?: number; Component: ComponentType<ProjectTabProps> }[];
  /** Section on the cross-workspace "My Day" page. */
  Today?: ComponentType<{ workspace: WorkspaceInfo }>;
  quickCapture?: QuickCaptureProvider[];
  /** Optional settings panel rendered on the Modules settings page. */
  Settings?: ComponentType<{ workspace: WorkspaceInfo; settings: Record<string, unknown>; onSave: (s: Record<string, unknown>) => Promise<void> }>;
}

export function defineModule(m: FrontendModule): FrontendModule {
  return m;
}

export type Children = { children?: ReactNode };
