// Activities wrap the real EIMS receipt-submission functions of this app.
// Each activity calls one existing exported function; nothing here changes app code.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const receiptService = require('../Services/Receipts/receipt.service.js');
const taxProfileService = require('../Services/Receipts/taxProfile.service.js');
const payloadService = require('../Services/EIMS/payload.service.js');
const clientService = require('../Services/EIMS/client.service.js');
const eimsSubmissionService = require('../Services/Receipts/eimsSubmission.service.js');

// 1. Load the receipt and assert the actor can access its company.
export async function loadReceipt({ jobReciteUniqueId, actor }) {
  return receiptService.getReceipt(jobReciteUniqueId, actor);
}

// 2. Load the platform tax profile (issuer details, VAT defaults).
export async function loadTaxProfile() {
  return taxProfileService.getPlatformTaxProfile();
}

// 3. Build the EIMS register-invoice payload from the receipt.
export async function buildInvoicePayload({ receipt, taxProfile, counters }) {
  return payloadService.buildRegisterInvoicePayload({
    receipt,
    company: receipt.customerSnapshot,
    taxProfile,
    counters,
  });
}

// 4. Send the signed invoice to EIMS. This is the network step Temporal retries.
export async function submitInvoiceToEims({ payload }) {
  const result = await clientService.postSigned(
    payloadService.eimsPath('register'),
    payload,
    { auth: true },
  );

  // Return only what the workflow needs: signed bodies, headers and the
  // request payload stay out of Temporal history.
  const body = result.data?.body || result.data?.data || result.data || {};
  return {
    skipped: Boolean(result.skipped),
    status: result.status,
    irn: body.irn || body.IRN || body.Irn || null,
    rrn: body.rrn || body.RRN || null,
    documentNumber: body.documentNumber || body.receiptNumber || null,
    message: result.skipped ? result.data?.message || 'Submission skipped' : null,
  };
}

// 5. Verify the issued invoice with EIMS by IRN.
export async function verifyInvoice({ irn, actorUserUniqueId }) {
  return eimsSubmissionService.verifyReceiptInEims(irn, { actorUserUniqueId });
}
