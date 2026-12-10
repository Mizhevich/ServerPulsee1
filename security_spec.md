# Security Specification: ServerTrace Accounts & Sync

## 1. Data Invariants
1. A user document `/users/{userId}` can only be created or modified by the authenticated, email-verified user whose `request.auth.uid == userId`, with `uid == userId` and server timestamp `request.time`.
2. PII (`email`, `telegramLinkToken`) is isolated in `/users/{userId}/private/info` and is never readable by any other user.
3. Subcollections (`watchlist`, `lookups`, `savedServers`) enforce the Master Gate (`exists(/databases/$(database)/documents/users/$(userId))`), owner UID match (`ownerId == request.auth.uid`), strict key whitelists (`hasAll` + `hasOnly`), `isValidId()` regex validation on document IDs, and immutable `createdAt`/`ownerId`.
4. All `list` operations explicitly enforce `resource.data.ownerId == request.auth.uid` (no blanket signed-in reads).

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated read**: `GET /users/uid1` with `auth = null` -> `PERMISSION_DENIED`.
2. **Cross-user profile write**: `CREATE /users/uid2` authenticated as `uid1` -> `PERMISSION_DENIED`.
3. **Unverified email write**: `CREATE /users/uid1` with `email_verified = false` -> `PERMISSION_DENIED`.
4. **Ghost field injection**: `CREATE /users/uid1` with `{ ..., isAdmin: true }` -> `PERMISSION_DENIED` (`hasOnly` check).
5. **Private PII cross-read**: `GET /users/uid2/private/info` authenticated as `uid1` -> `PERMISSION_DENIED`.
6. **Watchlist orphan write**: `CREATE /users/uid1/watchlist/w1` when `/users/uid1` does not exist -> `PERMISSION_DENIED` (Master Gate).
7. **OwnerId spoofing**: `CREATE /users/uid1/watchlist/w1` with `ownerId: "uid2"` -> `PERMISSION_DENIED`.
8. **Invalid document ID**: `CREATE /users/uid1/watchlist/bad$id` -> `PERMISSION_DENIED` (`isValidId`).
9. **Client timestamp forgery**: `CREATE /users/uid1/lookups/l1` with `createdAt` != `request.time` -> `PERMISSION_DENIED`.
10. **Immutable field mutation**: `UPDATE /users/uid1/watchlist/w1` changing `createdAt` or `ownerId` -> `PERMISSION_DENIED`.
11. **Oversized string poisoning**: `CREATE /users/uid1/watchlist/w1` with 500-char `query` -> `PERMISSION_DENIED` (`size() <= 200`).
12. **Blanket list scraping**: `LIST /users/uid2/watchlist` authenticated as `uid1` -> `PERMISSION_DENIED`.
