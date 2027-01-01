// Development-only local Temporal server with the Web UI.
// History stays in memory and is lost when this process stops. Do not use in production.
import { TestWorkflowEnvironment } from '@temporalio/testing';

const env = await TestWorkflowEnvironment.createLocal({
  server: {
    executable: { type: 'cached-download', version: 'v1.10.1' },
    startupTimeout: '1 minute',
    port: 7233,
    ui: true,
  },
});

console.log('Temporal dev server is running on localhost:7233');
console.log('Web UI: http://localhost:8233');

const shutdown = async () => {
  await env.teardown();
  process.exit();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

setInterval(() => {}, 60000);
