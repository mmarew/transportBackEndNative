// Temporal worker for the EIMS receipt workflow.
// It loads the real activities, so it needs the same environment as App.js (database, EIMS).
import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { loadClientConnectConfig } from '@temporalio/envconfig';
import * as activities from './activities.mjs';

const taskQueue = process.env.TEMPORAL_TASK_QUEUE || 'eims-receipt';
const workflowsPath = fileURLToPath(new URL('./workflows.mjs', import.meta.url));

const { connectionOptions, namespace } = loadClientConnectConfig();

const worker = await Worker.create({
  connection: await NativeConnection.connect(connectionOptions),
  namespace,
  taskQueue,
  workflowsPath,
  activities,
});

console.log(`Temporal worker is polling task queue "${taskQueue}" (namespace "${namespace}")`);
await worker.run();
