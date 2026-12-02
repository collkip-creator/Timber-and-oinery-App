import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { getActiveDbPath, getDb, resetActiveDb } from '../db/database.ts';
import { logAudit, type AuthUser } from './authService.ts';
import { nowNairobiISO, todayNairobi } from '../utils/time.ts';

function getBackupDir(): string {
  if (process.env.BACKUP_DIR && process.env.BACKUP_DIR.trim() !== '') {
    return path.resolve(process.env.BACKUP_DIR.trim());
  }
  const dbPath = getActiveDbPath();
  if (dbPath && dbPath !== ':memory:') {
    return path.resolve(path.dirname(dbPath), 'backups');
  }
  return path.resolve(process.cwd(), 'data', 'backups');
}

export function ensureBackupDir(): string {
  const dir = getBackupDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function createLocalBackup(label = 'manual', actor?: AuthUser): Promise<{
  filename: string;
  sizeBytes: number;
  createdAt: string;
}> {
  const backupDir = ensureBackupDir();
  const db = getDb();
  const stamp = nowNairobiISO().replace(/[: +]/g, '-').replace(/--+/g, '-');
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'manual';
  const filename = `timber_erp_${stamp}_${safeLabel}.db`;
  const destPath = path.join(backupDir, filename);

  await backup(db, destPath);
  const stat = fs.statSync(destPath);

  if (label === 'auto') {
    db.prepare("UPDATE app_settings SET value = ?, updated_at = ? WHERE key = 'last_auto_backup_at'").run(
      nowNairobiISO(),
      nowNairobiISO()
    );
  }
  if (actor) {
    logAudit(db, actor, 'CREATE_BACKUP', 'backup', filename, { sizeBytes: stat.size, label });
  }

  return {
    filename,
    sizeBytes: stat.size,
    createdAt: nowNairobiISO(),
  };
}

export function listLocalBackups(): Array<{
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}> {
  const backupDir = ensureBackupDir();
  const entries = fs.readdirSync(backupDir);
  return entries
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const full = path.join(backupDir, filename);
      const stat = fs.statSync(full);
      return {
        filename,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export function resolveSafeBackupFile(filename: string): string {
  const dir = ensureBackupDir();
  const clean = path.basename(filename);
  const resolved = path.resolve(dir, clean);
  if (!resolved.startsWith(dir + path.sep) || !clean.endsWith('.db')) {
    throw new Error('Invalid backup filename.');
  }
  if (!fs.existsSync(resolved)) {
    throw new Error('Backup file not found.');
  }
  return resolved;
}

export function validateSqliteBuffer(buf: Buffer): void {
  if (buf.length < 100) {
    throw new Error('Uploaded file is too small to be a valid SQLite database.');
  }
  const magic = buf.subarray(0, 16).toString('utf8');
  if (magic !== 'SQLite format 3\0') {
    throw new Error('Invalid SQLite database header.');
  }
}

export function restoreFromBackupFile(sourcePath: string, actor?: AuthUser): void {
  const buf = fs.readFileSync(sourcePath);
  validateSqliteBuffer(buf);

  // Verify integrity before swapping active DB
  const testDb = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    const res = testDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (res.integrity_check !== 'ok') {
      throw new Error('Backup SQLite integrity check failed.');
    }
    const tablesCheck = testDb
      .prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table' AND name='raw_timber_stock_lots'")
      .get() as { cnt: number };
    if (!tablesCheck || tablesCheck.cnt === 0) {
      throw new Error('Selected SQLite file is not a valid Timber ERP database.');
    }
  } finally {
    testDb.close();
  }

  const targetPath = getActiveDbPath();
  // Create a safety pre-restore snapshot first
  const backupDir = ensureBackupDir();
  const safetyPath = path.join(backupDir, `pre_restore_${todayNairobi()}_${Date.now()}.db`);
  if (fs.existsSync(targetPath)) {
    fs.copyFileSync(targetPath, safetyPath);
  }

  // Close current DB, remove WAL/SHM sidecars, copy backup over target, reopen
  const current = getDb();
  try {
    current.close();
  } catch {
    // ignore
  }
  for (const suffix of ['-wal', '-shm']) {
    if (fs.existsSync(targetPath + suffix)) {
      fs.unlinkSync(targetPath + suffix);
    }
  }
  fs.copyFileSync(sourcePath, targetPath);
  const reopened = resetActiveDb(targetPath);

  if (actor) {
    logAudit(reopened, actor, 'RESTORE_BACKUP', 'backup', path.basename(sourcePath), {
      safetySnapshot: path.basename(safetyPath),
    });
  }
}

export function restoreFromUploadedBuffer(buf: Buffer, actor?: AuthUser): void {
  validateSqliteBuffer(buf);
  const backupDir = ensureBackupDir();
  const tempPath = path.join(backupDir, `upload_restore_${Date.now()}.db`);
  fs.writeFileSync(tempPath, buf);
  try {
    restoreFromBackupFile(tempPath, actor);
  } catch (err) {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    throw err;
  }
}

export function startScheduledBackupLoop(): void {
  const runCheck = async () => {
    try {
      const db = getDb();
      const rows = db.prepare("SELECT key, value FROM app_settings WHERE key IN ('auto_backup_enabled', 'auto_backup_interval_hours', 'last_auto_backup_at')").all() as Array<{
        key: string;
        value: string;
      }>;
      const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
      if (map.auto_backup_enabled !== 'true') return;

      const intervalHours = Math.max(1, Number(map.auto_backup_interval_hours || '24'));
      const backups = listLocalBackups().filter((b) => b.filename.includes('_auto.db'));
      const lastBackupMs = backups.length > 0 ? new Date(backups[0].modifiedAt).getTime() : 0;
      if (Date.now() - lastBackupMs >= intervalHours * 3600 * 1000) {
        await createLocalBackup('auto');
      }
    } catch (err) {
      console.error('Scheduled backup check error:', err);
    }
  };

  setTimeout(() => {
    void runCheck();
  }, 15000);

  setInterval(() => {
    void runCheck();
  }, 15 * 60 * 1000);
}
