# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Verified Identity Gate**: Every cloud licence and sync operation requires `request.auth != null` and `request.auth.token.email_verified == true`. Unauthenticated callers and unverified emails are denied everywhere except the non-sensitive `/test/connection` health probe.
2. **Cryptographic Licence Proof to Join**: A user cannot add themselves to `/organizations/{organizationId}/members/{uid}` or access `/organizations/{organizationId}` unless they either own the org (bootstrapped atomically with `members/{uid}` via `existsAfter`) or supply `licenseProof` matching `organizations/{organizationId}.licenseKey`.
3. **Immutable Ownership & Identifiers**: `organizationId`, `ownerUid`, `licenseId`, `createdAt`, `registeredByUid`, and `uploadedByUid` are immutable after creation; all `createdAt` / `updatedAt` timestamps must equal `request.time`.
4. **Tiered Status Control**: Standard organisation members can push snapshots (`snapshotVersion`, `snapshotHash`, `chunkCount`, `updatedByUid`, `updatedByInstallationId`, `updatedAt`) and register/heartbeat their own machine seat, ONLY when the parent organisation `status == 'ACTIVE'`. Only the Org Owner or App Admin can change `status` (`SUSPENDED` / `REVOKED` / `ACTIVE`), `maxMachines`, `maxUsers`, or disable a machine seat. Once `REVOKED`, non-admin updates are locked.
5. **Chunked Snapshot Integrity (< 500 KB per doc)**: Snapshot chunks are append-only/create-only with deterministic IDs (`v{version}_{chunkIndex}`), `payloadChunk.size() <= 500000`, and `uploadedByUid == request.auth.uid`.
6. **Zero PII Exposure & Bounded List Queries**: No `email`, `phone`, or staff password hashes are stored in readable top-level docs (`snapshot_chunks` contains only chunked org payloads gated by `isOrgMember`, and `allow list` never executes `get()` or `exists()`).

## 2. The "Dirty Dozen" Adversarial Payloads
1. Unauthenticated read or write on `/organizations/ORG-1`. -> `PERMISSION_DENIED`
2. Unverified email (`email_verified: false`) attempting `create` on `/organizations/ORG-1`. -> `PERMISSION_DENIED`
3. Spoofed `ownerUid` (`ownerUid: 'someone-else'`) when creating `/organizations/ORG-2`. -> `PERMISSION_DENIED`
4. Forged backdated `createdAt` (`createdAt != request.time`) on `/organizations/ORG-3`. -> `PERMISSION_DENIED`
5. Shadow field (`isAdmin: true`) included on `/organizations/ORG-4` create/update. -> `PERMISSION_DENIED`
6. Non-member attempting to join `/organizations/ORG-1/members/attackerUid` with wrong `licenseProof`. -> `PERMISSION_DENIED`
7. Self-assigned `'OWNER'` role when joining an existing org via `/members/{attackerUid}`. -> `PERMISSION_DENIED`
8. Machine seat hijacking: member attempting to flip their disabled machine (`status: 'ACTIVE'`) or update another machine's seat. -> `PERMISSION_DENIED`
9. Pushed snapshot update when parent organisation is `SUSPENDED` or `REVOKED`. -> `PERMISSION_DENIED`
10. Over-sized `payloadChunk` (> 500,000 chars) attempting denial-of-wallet / 1MB overflow. -> `PERMISSION_DENIED`
11. Poisoned document ID (`org..bad/id` or > 128 chars) on `/organizations/{id}`. -> `PERMISSION_DENIED`
12. Blanket `list` query on `/organizations` or `/organizations/ORG-1/machines` by an outsider without `ownerUid == request.auth.uid`. -> `PERMISSION_DENIED`
