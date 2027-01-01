// Workflow: EIMS fiscal receipt submission.
// Workflows must stay deterministic, so this file imports only @temporalio/workflow
// and every network/database call is made through an activity.
import { proxyActivities } from '@temporalio/workflow';

const { loadReceipt, loadTaxProfile, buildInvoicePayload, submitInvoiceToEims, verifyInvoice } =
  proxyActivities({
    startToCloseTimeout: '2 minutes',
    retry: {
      initialInterval: '1 second',
      backoffCoefficient: 2,
      maximumAttempts: 5,
    },
  });

// Same check as isAlreadyIssued() in Services/Receipts/eimsSubmission.service.js.
// When a retried workflow run finds the receipt already issued, it skips EIMS.
const isAlreadyIssued = (receipt) =>
  receipt?.receiptStatus === 'issued' ||
  (receipt?.fiscalStatus === 'SUCCESS' && Boolean(receipt?.eimsIrn || receipt?.fiscalReceiptId));

export async function eimsReceiptWorkflow({ jobReciteUniqueId, actor }) {
  // 1. Load the JobRecite receipt and check the actor can see its company.
  const receiptResponse = await loadReceipt({ jobReciteUniqueId, actor });
  const receipt = receiptResponse.data;

  const existingIrn = receipt?.eimsIrn || receipt?.fiscalReceiptId || null;
  if (isAlreadyIssued(receipt)) {
    return { jobReciteUniqueId, irn: existingIrn, submitted: false, skipped: 'ALREADY_ISSUED' };
  }

  // 2. Load the platform tax profile (issuer details and VAT defaults).
  const taxProfile = await loadTaxProfile();

  // Same counters as submitReceiptToEims(). The previous IRN chain comes from the
  // stored service snapshot because getPreviousIrn() is internal to the service.
  const counters = {
    documentNumber: String(receipt.receiptNumber || receipt.companyJobId || receipt.jobReciteId),
    invoiceCounter: Number(receipt.companyJobId || 0) || 1,
    previousIrn: receipt.serviceSnapshot?.previousIrn || null,
  };

  // 3. Build the EIMS register-invoice payload.
  const payload = await buildInvoicePayload({ receipt, taxProfile, counters });

  // 4. Send the signed invoice to EIMS. Temporal retries this step on failure.
  const submission = await submitInvoiceToEims({ payload });
  if (submission.skipped || !submission.irn) {
    return {
      jobReciteUniqueId,
      irn: null,
      submitted: false,
      skipped: submission.message || 'NO_IRN_RETURNED',
      status: submission.status,
    };
  }

  // 5. Verify the issued invoice with EIMS by IRN.
  const verification = await verifyInvoice({
    irn: submission.irn,
    actorUserUniqueId: actor?.userUniqueId,
  });

  return {
    jobReciteUniqueId,
    irn: submission.irn,
    rrn: submission.rrn,
    documentNumber: submission.documentNumber,
    submitted: true,
    status: submission.status,
    verification: verification.message,
  };
}
