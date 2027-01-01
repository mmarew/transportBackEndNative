# Temporal durable workflow: EIMS fiscal receipt submission

## What Temporal does

When a step fails, Temporal retries it. When the process crashes, the workflow resumes from the last saved step instead of starting over. Temporal calls this durable execution, and it is open source (MIT).

## The process

**EIMS fiscal receipt submission** — a company receipt (`JobRecite`) is registered with the
Ministry of Revenue EIMS e-invoice API.

The existing implementation is `submitReceiptToEims` in
`Services/Receipts/eimsSubmission.service.js`. It reads a receipt, builds the register-invoice
payload, posts it to EIMS with a signed request, and verifies the issued invoice. Step 4 and
step 5 call the EIMS service over HTTP, so they can fail for reasons outside this application
(timeouts, TLS resets, EIMS downtime).

## Activities (real, existing functions)

| # | Activity (temporal/activities.mjs) | Real function in the app | Retryable failure |
|---|------------------------------------|--------------------------|-------------------|
| 1 | `loadReceipt({ jobReciteUniqueId, actor })` | `getReceipt` in `Services/Receipts/receipt.service.js` | MySQL connection loss or deadlock while reading `JobRecite` |
| 2 | `loadTaxProfile()` | `getPlatformTaxProfile` in `Services/Receipts/taxProfile.service.js` | MySQL connection loss while reading `PlatformTaxProfile` |
| 3 | `buildInvoicePayload({ receipt, taxProfile, counters })` | `buildRegisterInvoicePayload` in `Services/EIMS/payload.service.js` | None in normal use; kept as an activity so the workflow stays deterministic |
| 4 | `submitInvoiceToEims({ payload })` | `postSigned` + `eimsPath("register")` in `Services/EIMS/client.service.js` / `Services/EIMS/payload.service.js` | Network timeout, EIMS 5xx, token refresh race — the retried step |
| 5 | `verifyInvoice({ irn, actorUserUniqueId })` | `verifyReceiptInEims` in `Services/Receipts/eimsSubmission.service.js` | Network timeout or EIMS 5xx while verifying the IRN |

Activity 4 returns only the fields the workflow needs (`status`, `irn`, `rrn`, `documentNumber`,
`skipped`). Signed bodies, headers and the customer payload stay out of Temporal history.

## Files

| File | Purpose |
|------|---------|
| `temporal/activities.mjs` | Wraps the five real functions above as activities. No app code changes. |
| `temporal/workflows.mjs` | `eimsReceiptWorkflow`. Calls the activities through `proxyActivities` with a retry policy (`initialInterval: 1 second`, `backoffCoefficient: 2`, `maximumAttempts: 5`, `startToCloseTimeout: 2 minutes`). Imports only `@temporalio/workflow`. |
| `temporal/worker.mjs` | Connects with `NativeConnection.connect` and `Worker.create` on task queue `eims-receipt` (override with `TEMPORAL_TASK_QUEUE`). Loads the real activities. |
| `temporal/starter.mjs` | Creates a `Client` and starts `eimsReceiptWorkflow`, then waits for the result. |
| `temporal/server.mjs` | Local Temporal dev server on port 7233 with the Web UI on http://localhost:8233. History stays in memory. For development only. |
| `temporal/check.mjs` | Isolated test on a local Temporal server with stand-in activities. No database, no EIMS call. |

## Developer commands

Start three terminals in the project root.

1. Local Temporal server and Web UI:

   ```bash
   npm run temporal:server
   ```

   Web UI: http://localhost:8233

2. Worker (loads the real activities, so it needs the same environment as `App.js`):

   ```bash
   npm run temporal:worker
   ```

3. Starter. It needs a real `jobReciteUniqueId` and an actor that may see the receipt's company:

   ```bash
   TEMPORAL_ACTOR_USER_ID=<userUniqueId> TEMPORAL_ACTOR_ROLE_ID=<roleId> npm run temporal:start -- <jobReciteUniqueId>
   ```

Run the isolated retry test (no real service calls):

```bash
npm run temporal:test
```

The test starts its own local Temporal server, fails the EIMS submit activity on the first
attempt, and asserts that the workflow completes after exactly two attempts.

## What the starter does for real

`temporal:start` is not a dry run. On the worker it runs the real `getReceipt`,
`getPlatformTaxProfile`, `buildRegisterInvoicePayload`, `postSigned` and
`verifyReceiptInEims` functions against the configured database and the EIMS API (when
`EIMS_ENABLED=true` and `EIMS_ALLOW_SUBMIT=true`). The EIMS register call submits a real
invoice. Use it only with a receipt you intend to submit.

## Retries and idempotency

- A retry can repeat a step. The starter sets `workflowId: eims-receipt-<jobReciteUniqueId>`,
  so a second start for the same receipt is rejected while the first run exists.
- Step 1 reads the receipt, and the workflow skips EIMS when the receipt is already `issued`
  with an IRN (same check as `isAlreadyIssued` in `eimsSubmission.service.js`).
- Activity input and results are saved in workflow history. The starter passes only
  `{ userUniqueId, roleId }` as the actor, so tokens and password hashes stay out of history.
  The invoice payload sent to EIMS (buyer details, amounts) is saved as activity input.
- `getPreviousIrn()` in `eimsSubmission.service.js` is not exported, so the workflow uses
  `receipt.serviceSnapshot.previousIrn` for the invoice chain reference. The in-process
  `submitReceiptToEims` still writes the `JobRecite` fiscal columns; this workflow calls the
  exported steps and returns the result.

## Scope

The application code is unchanged. No existing route, controller or service imports the
workflow. `temporal/` is plain JavaScript (`.mjs`) and the only edits outside it are the new
scripts and `@temporalio/*` packages in `package.json` and `package-lock.json`.

Learn to write your own workflow with Temporal's TypeScript tutorials: https://learn.temporal.io/getting_started/typescript/
