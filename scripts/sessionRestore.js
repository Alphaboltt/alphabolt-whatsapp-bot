// Manual guarded session restore (Stage 6). Thin CLI wrapper around
// utils/sessionRestore.js. The restore refuses unless the backup's
// recorded identity exactly matches the live session identity, inserts
// only documents that are absent, and never touches the live creds.
// Run: bun scripts/sessionRestore.js <backup-file>
import mdClient from "../db/client.js";
import { getAuthStateCollection } from "../utils/sessionBackup.js";
import { restoreSessionBackup } from "../utils/sessionRestore.js";

const backupPath = process.argv[2];
if (!backupPath) {
  console.error("Usage: bun scripts/sessionRestore.js <backup-file>");
  process.exit(1);
}

try {
  await mdClient.connect();
  const result = await restoreSessionBackup({
    collection: getAuthStateCollection(),
    backupPath,
  });
  console.log(result.message);
  if (!result.ok) process.exitCode = 1;
} catch (err) {
  console.error(`Restore failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await mdClient.close().catch(() => {});
}
