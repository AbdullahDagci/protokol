const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const logger = require('../config/logger');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(__dirname, '../../backups');
const BACKUP_OFFSITE_DIR = process.env.BACKUP_OFFSITE_DIR || null; // örn: \\NAS\backup\parknet veya Z:\parknet-backup
const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS || '7');
const OFFSITE_RETENTION_DAYS = parseInt(process.env.BACKUP_OFFSITE_RETENTION_DAYS || '30');

class BackupService {
  static async runBackup() {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) throw new Error('DATABASE_URL tanımlı değil');

    const url = new URL(dbUrl);
    const host = url.hostname;
    const port = url.port || '5432';
    const user = url.username;
    const pass = decodeURIComponent(url.password);
    const dbName = url.pathname.slice(1).split('?')[0];

    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `parknet_${ts}.dump`;
    const filePath = path.join(BACKUP_DIR, filename);

    // pg_dump path (Windows PostgreSQL)
    const pgDump = process.env.PG_DUMP_PATH || 'pg_dump';

    return new Promise((resolve, reject) => {
      const env = { ...process.env, PGPASSWORD: pass };
      const args = ['-h', host, '-p', port, '-U', user, '-Fc', '-f', filePath, dbName];
      execFile(pgDump, args, { env, timeout: 300000 }, async (err, stdout, stderr) => {
        if (err) {
          logger.error(`[Backup] pg_dump hatası: ${err.message}`);
          return reject(err);
        }
        const size = fs.statSync(filePath).size;
        logger.info(`[Backup] Yedek alındı: ${filename} (${(size / 1024 / 1024).toFixed(1)} MB)`);

        // Off-site kopya (opsiyonel) — hedef hataları backup'ı bozmasın
        if (BACKUP_OFFSITE_DIR) {
          try {
            await BackupService.copyToOffsite(filePath, filename);
          } catch (copyErr) {
            logger.error(`[Backup] Off-site kopya hatası: ${copyErr.message}`);
          }
        }

        resolve({ filename, size, path: filePath });
      });
    });
  }

  /**
   * Yedeği ikinci (off-site) bir dizine kopyala
   * SMB network share (\\\\NAS\\parknet), mapped drive (Z:\\), USB, vb.
   */
  static async copyToOffsite(sourcePath, filename) {
    if (!BACKUP_OFFSITE_DIR) return;
    if (!fs.existsSync(BACKUP_OFFSITE_DIR)) {
      try {
        fs.mkdirSync(BACKUP_OFFSITE_DIR, { recursive: true });
      } catch (err) {
        throw new Error(`Off-site dizin erişilemiyor: ${BACKUP_OFFSITE_DIR} — ${err.message}`);
      }
    }
    const destPath = path.join(BACKUP_OFFSITE_DIR, filename);
    await new Promise((resolve, reject) => {
      const read = fs.createReadStream(sourcePath);
      const write = fs.createWriteStream(destPath);
      read.on('error', reject);
      write.on('error', reject);
      write.on('finish', resolve);
      read.pipe(write);
    });
    const size = fs.statSync(destPath).size;
    logger.info(`[Backup] Off-site kopyalandı: ${BACKUP_OFFSITE_DIR}\\${filename} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  }

  static async cleanOldBackups() {
    // Local retention
    if (fs.existsSync(BACKUP_DIR)) {
      const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
      const files = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith('parknet_') && f.endsWith('.dump'));
      let deleted = 0;
      for (const file of files) {
        const stat = fs.statSync(path.join(BACKUP_DIR, file));
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(path.join(BACKUP_DIR, file));
          deleted++;
        }
      }
      if (deleted > 0) logger.info(`[Backup] ${deleted} eski yedek silindi (local, ${RETENTION_DAYS} günden eski)`);
    }

    // Off-site retention (daha uzun — hedef genelde daha büyük disk)
    if (BACKUP_OFFSITE_DIR && fs.existsSync(BACKUP_OFFSITE_DIR)) {
      try {
        const cutoff = Date.now() - OFFSITE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
        const files = fs.readdirSync(BACKUP_OFFSITE_DIR).filter(f => f.startsWith('parknet_') && f.endsWith('.dump'));
        let deleted = 0;
        for (const file of files) {
          const stat = fs.statSync(path.join(BACKUP_OFFSITE_DIR, file));
          if (stat.mtimeMs < cutoff) {
            fs.unlinkSync(path.join(BACKUP_OFFSITE_DIR, file));
            deleted++;
          }
        }
        if (deleted > 0) logger.info(`[Backup] ${deleted} eski yedek silindi (off-site, ${OFFSITE_RETENTION_DAYS} günden eski)`);
      } catch (err) {
        logger.warn(`[Backup] Off-site retention kontrolü yapılamadı: ${err.message}`);
      }
    }
  }
}

module.exports = { BackupService };
