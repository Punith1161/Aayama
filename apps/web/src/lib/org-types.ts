/** Response shapes of /organisations/* (core/services/organisations.py). */
import type { OrgRole } from "@/sdk/types";

export interface OrgDetail {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  owner_id: string;
  role: OrgRole;
  member_count: number;
  created_at: string;
  workspaces?: { id: string; name: string; slug: string; color: string; icon: string; description: string; archived_at: string | null; role: string | null }[];
  redirected?: boolean;
}

export interface OrgMember {
  user_id: string;
  role: OrgRole;
  joined_at: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
}

export interface JoinCode {
  id: string;
  org_id: string;
  code_hint: string;
  default_role: Exclude<OrgRole, "owner">;
  default_workspace_ids: string[];
  requires_approval: boolean;
  max_uses: number | null;
  use_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** Present only in the create/rotate response — shown once. */
  code?: string;
}

export interface JoinRequest {
  id: string;
  user_id: string;
  status: "pending";
  created_at: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  default_role: string | null;
  default_workspace_ids: string[] | null;
}

export interface OrgInvitation {
  id: string;
  email: string;
  role: OrgRole;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  data: Record<string, unknown> | null;
  created_at: string;
}

export interface JoinPreview {
  organisation: { id: string; name: string; slug: string; logo_url: string | null; member_count: number };
  role: OrgRole;
  workspaces: { id: string; name: string; slug: string }[];
  requires_approval: boolean;
  already_member: boolean;
}

export interface JoinResult {
  status: "joined" | "pending";
  role?: OrgRole;
  organisation: { id: string; name: string; slug: string };
}

export interface CreatedOrg extends OrgDetail {
  join_code?: JoinCode & { code: string };
}

export type JoinCodeStatus = "active" | "revoked" | "expired" | "used up";

export function joinCodeStatus(c: JoinCode, now = Date.now()): JoinCodeStatus {
  if (c.revoked_at) return "revoked";
  if (c.expires_at && new Date(c.expires_at).getTime() <= now) return "expired";
  if (c.max_uses != null && c.use_count >= c.max_uses) return "used up";
  return "active";
}

export const canManageOrg = (role: OrgRole | null | undefined) => role === "owner" || role === "admin";
