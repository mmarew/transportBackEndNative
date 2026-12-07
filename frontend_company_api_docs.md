# Corporate Freight & Company Management API Guide

This comprehensive API documentation is designed for Frontend Developers integrating the corporate freight bidding layout. It outlines the complete CRUD (Create, Read, Update, Delete) operations across all company modules: **Companies, Roles, Memberships, Fleet (Vehicles), Bids, and Assignments**.

> [!IMPORTANT]
> **Authentication:** All requests MUST include the header `Authorization: Bearer <jwt_error>`.
> **Pagination & Filtering:** Most `GET` endpoints support `?page=1&limit=10` along with specific ID filters.
> **Standard Response Format**:
>
> ```json
> {
>   "message": "success",
>   "data": { ... }, // Object or Array
>   "pagination": { "currentPage": 1, "totalPages": 5, "totalItems": 45, "hasNext": true } // Included on GET endpoints
> }
> ```

---

## 1. Transport Company Management (`/api/company/companies`)

Allows admins to manage the actual transporting company entities.

### Create Company

- **Method**: `POST` | **Endpoint**: `/api/company/companies`
- **Payload**:
  ```json
  {
    "companyName": "Ethio Freight Logistics",
    "companyRegistrationNumber": "ET-12345",
    "companyPhone": "+251911234567",
    "companyEmail": "contact@ethiofreight.com",
    "companyAddress": "Addis Ababa"
  }
  ```

### Get All / Search Companies

- **Method**: `GET` | **Endpoint**: `/api/company/companies`
- **Query Params**: `?page=1&limit=10&companyName=Ethio&approvalStatus=approved`
- Each company includes a `companyStatusCurrent` object (stable status ID, name, reason, version, and change time), or `null` if it has no current status record.
- For approved companies with status ID `3` (no active subscription or balance), this GET also attempts the one-time free company trial grant and refreshes the returned current status.

### Update Company

- **Method**: `PATCH` | **Endpoint**: `/api/company/companies/:companyUniqueId`
- **Payload**: Any combination of the fields used in Create (e.g. `{"companyPhone": "+2519000000"}`).

### Delete Company

- **Method**: `DELETE` | **Endpoint**: `/api/company/companies/:companyUniqueId`

---

## Company Status Catalog (`/api/admin/companyStatuses`)

Admin-only endpoints for managing company status definitions. Built-in status
IDs are fixed and cannot be renamed or deleted:

| ID | Status |
| --- | --- |
| 1 | Active |
| 2 | Banned or suspended |
| 3 | No subscription or balance |
| 4 | Required documents not attached |
| 5 | Pending admin approval or document review |
| 6 | Required documents rejected |
| 7 | Required documents expired |

Existing databases must run `npm run db:migrate` to remap the status catalog,
current status, and history rows to these stable IDs.

- **GET** `/api/admin/companyStatuses?page=1&limit=10&search=active`
- **POST** `/api/admin/companyStatuses` with `{"statusName":"review","statusDescription":"Under review"}`
- **PUT** `/api/admin/companyStatuses/:statusUniqueId` to update a definition
- **DELETE** `/api/admin/companyStatuses/:statusUniqueId` to soft-delete an unused definition

### Current Company Status

The current status is derived from approval, bans, required documents,
subscriptions, and balance.
These admin-only endpoints read the current record/history or explicitly
recalculate it; they do not allow manually forcing a company active.

- **GET** `/api/admin/companyStatusCurrent?page=1&limit=10&statusName=active`
- **GET** `/api/admin/companyStatusCurrent/:companyUniqueId`
- **GET** `/api/admin/companyStatusCurrent/:companyUniqueId/history`
- **POST** `/api/admin/companyStatusCurrent/:companyUniqueId/refresh`

---

## 2. Company Roles (`/api/company/roles`)

Customizable RBAC (Role Based Access Control) internal to the company (e.g. Dispatcher, Viewer).

### Create Role

- **Method**: `POST` | **Endpoint**: `/api/company/roles`
- **Payload**:
  ```json
  {
    "companyRoleName": "Senior Dispatcher",
    "companyRoleDescription": "Can bid and assign drivers."
  }
  ```

### Get Roles

- **Method**: `GET` | **Endpoint**: `/api/company/roles`
- **Query Params**: `?companyRoleUniqueId=UUID`

### Update Role

- **Method**: `PUT` | **Endpoint**: `/api/company/roles/:companyRoleUniqueId`
- **Payload**: Same fields as Create.

### Delete Role

- **Method**: `DELETE` | **Endpoint**: `/api/company/roles/:companyRoleUniqueId`

---

## 3. Memberships (Drivers & Staff) (`/api/company/memberships`)

Linking users (Drivers, Dispatchers) under a specific company envelope.

### Assign Member (Driver/Staff) to Company

- **Method**: `POST` | **Endpoint**: `/api/company/memberships/:userUniqueId`
- **Payload**:
  ```json
  {
    "companyUniqueId": "UUID_OF_COMPANY",
    "companyRoleUniqueId": "UUID_OF_ROLE" // Optional
  }
  ```

### View Members / Search

- **Method**: `GET` | **Endpoint**: `/api/company/memberships`
- **Query Params**: `?companyUniqueId=UUID&isActive=true&userUniqueId=UUID`

### Deactivate Member

- **Method**: `PATCH` | **Endpoint**: `/api/company/memberships/:membershipUniqueId/deactivate`

### Delete/Remove Member

- **Method**: `DELETE` | **Endpoint**: `/api/company/memberships/:membershipUniqueId`

---

## 4. Corporate Fleet (Vehicles) (`/api/company/fleet`)

Registering specific vehicles that belong to the transport company.

### Assign Vehicle to Company Fleet

- **Method**: `POST` | **Endpoint**: `/api/company/fleet`
- **Payload**:
  ```json
  {
    "companyUniqueId": "UUID_OF_COMPANY",
    "vehicleUniqueId": "UUID_OF_VEHICLE"
  }
  ```

### View Fleet / Search

- **Method**: `GET` | **Endpoint**: `/api/company/fleet`
- **Query Params**: `?companyUniqueId=UUID&vehicleUniqueId=UUID`

### Remove Vehicle from Fleet

- **Method**: `DELETE` | **Endpoint**: `/api/company/fleet/:companyVehicleUniqueId`

---

## 5. Bidding & Freight Load Acquisition (`/api/company/bids`)

Where the core interactions with standard Shippers occur.

### Submit a Bid

- **Method**: `POST` | **Endpoint**: `/api/company/bids`
- The company must be active: approved, not suspended, and eligible through an active subscription or positive balance.
- **Payload**:
  ```json
  {
    "shipperRequestBatchId": "UUID_OF_SHIPPER_BATCH",
    "numberOfVehiclesOffered": 2,
    "vehicleTypeUniqueId": "UUID_OF_TRUCK",
    "proposedCostPerVehicle": 5000,
    "bidNotes": "Departing immediately"
  }
  ```

### Get Bids / Monitor Status

- **Method**: `GET` | **Endpoint**: `/api/company/bids`
- **Query Params**: `?bidStatus=accepted_by_shipper&shipperRequestBatchId=UUID`

### Update Bid Status (usually Shipper Accept/Reject)

- **Method**: `PATCH` | **Endpoint**: `/api/company/bids/:companyBidRequestUniqueId/status`
- **Payload**:
  ```json
  { "bidStatus": "cancelled_by_company" }
  ```

### Delete/Withdraw Bid

- **Method**: `DELETE` | **Endpoint**: `/api/company/bids/:companyBidRequestUniqueId`

---

## 6. Driver Assignments (`/api/company/assignments`)

Mapping your company's drivers logically onto winning bid slots.

### Assign Driver to Slot

- **Method**: `POST` | **Endpoint**: `/api/company/assignments`
- **Payload**:
  ```json
  {
    "companyBidRequestUniqueId": "UUID_OF_THE_ACCEPTED_BID",
    "shipperRequestUniqueId": "UUID_OF_SPECIFIC_FREIGHT_SLOT",
    "vehicleUniqueId": "UUID_OF_COMPANY_VEHICLE",
    "driverUserUniqueId": "UUID_OF_COMPANY_DRIVER"
  }
  ```

### View Assignments / Search

- **Method**: `GET` | **Endpoint**: `/api/company/assignments`
- **Query Params**: `?companyBidRequestUniqueId=UUID&assignmentStatus=assigned`

### Update Assignment Status (Driver Confirmation)

- **Method**: `PATCH` | **Endpoint**: `/api/company/assignments/:assignmentUniqueId/status`
- **Payload**:
  ```json
  {
    "assignmentStatus": "confirmed_by_driver",
    "originLatitude": 8.9806, // Required for driver confirmation mapping
    "originLongitude": 38.7578,
    "originPlace": "Addis Ababa"
  }
  ```
  > **Response Handling:** This endpoint returns `journeyDecisionUniqueId` deeply nested under `data`. Your frontend MUST cache `journeyDecisionUniqueId` because it is strictly required to subsequently call standard routes like `PUT /api/driver/startJourney`.

### Delete/Recall Assignment

- **Method**: `DELETE` | **Endpoint**: `/api/company/assignments/:assignmentUniqueId`
