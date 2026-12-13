export function backupRelPath(instanceId: string, backupId: string): string {
  return `${instanceId}/${backupId}.tar.gz`;
}

// Only validated database identifiers are passed to the compute node shell.
export function nodeBackupPath(instanceId: string, backupId: string): string {
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
  if (!valid.test(instanceId) || !valid.test(backupId)) throw new Error('Invalid cluster backup ID.');
  return `/var/lib/nairacloud/workspace-backups/${backupRelPath(instanceId, backupId)}`;
}
