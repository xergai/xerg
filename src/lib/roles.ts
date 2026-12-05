/**
 * Who can do what in a workspace. Our API routes and the app check `can()`; Better Auth's
 * organization plugin (invites, role changes, removing people) gets its roles from it too
 * (`authRoles` in src/lib/auth.ts), so both enforce the same rules.
 * Owners, admins and members are paid seats; viewers are free.
 */

export const ROLES = ["viewer", "member", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (s: unknown): s is Role => typeof s === "string" && (ROLES as readonly string[]).includes(s);

export const ROLE_LABEL: Record<Role, string> = { viewer: "Viewer", member: "Member", admin: "Admin", owner: "Owner" };

const LEVEL: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** The least role each action needs. */
const NEEDS = {
  view: "viewer", // the graph, history, search, a node's details
  ask: "member",
  mcp: "member", // make and revoke your own coding-agent keys
  map: "member", // scan repos, save the graph
  refresh: "member", // refresh a connected service
  connect: "admin", // connect and disconnect services and GitHub
  setup: "admin", // choose what setup scans (repos, source files, unused services) and run it again
  people: "admin", // invite, remove, change roles
  revokeKeys: "admin", // revoke anyone's coding-agent key
  clearGraph: "admin",
  plan: "admin", // see the plan, seats and next invoice
  billing: "owner", // upgrade, manage billing, keep one member
  deleteWorkspace: "owner",
  makeOwner: "owner",
} as const satisfies Record<string, Role>;

export type Action = keyof typeof NEEDS;

export const can = (role: Role, action: Action): boolean => LEVEL[role] >= LEVEL[NEEDS[action]];

/** Roles someone with `role` may give others (when inviting or changing roles). */
export const assignable = (role: Role): Role[] =>
  can(role, "people") ? ROLES.filter((r) => r !== "owner" || can(role, "makeOwner")) : [];

/** Paid seats: everyone but viewers. */
export const isSeat = (role: Role): boolean => role !== "viewer";
