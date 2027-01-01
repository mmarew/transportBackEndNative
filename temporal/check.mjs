// Isolated test of the EIMS receipt workflow on a local Temporal dev server.
// All activities are stand-ins under the real activity names: no database, no EIMS call.
// Run with: node temporal/check.mjs (or npm run temporal:test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';

const workflowsPath = fileURLToPath(new URL('./workflows.mjs', import.meta.url));
const taskQueue = 'eims-receipt-test';

test('EIMS receipt workflow retries a failed EIMS call once and completes', async () => {
  const env = await TestWorkflowEnvironment.createLocal({
    server: {
      executable: { type: 'cached-download', version: 'v1.10.1' },
      startupTimeout: '1 minute',
    },
  });

  try {
    const attempts = {
      loadReceipt: 0,
      loadTaxProfile: 0,
      buildInvoicePayload: 0,
      submitInvoiceToEims: 0,
      verifyInvoice: 0,
    };

    const fakeReceipt = {
      jobReciteUniqueId: 'receipt-test-1',
      receiptNumber: 'TEST-RCPT-001',
      receiptStatus: 'pending_fiscal',
      fiscalStatus: 'not_configured',
      companyJobId: 12,
      jobReciteId: 7,
      currency: 'ETB',
      totalAmount: 1150,
      netAmount: 1000,
      vatAmount: 150,
      createdAt: '2027-01-01T00:00:00.000Z',
      customerSnapshot: { companyName: 'Test Buyer', tin: '0000000000' },
      serviceSnapshot: { originPlace: 'Addis Ababa', destinationPlace: 'Adama' },
      issuerSnapshot: { issuerName: 'Test Issuer' },
    };

    // Stand-in activities, exported under the real activity names.
    const activities = {
      async loadReceipt() {
        attempts.loadReceipt += 1;
        return { message: 'success', data: fakeReceipt };
      },
      async loadTaxProfile() {
        attempts.loadTaxProfile += 1;
        return { issuerName: 'Test Issuer', vatMode: 'exclusive' };
      },
      async buildInvoicePayload({ counters }) {
        attempts.buildInvoicePayload += 1;
        return { DocumentDetails: { DocumentNumber: counters.documentNumber, Type: 'INV' } };
      },
      async submitInvoiceToEims() {
        attempts.submitInvoiceToEims += 1;
        if (attempts.submitInvoiceToEims === 1) {
          throw new Error('EIMS network timeout (stand-in)');
        }
        return {
          skipped: false,
          status: 200,
          irn: 'TEST-IRN-0001',
          rrn: null,
          documentNumber: 'TEST-RCPT-001',
          message: null,
        };
      },
      async verifyInvoice({ irn }) {
        attempts.verifyInvoice += 1;
        return { message: 'EIMS verification completed', data: { irn, status: 'SUCCESS' } };
      },
    };

    const worker = await Worker.create({
      connection: env.nativeConnection,
      namespace: env.namespace || 'default',
      taskQueue,
      workflowsPath,
      activities,
    });

    const result = await worker.runUntil(
      env.client.workflow.execute('eimsReceiptWorkflow', {
        taskQueue,
        workflowId: 'eims-receipt-test-1',
        args: [
          {
            jobReciteUniqueId: 'receipt-test-1',
            actor: { userUniqueId: 'test-actor-1', roleId: 1 },
          },
        ],
      }),
    );

    assert.equal(attempts.submitInvoiceToEims, 2, 'the EIMS call must be tried exactly twice');
    assert.equal(attempts.loadReceipt, 1);
    assert.equal(attempts.loadTaxProfile, 1);
    assert.equal(attempts.buildInvoicePayload, 1);
    assert.equal(attempts.verifyInvoice, 1);
    assert.equal(result.submitted, true);
    assert.equal(result.irn, 'TEST-IRN-0001');
    assert.equal(result.verification, 'EIMS verification completed');
  } finally {
    await env.teardown();
  }
});
