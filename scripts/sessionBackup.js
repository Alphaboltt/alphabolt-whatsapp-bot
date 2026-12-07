// Manual session backup (Stage 6). Thin CLI wrapper around
// utils/sessionBackup.js: dumps the live AuthState collection to a
// gitignored backup file in the repo root. Run: bun scripts/sessionBackup.js
import mdClient from "../db/client.js";
import { createSessionBackup, getAuthStateCollection } from "../utils/sessionBackup.js";

try {
  await mdClient.connect();
  const result = await createSessionBackup({ collection: getAuthStateCollection() });
  console.log(`Backup saved: ${result.fileName}`);
  console.log(`Identity: ${result.identity}`);
  console.log(`Documents: ${result.documentCount}`);
  if (result.deleted?.length) {
    console.log(`Old backups deleted by rotation: ${result.deleted.join(", ")}`);
  }
} catch (err) {
  console.error(`Backup failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await mdClient.close().catch(() => {});
}
