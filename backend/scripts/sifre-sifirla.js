/**
 * Kullanıcı şifresi sıfırlama (sunucuda, canlı backend klasöründen çalıştırılır)
 *
 *   cd C:\inetpub\wwwroot\otopark.erzurum.bel.tr\backend
 *
 *   node C:\Users\aractakip\Desktop\protokol\backend\scripts\sifre-sifirla.js
 *       → ADMIN hesaplarını listeler (e-posta, kullanıcı adı, aktif mi)
 *
 *   node C:\Users\aractakip\Desktop\protokol\backend\scripts\sifre-sifirla.js <eposta|kullanici_adi> <yeni_sifre>
 *       → o kullanıcının şifresini değiştirir (hesap pasifse aktifleştirmez)
 *
 * Bağlantı ve paketler bulunduğunuz klasörden (.env + node_modules) alınır.
 */
const path = require('path');
const { createRequire } = require('module');

const cwd = process.cwd();
const req = createRequire(path.join(cwd, 'package.json'));
try {
  req('dotenv').config({ path: path.join(cwd, '.env') });
} catch {
  console.error('Bu betiği backend klasöründe çalıştırın (cd ...\\otopark.erzurum.bel.tr\\backend).');
  process.exit(1);
}
const bcrypt = req('bcryptjs');
const { PrismaClient } = req('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  const [identifier, newPassword] = process.argv.slice(2);

  if (!identifier) {
    const admins = await prisma.user.findMany({
      where: { role: 'ADMIN' },
      select: { email: true, username: true, name: true, isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!admins.length) console.log('ADMIN hesabı yok.');
    for (const a of admins) {
      console.log(`${a.isActive ? 'AKTIF ' : 'PASIF '}  ${a.email}  kullanici_adi=${a.username || '-'}  (${a.name})`);
    }
    console.log('\nŞifre değiştirmek için: node sifre-sifirla.js <eposta|kullanici_adi> <yeni_sifre>');
    return;
  }

  if (!newPassword || newPassword.length < 8) {
    console.error('Yeni şifre en az 8 karakter olmalı.');
    process.exitCode = 1;
    return;
  }

  const user = await prisma.user.findFirst({
    where: identifier.includes('@')
      ? { email: identifier }
      : { username: { equals: identifier, mode: 'insensitive' } },
    select: { id: true, email: true, role: true, isActive: true },
  });
  if (!user) {
    console.error(`Kullanıcı bulunamadı: ${identifier}`);
    process.exitCode = 1;
    return;
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { password: await bcrypt.hash(newPassword, 12) },
  });
  console.log(`Şifre değiştirildi: ${user.email} (${user.role}${user.isActive ? '' : ', HESAP PASİF'})`);
})()
  .catch((e) => { console.error('Hata:', e.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
