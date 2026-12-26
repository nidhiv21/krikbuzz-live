import { loadConfig } from './config.js';
import { startServer } from './app.js';

const config = loadConfig();
const app = await startServer(config);
console.log(`Krikbuzz Live on http://localhost:${app.port}`);
console.log(`  database: ${config.databaseUrl ? 'Postgres' : `PGlite in ${config.dataDir}`} | redis: ${config.redisUrl ? 'yes' : 'no'} | llm: ${config.llm?.model ?? 'none, using templates and rules'}`);
if (!config.adminEmail) console.log('  no admin account: set ADMIN_EMAIL and ADMIN_PASSWORD to create one');

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 8000).unref();
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
