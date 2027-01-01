// Starter for the EIMS receipt workflow.
// This runs the real activities on the worker: real database reads and a real EIMS call.
import { Connection, Client } from '@temporalio/client';
import { loadClientConnectConfig } from '@temporalio/envconfig';

const taskQueue = process.env.TEMPORAL_TASK_QUEUE || 'eims-receipt';
const jobReciteUniqueId = process.argv[2];
const actorUserUniqueId = process.env.TEMPORAL_ACTOR_USER_ID;
const actorRoleId = process.env.TEMPORAL_ACTOR_ROLE_ID;

if (!jobReciteUniqueId || !actorUserUniqueId || !actorRoleId) {
  console.error(
    'Usage: TEMPORAL_ACTOR_USER_ID=<userUniqueId> TEMPORAL_ACTOR_ROLE_ID=<roleId> npm run temporal:start -- <jobReciteUniqueId>',
  );
  process.exit(1);
}

const { connectionOptions, namespace } = loadClientConnectConfig();
const client = new Client({
  connection: await Connection.connect(connectionOptions),
  namespace,
});

// The workflow ID is the idempotency key: a second start for the same receipt is rejected.
const handle = await client.workflow.start('eimsReceiptWorkflow', {
  taskQueue,
  workflowId: `eims-receipt-${jobReciteUniqueId}`,
  args: [
    {
      jobReciteUniqueId,
      actor: { userUniqueId: actorUserUniqueId, roleId: Number(actorRoleId) },
    },
  ],
});

console.log(`Started workflow ${handle.workflowId} on task queue "${taskQueue}".`);
console.log('Web UI: http://localhost:8233');
console.log('This runs the real EIMS submission and verification steps.');

const result = await handle.result();
console.log('Workflow result:', JSON.stringify(result, null, 2));
