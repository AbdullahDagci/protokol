// EBB kurumu + bagli sirketler seed'i (idempotent — tekrar calistirilabilir).
// Calistir: node scripts/seed-ebb-institutions.js
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const INSTITUTION = 'ERZURUM BÜYÜKŞEHİR BELEDİYESİ';

const COMPANIES = [
  'BİLGİ TEKNOLOJİLERİ VE İLETİŞİM KURUMU',
  'CEPHE SAĞLIKLAŞTIRMA',
  'DSİ 8.BÖLGE MÜDÜRLÜĞÜ',
  'EBB SİGORTA A.Ş.',
  'EJDER KAYAK MERKEZLERİ A.Ş.',
  'ER KONUT İNŞAAT A.Ş.',
  'ER TANSA A.Ş.',
  'ERZURUM BÜYÜKŞEHİR BELEDİYESİ',
  'ERZURUM ÇEVRE TEMİZLİK A.Ş.',
  'ERZURUM ENERJİ A.Ş.',
  'ERZURUM KÜLTÜR TURİZM A.Ş.',
  'ERZURUM SPOR A.Ş.',
  'ERZURUM VALİLİĞİ',
  'ESKER İNŞAAT A.Ş.',
  'ESKİ GENEL MÜDÜRLÜĞÜ',
  'İL MİLLİ EĞİTİM MÜDÜRLÜĞÜ',
  'İLÇE MİLLİ EĞİTİM MÜDÜRLÜĞÜ',
  'KARAYOLLARI 12.BÖLGE MÜDÜRLÜĞÜ',
  'KARİYER OGANİZASYON A.Ş.',
  'PALANDÖKEN YATIRIM İNŞAAT A.Ş.',
];

(async () => {
  // Kurum: varsa kullan (aktif et), yoksa olustur
  let inst = await prisma.institution.findFirst({ where: { name: INSTITUTION } });
  if (!inst) {
    inst = await prisma.institution.create({ data: { name: INSTITUTION } });
    console.log('Kurum olusturuldu:', inst.name);
  } else {
    if (!inst.isActive) await prisma.institution.update({ where: { id: inst.id }, data: { isActive: true } });
    console.log('Kurum zaten var:', inst.name);
  }

  let added = 0, existing = 0;
  for (const name of COMPANIES) {
    const found = await prisma.company.findFirst({ where: { institutionId: inst.id, name } });
    if (found) {
      if (!found.isActive) await prisma.company.update({ where: { id: found.id }, data: { isActive: true } });
      existing++;
      continue;
    }
    await prisma.company.create({ data: { name, institutionId: inst.id } });
    added++;
  }
  const total = await prisma.company.count({ where: { institutionId: inst.id, isActive: true } });
  console.log(`Sirket: ${added} eklendi, ${existing} zaten vardi. Toplam aktif: ${total}`);
  await prisma.$disconnect();
})().catch(e => { console.error('HATA:', e.message); process.exit(1); });
