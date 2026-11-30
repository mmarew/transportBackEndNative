# Vehicle filter API — `GET /api/vehicles`

Authenticated endpoint for listing vehicles. All filters are optional and can be combined; combined filters are applied with `AND`.

```http
GET {{url}}/api/vehicles
Authorization: Bearer <JWT>
```

Only vehicles where `vehicleDeletedAt IS NULL` are returned.

## Query filters

| Query parameter | Type | Matching | Example |
| --- | --- | --- | --- |
| `vehicleUniqueId` | UUID | Exact | `?vehicleUniqueId=1917de3d-4064-4341-90b3-d2f2a4e13839` |
| `licensePlate` | string | Partial (`LIKE %value%`) | `?licensePlate=11qqwas` |
| `search` | string | Partial match on plate **or** color | `?search=11qqwas` |
| `color` | string | Exact | `?color=White` |
| `driverUserUniqueId` | UUID | Exact active driver link | `?driverUserUniqueId=01d544d6-98b5-45bd-98fc-9b57c47a4162` |
| `ownerUserUniqueId` | UUID or `self` | Exact active ownership link | `?ownerUserUniqueId=self` |
| `vehicleTypeUniqueId` | UUID | Exact | `?vehicleTypeUniqueId=fddf2911-dfa5-4363-a04f-c82e59536fa4` |
| `page` | integer | `>= 1`, default `1` | `?page=2` |
| `limit` | integer | `1..100`, default `10` | `?limit=50` |

### Get one vehicle by UUID

```http
GET {{url}}/api/vehicles?vehicleUniqueId=1917de3d-4064-4341-90b3-d2f2a4e13839
Authorization: Bearer {{token}}
```

### Get vehicles by plate number

```http
GET {{url}}/api/vehicles?licensePlate=11qqwas
Authorization: Bearer {{token}}
```

`licensePlate` is a **partial** match. There is currently no dedicated exact-plate parameter, so `?licensePlate=11qq` can also return `11qqwas`. If exact matching is required, either pick the exact `licensePlate` from the returned list or add an exact-match filter to the backend.

URL-encode the value if it contains spaces or special characters, for example `AA%201234`.

### Search plate or color

```http
GET {{url}}/api/vehicles?search=11qqwas
Authorization: Bearer {{token}}
```

Prefer `licensePlate` when you specifically mean plate number; `search` also matches `color`.

### Pagination

```http
GET {{url}}/api/vehicles?licensePlate=11qqwas&page=1&limit=50
Authorization: Bearer {{token}}
```

Response shape:

```json
{
  "message": "Vehicles list fetched",
  "data": [
    {
      "vehicleUniqueId": "1917de3d-4064-4341-90b3-d2f2a4e13839",
      "licensePlate": "11qqwas",
      "color": "White",
      "vehicleTypeName": "Truck",
      "VehicleStatusTypeId": 4,
      "VehicleStatusTypeName": "active",
      "VehicleStatusTypeDescription": "Active",
      "statusDescription": "All mandatory documents approved"
    }
  ],
  "pagination": {
    "totalItems": 1,
    "totalPages": 1,
    "currentPage": 1,
    "limit": 10
  }
}
```

## Role scoping

The controller applies this before the filters above:

| Caller | `ownerUserUniqueId` behavior |
| --- | --- |
| Admin, super admin, company admin | Supplied value is cleared; all vehicles are visible. Narrow with `licensePlate`, `driverUserUniqueId`, etc. |
| Driver | Omitted or `self` means the driver's own vehicles. Another UUID returns `403 You can't get vehicles for another driver`. |
| Other authenticated roles | Supplied UUID is used as-is; omitting it defaults to the caller's own user ID. |

`driverUserUniqueId` matches only live links: `VehicleDriver.driverLinkStatus = 'active'` and `assignmentEndDate IS NULL`.

`ownerUserUniqueId` matches only live ownership rows: `VehicleOwnership.ownershipEndDate IS NULL`.

## Unsupported / naming notes

These names are **not** supported filters on this endpoint:

- `plateNo`
- `plateNumber`
- `registrationNumber`
- `companyUniqueId`
- `exactLicensePlate`

Unknown query parameters are ignored by validation.

`sortBy` and `sortOrder` are read by the service but are not validated or allow-listed yet, so they should not be exposed to clients until that is tightened.
