/**
 * Phase 0 Dirty Dozen Security Test Matrix for NEXUS Firestore Rules.
 * Verifies every adversarial payload violates at least one enforced rule invariant.
 */

export interface DirtyPayloadCase {
  id: string;
  collection: string;
  operation: "create" | "update" | "get" | "list" | "delete";
  payload: Record<string, unknown>;
  expectedOutcome: "PERMISSION_DENIED";
  ruleGuard: string;
}

export const DIRTY_DOZEN_CASES: DirtyPayloadCase[] = [
  {
    id: "DD-01-unauthenticated-write",
    collection: "/autoBuilds/build_1",
    operation: "create",
    payload: { ownerId: "anon", goal: "test" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "isSignedIn() && isVerifiedUser()",
  },
  {
    id: "DD-02-owner-spoofing",
    collection: "/autoBuilds/build_2",
    operation: "create",
    payload: { ownerId: "other_user_uid", goal: "spoof" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "incoming().ownerId == request.auth.uid",
  },
  {
    id: "DD-03-unverified-email",
    collection: "/workspaces/ws_1",
    operation: "create",
    payload: { ownerId: "user_1", name: "ws" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "request.auth.token.email_verified == true",
  },
  {
    id: "DD-04-shadow-ghost-field",
    collection: "/users/user_1",
    operation: "create",
    payload: { uid: "user_1", role: "admin", isAdmin: true },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "data.keys().hasOnly([...])",
  },
  {
    id: "DD-05-oversized-doc-id",
    collection: `/autoBuilds/${"a".repeat(1500)}`,
    operation: "create",
    payload: { ownerId: "user_1" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "isValidId(buildId)",
  },
  {
    id: "DD-06-forged-timestamp",
    collection: "/autoBuilds/build_6",
    operation: "create",
    payload: { ownerId: "user_1", createdAt: "2020-01-01T00:00:00Z" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "incoming().createdAt == request.time",
  },
  {
    id: "DD-07-immutable-owner-update",
    collection: "/apiConnectors/conn_1",
    operation: "update",
    payload: { ownerId: "attacker_uid" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "incoming().ownerId == existing().ownerId",
  },
  {
    id: "DD-08-terminal-state-mutation",
    collection: "/autoBuilds/build_done",
    operation: "update",
    payload: { status: "needs_review", testsPassed: false },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "existing().status != 'completed'",
  },
  {
    id: "DD-09-orphaned-subcollection-file",
    collection: "/workspaces/foreign_ws/files/file_1",
    operation: "create",
    payload: { ownerId: "attacker_uid", workspaceId: "foreign_ws" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "Master Gate get(/workspaces/$(workspaceId)).data.ownerId == request.auth.uid",
  },
  {
    id: "DD-10-blanket-list-scraping",
    collection: "/autoBuilds",
    operation: "list",
    payload: {},
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "resource.data.ownerId == request.auth.uid",
  },
  {
    id: "DD-11-unbounded-array",
    collection: "/autoBuilds/build_arr",
    operation: "create",
    payload: { installedNpmPackages: Array(25).fill("pkg") },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "data.installedNpmPackages.size() <= 20",
  },
  {
    id: "DD-12-insecure-connector-url",
    collection: "/apiConnectors/conn_http",
    operation: "create",
    payload: { baseUrl: "http://127.0.0.1:8080" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "data.baseUrl.matches('^https://.*')",
  },
  {
    id: "DD-13-agent-token-reactivation",
    collection: "/agentTokens/tok_revoked",
    operation: "update",
    payload: { status: "active" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "existing().status == 'active' && incoming().status == 'revoked'",
  },
  {
    id: "DD-14-agent-token-raw-secret-field",
    collection: "/agentTokens/tok_new",
    operation: "create",
    payload: { ownerId: "user_1", rawSecret: "nxs_live_leak" },
    expectedOutcome: "PERMISSION_DENIED",
    ruleGuard: "data.keys().hasOnly([...])",
  },
];
