/**
 * Backup Restore Scripti
 *
 * Kullanım:
 *   node scripts/restore-backup.js <dump-file>
 *
 * Örnek:
 *   node scripts/restore-backup.js backups/parknet_2026-04-22T21-29-13.dump
 *
 * UYARI: Bu script mevcut DB'yi ÜSTÜNE YAZAR. Production'da çalıştırmadan önce
 * mevcut DB'nin yeni bir yedeğini alın.
 */
require('dotenv').config();
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(question + ' (yes/no) ', answer => {
      rl.close();
      resolve(answer.trim().toLowerCase() === 'yes');
    });
  });
}

async function main() {
  const dumpFile = process.argv[2];
  if (!dumpFile) {
    console.error('Kullanım: node scripts/restore-backup.js <dump-file>');
    process.exit(1);
  }

  const filePath = path.resolve(dumpFile);
  if (!fs.existsSync(filePath)) {
    console.error('Dump dosyası bulunamadı:', filePath);
    process.exit(1);
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error('DATABASE_URL tanımlı değil');
    process.exit(1);
  }

  const url = new URL(dbUrl);
  const host = url.hostname;
  const port = url.port || '5432';
  const user = url.username;
  const pass = decodeURIComponent(url.password);
  const dbName = url.pathname.slice(1).split('?')[0];

  const size = (fs.statSync(filePath).size / 1024 / 1024).toFixed(2);
  console.log('\n=== BACKUP RESTORE ===');
  console.log('Dump dosyası  :', path.basename(filePath));
  console.log('Boyut         :', size, 'MB');
  console.log('Hedef DB      :', `${user}@${host}:${port}/${dbName}`);
  console.log('\nUYARI: Bu işlem mevcut DB\'yi ÜZERİNE YAZAR. Geri alınamaz.\n');

  const ok = await confirm('Devam edilsin mi?');
  if (!ok) {
    console.log('İptal edildi.');
    process.exit(0);
  }

  const pgRestore = process.env.PG_RESTORE_PATH
    || (process.env.PG_DUMP_PATH ? process.env.PG_DUMP_PATH.replace('pg_dump', 'pg_restore') : 'pg_restore');

  console.log('\nRestore başlatılıyor...');
  const env = { ...process.env, PGPASSWORD: pass };
  // --clean: restore öncesi mevcut tabloları DROP
  // --if-exists: yoksa hata verme
  // --no-owner: owner bilgisini yoksay (prod ile dev owner farklı olabilir)
  const args = ['-h', host, '-p', port, '-U', user, '-d', dbName, '--clean', '--if-exists', '--no-owner', filePath];

  await new Promise((resolve, reject) => {
    const child = execFile(pgRestore, args, { env, timeout: 600000 }, (err, stdout, stderr) => {
      if (err) {
        console.error('\nHATA:', err.message);
        if (stderr) console.error(stderr);
        return reject(err);
      }
      if (stderr) console.log(stderr); // pg_restore info/warn mesajları stderr'e gider
      resolve();
    });
  });

  console.log('\n✓ Restore tamamlandı. Backend\'i restart edin: pm2 restart parknet-backend');
}

main().catch(e => { console.error(e); process.exit(1); });
