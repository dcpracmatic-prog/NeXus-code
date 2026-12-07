# NEXUS Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. Every document (`autoBuilds`, `workspaces`, `workspaces/{id}/files`, `apiConnectors`, `agentTokens`) belongs strictly to a single verified `ownerId == request.auth.uid`.
2. PII (`email`) is isolated in `/users/{userId}/private/info` and readable/writable only by `request.auth.uid == userId` (or verified admin).
3. Subcollection documents under `/workspaces/{workspaceId}/files/{fileId}` enforce Master Gate validation against the parent `/workspaces/{workspaceId}` document (`ownerId == request.auth.uid` and `workspaceId` match).
4. Once an `AutoBuildRecord` reaches terminal `status == 'completed'`, non-admin clients cannot mutate its code or verification state.
5. `agentTokens` stores only SHA-256 `tokenHash` and redacted `tokenPrefix`; once `status == 'revoked'`, non-admin clients cannot reactivate the token.
6. `createdAt` and `updatedAt` are strictly enforced against server `request.time`.

## 2. Dirty Dozen Adversarial Payloads
1. Unauthenticated read or write on `/autoBuilds/{id}` or `/agentTokens/{id}` -> DENIED.
2. Identity spoofing (`ownerId: "victim_uid"` while signed in as attacker) -> DENIED.
3. Unverified email write (`email_verified: false`) -> DENIED.
4. Ghost/shadow field injection (`isVerified: true` or `role: "admin"` or raw `secretToken`) -> DENIED by `hasOnly`.
5. Oversized ID poisoning (`1.5KB` document ID) -> DENIED by `isValidId`.
6. Client-forged `createdAt` or `updatedAt` timestamp -> DENIED by `== request.time`.
7. Mutating immutable `ownerId` or `createdAt` on update -> DENIED.
8. Updating a terminal `status == 'completed'` AutoBuild record or reactivating a `revoked` `agentTokens` doc as non-admin -> DENIED.
9. Orphaned workspace file write pointing to nonexistent or someone else's `workspaceId` -> DENIED by Master Gate `get()`.
10. Blanket `list` query by user attempting to read another user's `autoBuilds`, `apiConnectors`, or `agentTokens` -> DENIED by `resource.data.ownerId == request.auth.uid`.
11. Unbounded array injection (`installedNpmPackages` with > 20 items or non-string item) -> DENIED.
12. `http://` insecure `baseUrl` or embedded credential in `apiConnectors` -> DENIED by `https://` pattern check.
