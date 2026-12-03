/**
 * ParkNet — Giriş/Çıkış + Fatura E2E Test
 *
 * 1. Araç giriş kaydı oluşturur
 * 2. entryTime'ı 50 dk öncesine çeker (ödeme alınsın diye)
 * 3. Çıkış yapar → tutar hesaplanır
 * 4. Ödeme kaydı oluşturur
 * 5. InvoiceService ile fatura keser ve İZİBİZ'e gönderir
 *
 * Kullanım: node test-invoice-flow.js
 */

require('dotenv').config();
const { prisma } = require('./src/config/database');
const logger = require('./src/config/logger');
const { InvoiceService } = require('./src/services/invoice.service');

const API = 'http://localhost:3000/api';
const TEST_PLATE = 'TEST' + Date.now().toString().slice(-5); // Benzersiz plaka

async function login() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@parknet.com.tr', password: 'admin123' }),
  });
  const data = await res.json();
  if (!data.token) throw new Error('Login başarısız: ' + JSON.stringify(data));
  return data.token;
}

async function api(token, method, path, body = null) {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(`${API}${path}`, opts);
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { _raw: text }; }
  return { status: res.status, data: json };
}

async function main() {
  console.log('='.repeat(60));
  console.log('  ParkNet — Giriş/Çıkış + Fatura Testi');
  console.log('  Plaka:', TEST_PLATE);
  console.log('='.repeat(60));

  // 1. Login
  console.log('\n[1] Login...');
  const token = await login();
  console.log('    ✓ Token alındı');

  // 2. Şube bul (paymentEnabled olan)
  console.log('\n[2] Şube aranıyor...');
  const branch = await prisma.branch.findFirst({
    where: { isActive: true },
    select: { id: true, name: true, paymentEnabled: true },
  });
  if (!branch) throw new Error('Aktif şube bulunamadı!');
  console.log(`    ✓ Şube: ${branch.name} (paymentEnabled: ${branch.paymentEnabled})`);

  // 3. Araç giriş
  console.log('\n[3] Araç giriş kaydı oluşturuluyor...');
  const entryRes = await api(token, 'POST', '/vehicles/entry', {
    branchId: branch.id,
    plateNumber: TEST_PLATE,
    notes: 'Fatura test — otomatik oluşturuldu',
  });

  if (entryRes.status !== 201) {
    console.error('    ✗ Giriş başarısız:', entryRes.data);
    throw new Error('Giriş başarısız');
  }
  const vehicleLogId = entryRes.data.id;
  console.log(`    ✓ Giriş kaydı: ${vehicleLogId}`);
  console.log(`    ✓ Plaka: ${entryRes.data.plateNumber}`);

  // 4. entryTime'ı 50 dakika öncesine çek
  console.log('\n[4] entryTime 50 dk öncesine güncelleniyor...');
  const pastEntry = new Date(Date.now() - 50 * 60 * 1000);
  await prisma.vehicleLog.update({
    where: { id: vehicleLogId },
    data: { entryTime: pastEntry },
  });
  console.log(`    ✓ Yeni entryTime: ${pastEntry.toLocaleString('tr-TR')}`);

  // 5. Araç çıkış
  console.log('\n[5] Araç çıkış işlemi...');
  const exitRes = await api(token, 'POST', '/vehicles/exit', { vehicleLogId });

  if (exitRes.status !== 200) {
    console.error('    ✗ Çıkış başarısız:', exitRes.data);
    throw new Error('Çıkış başarısız');
  }

  const { durationMinutes, amount, requiresPayment } = exitRes.data;
  console.log(`    ✓ Süre: ${durationMinutes} dakika`);
  console.log(`    ✓ Tutar: ₺${amount}`);
  console.log(`    ✓ Ödeme gerekli: ${requiresPayment}`);
  console.log(`    ✓ Durum: ${exitRes.data.status}`);

  if (amount <= 0) {
    console.log('\n    ⚠ Tutar 0 — fatura kesilmeyecek. Tarife kontrolü yapın.');
    await cleanup(vehicleLogId);
    return;
  }

  // 6. Ödeme kaydı oluştur (simüle — validatör olmadan)
  console.log('\n[6] Ödeme kaydı oluşturuluyor (simüle)...');
  const payment = await prisma.payment.create({
    data: {
      branchId: branch.id,
      vehicleLogId,
      amount: parseFloat(amount),
      paymentMethod: 'KENTKART',
      status: 'COMPLETED',
      transactionId: `TEST-TX-${Date.now()}`,
      providerData: {
        method: 'test_simulation',
        note: 'Fatura testi için simüle ödeme',
      },
      paidAt: new Date(),
      description: `Test ödeme — ${TEST_PLATE}`,
    },
  });
  console.log(`    ✓ Payment ID: ${payment.id}`);
  console.log(`    ✓ Tutar: ₺${payment.amount}`);

  // VehicleLog'u EXITED yap
  await prisma.vehicleLog.update({
    where: { id: vehicleLogId },
    data: { status: 'EXITED' },
  });
  console.log('    ✓ VehicleLog durumu: EXITED');

  // 7. Fatura oluştur ve İZİBİZ'e gönder
  console.log('\n[7] Fatura oluşturuluyor ve İZİBİZ\'e gönderiliyor...');
  const invoice = await InvoiceService.createInvoiceForPayment(payment.id);

  if (!invoice) {
    console.error('    ✗ Fatura oluşturulamadı!');
    return;
  }

  console.log(`    ✓ Fatura No: ${invoice.invoiceNumber}`);
  console.log(`    ✓ UUID: ${invoice.invoiceUuid}`);
  console.log(`    ✓ Net Tutar: ₺${Number(invoice.amount).toFixed(2)}`);
  console.log(`    ✓ KDV (%${invoice.vatRate}): ₺${Number(invoice.vatAmount).toFixed(2)}`);
  console.log(`    ✓ Toplam: ₺${Number(invoice.totalAmount).toFixed(2)}`);
  console.log(`    ✓ Durum: ${invoice.status}`);

  // 8. Güncel durumu kontrol et
  const updatedInvoice = await prisma.invoice.findUnique({ where: { id: invoice.id } });
  console.log('\n[8] Fatura son durumu:');
  console.log(`    ✓ Status: ${updatedInvoice.status}`);
  console.log(`    ✓ İZİBİZ Status: ${updatedInvoice.izibizStatus || '-'}`);
  if (updatedInvoice.errorMessage) {
    console.log(`    ✗ Hata: ${updatedInvoice.errorMessage}`);
  }
  if (updatedInvoice.pdfUrl) {
    console.log(`    ✓ PDF/WebKey: ${updatedInvoice.pdfUrl}`);
  }

  console.log('\n' + '='.repeat(60));
  console.log('  TEST TAMAMLANDI');
  console.log(`  Plaka: ${TEST_PLATE}`);
  console.log(`  Fatura: ${invoice.invoiceNumber}`);
  console.log(`  Tutar: ₺${Number(invoice.totalAmount).toFixed(2)}`);
  console.log(`  İZİBİZ Durumu: ${updatedInvoice.status}`);
  console.log('='.repeat(60));
  console.log('\n  İZİBİZ test panelinden kontrol edin:');
  console.log('  https://efaturatest.izibiz.com.tr/');
}

async function cleanup(vehicleLogId) {
  // Hata durumunda test verisini temizle
  try {
    await prisma.payment.deleteMany({ where: { vehicleLogId } });
    await prisma.vehicleLog.delete({ where: { id: vehicleLogId } });
    console.log('    Temizlik yapıldı.');
  } catch (e) {
    console.log('    Temizlik hatası:', e.message);
  }
}

main()
  .catch((err) => {
    console.error('\n✗ HATA:', err.message);
    console.error(err.stack);
  })
  .finally(() => prisma.$disconnect());
