# Transport Company Job Workflow (APIs in Order)

This document lists the backend APIs used for the company-mediated freight workflow:

1. Shipper posts a job.
2. Transport company submits a bid price.
3. Shipper selects and approves the company.
4. Company places/assigns a driver.
5. Driver goes to loading place, loads goods, takes goods to destination, and delivers.
6. Company sends/submits a receipt for the completed job.
7. Shipper makes payment (income to company).

> Notes
> - Base URL example: `{{url}}` (e.g. `https://app.dynamicsroute.tech`).
> - Most endpoints require `Authorization: Bearer <token>` (JWT from login/OTP verification).
> - Role names below are the intended caller; actual authorization is enforced by middleware/services.
> - Endpoints are shown in business order. Some clients also poll/list endpoints between steps.

---

## 0. Authentication (all actors)

| Step | Actor | Method | Endpoint | Purpose |
|---|---|---|---|---|
| 0.1 | Shipper / Company admin / Driver | POST | `/api/user/loginUser` | Login with phone number; triggers OTP flow (or returns login response based on configured flow). |
| 0.2 | Shipper / Company admin / Driver | POST | `/api/user/verifyUserByOTP` | Verify OTP and receive auth token/session context. |
| 0.3 | Any logged-in user | POST | `/api/user/logout` | Logout current session. |
| 0.4 | Any logged-in user | POST | `/api/user/refresh` | Refresh token/session. |
| 0.5 | Any logged-in user | GET | `/api/user/sessions` | List active sessions. |

---

## 1. Shipper posts a job (shipment request)

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 1.1 | Shipper (or admin creating on behalf) | POST | `/api/shipperRequest/createRequest` | Create shipper request/batch. Key fields include `shipperRequestBatchUniqueId`, `originLocation`, `destination`, `vehicle.vehicleTypeUniqueId`, `numberOfVehicles`, `shippingDate`, `deliveryDate`, `shippingCost`, item details. For company bidding flow, request mode/batch settings are used by the bid flow. |
| 1.2 | Shipper | GET | `/api/user/getShipperRequest4allOrSingleUser` | View shipper's posted requests and current statuses. |
| 1.3 | Shipper | GET | `/api/shipperRequest/statusCounts` | Dashboard counts by journey/request status (preferred). |
| 1.4 | Shipper | GET | `/api/shipperRequest/verifyShipperStatus` | Deprecated alias for status counts; kept for backward compatibility. |
| 1.5 | Driver/Company (discovery) | GET | `/api/shippingRequest/getAllActiveRequests` | List active jobs (news feed / route-search capable with optional start/end coords). Used by drivers/company-side discovery depending on client. |
| 1.6 | Shipper | POST | `/api/shipperRequest/cancelShipperRequest/:userUniqueId` | Cancel shipper request(s) before completion (when allowed). |
| 1.7 | Shipper | POST | `/api/shipperRequest/cancelBatch/:shipperRequestBatchUniqueId` | Cancel a whole request batch. |

---

## 2. Company sees job and submits bid price

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 2.1 | Company admin/dispatcher | GET | `/api/company/bids` | List bids / available bid context (supports query filters). |
| 2.2 | Company admin/dispatcher | GET | `/api/company/bids/counts` | Bid tab counts (available/submitted/cancelled unseen etc.). |
| 2.3 | Company admin/dispatcher | POST | `/api/company/bids` | Submit bid for a shipper request batch. Key fields: `shipperRequestBatchUniqueId`, `companyUniqueId`, `proposedCostPerVehicle` (and/or total), optional `proposedShippingDate`, `proposedDeliveryDate`, `bidNotes`. Service validates company eligibility, active membership, no active ban, fleet/vehicle-type capacity, and batch bidability. |
| 2.4 | Company admin/dispatcher | PATCH | `/api/company/bids/:companyBidRequestUniqueId/status` | Update bid status (company/shipper/admin actions as authorized by service rules). |
| 2.5 | Company admin/dispatcher | PATCH | `/api/company/bids/:companyBidRequestUniqueId/markAsSeen` | Mark cancelled-bid notification as seen. |
| 2.6 | Company admin/dispatcher | DELETE | `/api/company/bids/:companyBidRequestUniqueId` | Delete/withdraw bid (when allowed). |

---

## 3. Shipper selects bid and approves company

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 3.1 | Shipper | GET | `/api/company/bids?shipperRequestBatchUniqueId=...` (or relevant query) | Review bids submitted for the batch/request. |
| 3.2 | Shipper (or authorized queue admin/staff in queue flow) | PATCH | `/api/company/bids/:companyBidRequestUniqueId/status` | Approve/select winning company bid by setting status to `accepted_by_shipper` (or reject with `rejected_by_shipper`). This is the company-selection/approval step. On acceptance, service locks/checks batch requests and prepares assignment flow; for company-target batches it creates/handles ShipperRequest slots as needed. |
| 3.3 | Shipper | GET | `/api/user/getShipperRequest4allOrSingleUser` | Confirm request/batch status after company approval. |
| 3.4 | Shipper | POST | `/api/shipper/acceptDriverOffer` | **Individual-driver offer acceptance** (non-company bid flow). Used when shipper accepts a specific driver offer (`shipperRequestUniqueId`, `driverRequestUniqueId`, `journeyDecisionUniqueId`). Not the same as company-bid approval, but part of the same platform. |

---

## 4. Company places/assigns driver to the approved job

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 4.1 | Company admin/dispatcher | GET | `/api/company/assignments/availability?companyUniqueId=...&vehicleTypeUniqueId=...` | Check which fleet drivers/vehicles are free/reserved/not assignable. |
| 4.2 | Company admin/dispatcher | POST | `/api/company/assignments` | Create one assignment (place driver on approved bid/slot). Key fields: `companyBidRequestUniqueId`, `driverUserUniqueId`, `vehicleUniqueId` (and optionally `shipperRequestUniqueId` depending on flow). Creates/links driver request/decision as needed and notifies driver. |
| 4.3 | Company admin/dispatcher | POST | `/api/company/assignments/bulk` | Bulk assign multiple drivers/vehicles to a batch. |
| 4.4 | Company admin/dispatcher | POST | `/api/company/assignments/auto` | Auto-assign available drivers for an accepted bid (`companyBidRequestUniqueId`). |
| 4.5 | Driver | GET | `/api/company/assignments` | Driver/company views assignments (filtered by role/query). Driver sees own assignment(s). |
| 4.6 | Driver | PATCH | `/api/company/assignments/:assignmentUniqueId/status` | Driver confirms/responds to assignment status (accept/reject etc., per allowed status transitions). |
| 4.7 | Company admin/dispatcher | GET | `/api/company/assignments/driver-exit` | View driver exits/rejections/cancellations. |
| 4.8 | Company admin/dispatcher | PATCH | `/api/company/assignments/:assignmentUniqueId/driver-exit-seen` | Mark one driver-exit notification as seen. |
| 4.9 | Company admin/dispatcher | PATCH | `/api/company/assignments/driver-exit-seen/all` | Mark all driver-exit notifications as seen. |
| 4.10 | Company admin/dispatcher | POST | `/api/company/assignments/:assignmentUniqueId/replace` | Replace assigned driver/vehicle on a live assignment. |
| 4.11 | Company admin/dispatcher | DELETE | `/api/company/assignments/:assignmentUniqueId` | Recall/cancel assignment (terminalizes live assignment as needed). |

---

## 5. Driver executes trip (loading to delivery)

This is the driver journey lifecycle. The exact client may call these in sequence.

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 5.1 | Driver | GET | `/api/driver/verifyDriverJourneyStatus` | Check current driver journey/request status before taking next action. |
| 5.2 | Driver | POST | `/api/driver/acceptShipperRequest` | Driver accepts a shipper request (direct/dispatch flow). |
| 5.3 | Driver | POST | `/api/driver/goToLoadingPlace` | Driver marks en route to loading place. |
| 5.4 | Driver | POST | `/api/driver/startLoading` | Driver marks loading started at loading place. |
| 5.5 | Driver | POST | `/api/driver/loadCompleted` | Driver marks goods loaded; loading completed. |
| 5.6 | Driver | POST | `/api/driver/startJourney` | Driver starts trip to destination (journey started). |
| 5.7 | Driver | POST | `/api/driver/sendUpdatedLocation` | Send live GPS/location updates during trip. |
| 5.8 | Driver/System | POST | `/api/journeyRoutePoints` | Store route points for journey tracking (optional/audit/tracking support). |
| 5.9 | Driver | GET | `/api/journeyRoutePoints?journeyUniqueId=...` | Read journey route points. |
| 5.10 | Driver | POST | `/api/driver/completeJourney` | Driver marks journey/delivery completed. |
| 5.11 | Driver/Shipper | GET | `/api/user/getOngoingJourney` | View ongoing journey details. |
| 5.12 | Driver/Shipper | GET | `/api/journey/:journeyUniqueId` | Get journey details by journey ID. |

### Driver-side cancellation/no-answer/status endpoints (exception handling)

| Step | Actor | Method | Endpoint | Purpose |
|---|---|---|---|---|
| 5.E1 | Driver | POST | `/api/driver/cancelDriverRequest` | Driver cancels own request/participation. |
| 5.E2 | Shipper/System | POST | `/api/shipper/noAnswerFromDriver` | Mark no answer from driver. |
| 5.E3 | Driver | GET | `/api/driver/getCancellationNotifications` | Get cancellation notifications. |
| 5.E4 | Driver | POST | `/api/driver/markNegativeStatusAsSeen` | Mark negative status notifications as seen. |

---

## 6. Delivery confirmation / proof of delivery (POD)

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 6.1 | Driver | POST | `/api/deliveryConfirmations` | Create delivery confirmation (multipart). Supports photos, optional `shipperSignature`, delivery metadata. |
| 6.2 | Driver | POST | `/api/deliveryConfirmations/deliveryEvidence` | Preferred POD/evidence submission endpoint (multipart `photos`, `journeyUniqueId`, notes/GPS/quantity/condition). Auto-confirms evidence submission flow as implemented. |
| 6.3 | Driver | POST | `/api/deliveryConfirmations/receipt` | Backward-compatible alias for delivery evidence submission. |
| 6.4 | Receiver/Shipper flow | POST | `/api/deliveryConfirmations/:deliveryConfirmationUniqueId/request-sign-otp` | Request OTP for receiver signature (Tier A flow). |
| 6.5 | Driver/Shipper/Admin | GET | `/api/deliveryConfirmations` | List delivery confirmations (filters/pagination). |
| 6.6 | Driver/Admin | PUT | `/api/deliveryConfirmations/:deliveryConfirmationUniqueId` | Update delivery confirmation (photos/signature/fields). |
| 6.7 | Admin/Driver (authorized) | GET | `/api/deliveryConfirmations/:deliveryConfirmationUniqueId/verify-hash` | Verify stored confirmation hash integrity. |
| 6.8 | Admin/authorized | DELETE | `/api/deliveryConfirmations/:deliveryConfirmationUniqueId` | Delete delivery confirmation. |

---

## 7. Company sends receipt for completed job

Receipts are transport-company receipts (JobRecite) generated after delivery/completion evidence.

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 7.1 | Company finance/admin (authorized) | POST | `/api/transportCompany/receipts/generate` | Generate receipt for completed journey/job. Request includes journey/receipt payload required by schema (e.g. journey reference, amounts/details as required). On success, backend attempts EIMS submission after commit and returns fiscal status info when available. |
| 7.2 | Company finance/admin | GET | `/api/transportCompany/receipts` | List receipts. |
| 7.3 | Company finance/admin | GET | `/api/transportCompany/receipts/:jobReciteUniqueId` | Get receipt details. |
| 7.4 | Company finance/admin | GET | `/api/transportCompany/receipts/:jobReciteUniqueId/download` | Download receipt PDF/file representation. |
| 7.5 | Company finance/admin | POST | `/api/transportCompany/receipts/:jobReciteUniqueId/submit-eims` | Manually (re)submit receipt to EIMS fiscal system. |
| 7.6 | Company finance/admin | GET | `/api/transportCompany/receipts/:jobReciteUniqueId/events` | View receipt fiscal/EIMS events. |
| 7.7 | System admin | POST | `/api/transportCompany/receipts/:jobReciteUniqueId/void` | Void receipt (admin-only). |

---

## 8. Shipper makes payment (company income)

The platform has finance/payment endpoints. The current codebase includes generic payments and company finance records; journey payment module is marked as not used in journey completion flow.

| Step | Actor | Method | Endpoint | Purpose / Key payload |
|---|---|---|---|---|
| 8.1 | Finance user/admin (authorized) | POST | `/api/finance/payments` | Create payment record. Used for payment capture/recording. |
| 8.2 | Finance user/admin | GET | `/api/finance/payments` | List payments. |
| 8.3 | Finance user/admin | GET | `/api/finance/payments/:id` | Get payment by ID. |
| 8.4 | Finance user/admin | GET | `/api/finance/payments/:userUniqueId/:fromDate/:toDate` | Get payments by user/date range. |
| 8.5 | Finance user/admin | PUT | `/api/finance/payments/:id` | Update payment. |
| 8.6 | Finance user/admin | DELETE | `/api/finance/payments/:id` | Delete payment (soft/controlled by service). |
| 8.7 | Company/admin finance (company account) | POST | `/api/finance/company/:companyUniqueId/userDeposit` | Record company deposit (company-side finance inflow). |
| 8.8 | Company/admin finance | GET | `/api/finance/company/:companyUniqueId/userDeposit` | List company deposits. |
| 8.9 | Company/admin finance | GET | `/api/finance/company/:companyUniqueId/userBalance` | View company balance. |
| 8.10 | Company/admin finance | GET | `/api/finance/company/:companyUniqueId/accountStatus` | View company account/subscription/finance status. |
| 8.11 | Finance (future/legacy module) | POST | `/api/finance/journeyPayments` | Journey payment record endpoint exists, but module is currently marked unused in journey completion; commission currently derives from `JourneyDecisions.shippingCostByDriver`. |

> Payment note (important): for this codebase, "shipper makes payment" should be mapped to the business settlement process used by your deployment. The generic payment API is `/api/finance/payments`; company income/balance visibility is under `/api/finance/company/:companyUniqueId/...`. If you need a single shipper-to-company settlement endpoint tied directly to a receipt/journey, confirm the intended finance flow because `JourneyPayments` is present but marked unused.

---

## 9. Status/monitoring APIs (useful across the whole flow)

| Actor | Method | Endpoint | Purpose |
|---|---|---|---|
| Shipper | GET | `/api/shipperRequest/getCancellationNotifications` | Shipper cancellation notifications. |
| Shipper | POST | `/api/shipperRequest/markCancellationAsSeen` | Mark shipper cancellation notification as seen. |
| Shipper | POST | `/api/shipperRequest/markJourneyCompletionAsSeen` | Mark journey completion notification as seen. |
| Driver | GET | `/api/user/getDriverRequest` | Driver request/journey status list. |
| Driver | GET | `/api/driver/getCancellationNotifications` | Driver cancellation notifications. |
| Company | GET | `/api/company/assignments/counts?companyUniqueId=...` | Assignment counts/dashboard. |
| Admin/Company/User | GET | `/api/user/getJourneyDecision4AllOrSingleUser` | Journey decision records (who accepted what, prices/decision linkage). |
| Admin/Company/User | GET | `/api/journey` | List journeys (filtered). |
| Admin/Company/User | GET | `/api/journey/pod-status` | Journey POD status view. |

---

## Minimal "happy path" sequence (company workflow)

```text
Shipper
  POST /api/user/loginUser
  POST /api/user/verifyUserByOTP
  POST /api/shipperRequest/createRequest

Company
  POST /api/user/loginUser
  POST /api/user/verifyUserByOTP
  GET  /api/company/bids
  POST /api/company/bids

Shipper
  PATCH /api/company/bids/:companyBidRequestUniqueId/status   (accepted_by_shipper)

Company
  GET  /api/company/assignments/availability?companyUniqueId=...
  POST /api/company/assignments

Driver
  POST /api/user/loginUser
  POST /api/user/verifyUserByOTP
  PATCH /api/company/assignments/:assignmentUniqueId/status   (accept/confirm per flow)
  POST /api/driver/goToLoadingPlace
  POST /api/driver/startLoading
  POST /api/driver/loadCompleted
  POST /api/driver/startJourney
  POST /api/driver/sendUpdatedLocation   (repeat as needed)
  POST /api/driver/completeJourney
  POST /api/deliveryConfirmations/deliveryEvidence

Company
  POST /api/transportCompany/receipts/generate
  GET  /api/transportCompany/receipts/:jobReciteUniqueId

Shipper/Finance
  POST /api/finance/payments
  GET  /api/finance/company/:companyUniqueId/userBalance
```

---

## Source files (for reference)

- `Routes/index.js` (route mounting)
- `Routes/ShipperRequest.routes.js`
- `Routes/company/CompanyBid.routes.js`
- `Routes/company/CompanyAssignment.routes.js`
- `Routes/DriverRequest.routes.js`
- `Routes/DeliveryConfirmation.routes.js`
- `Routes/Receipts.routes.js`
- `Routes/finance/Payments.routes.js`
- `Routes/finance/CompanyFinance.routes.js`
- `Routes/EndPoints/*.endpoints.js`
- `Services/CompanyBid/bidCreate.service.js`
- `Services/CompanyBid/bidUpdate.service.js`
- `Services/CompanyAssignment/assignmentCreate.service.js`
- `Services/ShipperRequest/actionAccept.service.js`
