# MoR EIMS / EIRMS Integration

Fiscal receipt integration for `JobRecite` (completed transport jobs and manual off-platform jobs).
Implementation lives in `Config/eims.config.js`, `Services/EIMS/`, and `Services/Receipts/eims*.service.js`.

## Environment configuration

All credentials are env-only; **never store private keys, passphrases, client secrets or API keys in the database**.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `EIMS_ENABLED` | yes | `false` | Master switch. When `false`, no EIMS HTTP calls are made. |
| `EIMS_ENV` | no | `sandbox` | `sandbox` (`https://core.mor.gov.et`) or `production` (`https://eirmscore.mor.gov.et`). |
| `EIMS_BASE_URL` | no | derived | Override base URL. |
| `EIMS_TIN` | yes | — | Seller TIN (e.g. `0045161562`). |
| `EIMS_CLIENT_ID` / `EIMS_CLIENT_SECRET` / `EIMS_API_KEY` | yes | — | MoR per-system credentials for system `2DFD8EEF58`. |
| `EIMS_SYSTEM_NUMBER` | yes | — | Approved system number (`2DFD8EEF58`). |
| `EIMS_SYSTEM_TYPE` | no | `SYS` | Exactly 3 chars (`SYS`, `MAN`, `CRM`). |
| `EIMS_CERT_PATH` | yes | — | Path to INSA-issued X.509 certificate PEM. |
| `EIMS_PRIVATE_KEY_PATH` | yes | — | Path to the matching RSA private key PEM. |
| `EIMS_PRIVATE_KEY_PASSPHRASE` | no | — | Passphrase if key is encrypted. |
| `EIMS_API_VERSION` | no | `1` | `1` -> `/v1/*`, `2` -> `/v2/*` + per-item `Taxes[]`. |
| `EIMS_AUTH_PATH` | no | `/auth/login` | Override if live contract uses `/authenticate`. |
| `EIMS_AUTH_FIELD_CASE` | no | `camel` | `camel` (`clientId/clientSecret`) or `lower` (`clientid/clientsecret`). |
| `EIMS_REFRESH_PATH` | no | `/auth/refresh-token` | Plain JSON `{refreshToken}` body. |
| `EIMS_REGISTER_PATH`, `EIMS_SALES_RECEIPT_PATH`, `EIMS_CANCEL_PATH`, `EIMS_VERIFY_PATH` | no | derived by version | Endpoint overrides. |
| `EIMS_DATE_FORMAT` | no | `iso` | `iso` (`yyyy-mm-ddThh:mm:ss.fff+03:00` per MORDoc) or `dd-mm-yyyy` (Postman sample). |
| `EIMS_REQUEST_MODE` | no | `signed` | `signed` ({request,signature,certificate}); `signed_encrypted` fails fast until algorithm is confirmed. |
| `EIMS_ALLOW_SUBMIT` | no | `true` | Set `false` to build signed requests without sending. |
| `EIMS_TIMEOUT_MS` | no | `20000` | HTTP timeout. |
| `SHIPPER_RECEIPTS_START_AT` | no | — | Go-forward cutoff (`YYYY-MM-DD HH:MM:SS`) for the missed-completion sweep; unset disables that sweep to prevent backfill. |
| `SHIPPER_RECEIPTS_ENABLED` | no | `true` | Set `false` to pause receipt triggers/sweeps. |

## Certificate & signing

- Generate the RSA key/CSR locally with `MORDOCS/einvoice.cnf` (`SHA512withRSA`, CN = TIN, serialNumber = System No).
- After INSA issues the certificate, place the cert and matching private key outside the repo (e.g. `/etc/transport/eims-cert.pem` and `/etc/transport/eims-key.pem`, mode `0600`) and set the paths above.
- `Services/EIMS/signing.service.js` canonicalizes request JSON (deterministic sorted keys, no whitespace), signs with `RSA-SHA512`, Base64-encodes the signature, and sends `{request, signature, certificate}` where `certificate` is Base64 of the PEM.
- When cert/key files are missing, submission leaves the receipt `pending_fiscal` with `fiscalStatus='missing_certificate'` and logs a `JobReciteEvent`; it does not crash or drop the receipt.

## Flow

1. Journey completion creates **no** receipt row. The journey keeps `Journey.journeyReceiptIssued = 0` and appears in `GET /api/transportCompany/receipts/pending-journeys`.
2. Company admin (or system admin) calls `POST /api/transportCompany/receipts/generate` from that pending list -> DB transaction commits the receipt and sets `Journey.journeyReceiptIssued = 1`, then EIMS invoice registration is attempted **outside** the transaction.
3. Successful response stores IRN/RRN, signed QR, signed invoice, invoice signature, ack date and `receiptStatus='issued'`. Every attempt writes a `JobReciteEvent` audit row (sanitized).
4. `GET/PUT /api/admin/tax-profile` sets VAT rate (0/15), inclusive/exclusive mode and seller details. `GET /api/admin/tax-profile/eims-status` reports config/certificate/auth readiness without secrets.
5. Retry sweep (every 5 min, `EIMS_ENABLED=true`) retries `pending_fiscal`/`fiscal_failed` rows with backoff and max 8 attempts, chaining `ReferenceDetails.PreviousIrn` from the last issued EIMS invoice.
6. `POST /api/transportCompany/receipts/:jobReciteUniqueId/void` cancels the EIMS invoice (`/v1/cancel`) first; if cancellation fails, the local receipt is **not** voided.
7. `GET /api/transportCompany/receipts/:jobReciteUniqueId/download` renders the stored status, IRN/RRN, fiscal number and QR.

## Endpoints added

- `POST /api/transportCompany/receipts/:jobReciteUniqueId/submit-eims` — manual submit/retry (company-confined / system admin).
- `GET /api/transportCompany/receipts/:jobReciteUniqueId/events` — sanitized audit events for a receipt.
- `GET /api/admin/tax-profile/eims-status` — readiness check (admin only).
- `POST /api/admin/tax-profile/eims-verify` — `{irn}` verification call (admin only).

## Contract items still to confirm in sandbox

- Auth path/field casing (`/auth/login` camelCase vs `/authenticate` lowercase) and token lifetime (1h vs 3h).
- Whether payload encryption (`{"data": cipher}`) is required in production; if yes, the encryption algorithm/key derivation from `encryptionKey` must be specified before setting `EIMS_REQUEST_MODE=signed_encrypted`.
- Business mapping for transport jobs: invoice registration alone (`/v1|v2/register`) vs invoice + sales receipt (`/v1/receipt/sales`) on payment collection.
- Required `BuyerDetails` address codes and `SellerDetails.VatNumber` (required by MORDoc whenever any item `TaxCode` starts with `VAT`).
