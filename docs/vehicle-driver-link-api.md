# Vehicle–driver link API — `POST /api/vehicleDriver`

Creates a `VehicleDriver` link between an existing vehicle and an existing driver.

```http
POST {{url}}/api/vehicleDriver
Authorization: Bearer {{token}}
Content-Type: application/json
```

## Payload

```json
{
  "vehicleUniqueId": "f0520327-80e2-470f-9648-ebc55f73b8e0",
  "driverUserUniqueId": "d7864c07-87f1-41ef-adb0-0fe9f3453e2c",
  "assignmentStartDate": "2026-11-30",
  "driverLinkStatus": "active"
}
```

Optional fields:

| Field | Rule |
| --- | --- |
| `assignmentStartDate` | ISO date; defaults to now when omitted. |
| `assignmentEndDate` | ISO date or `null`; cannot be before `assignmentStartDate`. |
| `driverLinkStatus` | `active` or `inactive`; defaults to `active`. Legacy `assignmentStatus` is accepted as an alias. Do not send both with conflicting values. |
| `companyUniqueId` | When supplied, the vehicle must be in that company's active fleet. |

`ownerUserUniqueId` is **not** part of this endpoint. It is ignored because ownership lives in `VehicleOwnership`, not `VehicleDriver`. Use the ownership API if ownership must be created.

## Driver status rule

The driver does **not** have to be `ACTIVE` to create a link.

That would be circular: a driver with no vehicle is `INACTIVE_VEHICLE_NOT_REGISTERED`, and a driver with no accepted documents is `INACTIVE_REQUIRED_DOCUMENTS_MISSING`. Those are exactly the drivers this endpoint must help onboard.

Allowed for link creation:

- `ACTIVE` (1)
- vehicle/document/subscription-related inactive states (2, 3, 4, 5, 7)

Rejected with `400 Driver not found or not assignable`:

- banned by admin (6)
- deleted account (8)
- grace period expired (9)
- user does not have the driver role

After the link is committed, the controller recalculates the driver's status. The driver becomes `ACTIVE` only when they have a vehicle, all mandatory documents are accepted and unexpired, there are no holds, and the subscription/balance requirement is satisfied.

## Other validations

- The vehicle must exist and not be soft-deleted.
- The vehicle must not already have another active driver link:
  - same driver → `400 Vehicle is already reserved by you`
  - different driver → `400 Vehicle is already reserved by another user`

## Response `201`

```json
{
  "message": "Vehicle driver assigned",
  "data": {
    "vehicleDriverUniqueId": "new-uuid",
    "vehicleUniqueId": "f0520327-80e2-470f-9648-ebc55f73b8e0",
    "driverUserUniqueId": "d7864c07-87f1-41ef-adb0-0fe9f3453e2c",
    "assignmentStartDate": "2026-11-30T00:00:00.000Z",
    "assignmentEndDate": null,
    "driverLinkStatus": "active",
    "assignmentStatus": "active"
  }
}
```

## Updating an existing link

Keep `PUT /api/vehicleDriver/:vehicleDriverUniqueId` for correcting one link record (dates/status). For replacing the driver of a vehicle, prefer:

1. `PUT` the old link to `driverLinkStatus: "inactive"` with `assignmentEndDate`.
2. `POST /api/vehicleDriver` with the new `driverUserUniqueId`.

This preserves the old `vehicleDriverUniqueId` for queue/job history instead of silently reassigning historical records to the new driver.
