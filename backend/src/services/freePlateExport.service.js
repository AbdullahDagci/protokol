// ============================================================
// freePlateExport.service.js — İzinli plaka listesi Excel / PDF çıktısı
// Firma → Daire Başkanlığı / Müdürlük bazında gruplanır.
// PDF: Türkçe karakterler için gömülü Noto Sans (OFL), sol üstte EBB logosu.
// ============================================================
const path = require('path');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

const ASSETS = path.join(__dirname, '..', 'assets');
const FONT_REG = path.join(ASSETS, 'fonts', 'NotoSans-Regular.ttf');
const FONT_BOLD = path.join(ASSETS, 'fonts', 'NotoSans-Bold.ttf');
const LOGO = path.join(ASSETS, 'ebb-logo.png');

const NO_FIRM = 'Firma belirtilmemiş';
const NO_DEPT = 'Daire başkanlığı / müdürlük belirtilmemiş';
const NAVY = '#003d7e';
const trSort = (a, b) => String(a).localeCompare(String(b), 'tr');
const ownerLabel = (t) => (t === 'KURUM' ? 'Kurum' : 'Şahıs');
const KIND = { 0: 'Kurum Aracı', 1: 'Kiralık Araç', 2: 'Şirket Aracı' };
const kindLabel = (k) => (k === null || k === undefined ? '' : KIND[k] || '');
const statusLabel = (a) => (a ? 'Aktif' : 'Pasif');
const fmtDate = (d = new Date()) => d.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });

/** Kayıtları firma → birim → plaka sırasına göre gruplar. [{ firm, departments: [{ department, rows }] }] */
function groupRows(plates) {
  const firms = new Map();
  for (const p of plates) {
    const f = p.firm || p.personGroup || NO_FIRM; // Şahıs kaydı: firma yok, grup başlığı altında
    const d = p.department || NO_DEPT;
    if (!firms.has(f)) firms.set(f, new Map());
    const depts = firms.get(f);
    if (!depts.has(d)) depts.set(d, []);
    depts.get(d).push(p);
  }
  const sortKey = (k, none) => (k === none ? '￿' : k); // "belirtilmemiş" en sona
  return [...firms.keys()].sort((a, b) => trSort(sortKey(a, NO_FIRM), sortKey(b, NO_FIRM))).map((firm) => ({
    firm,
    departments: [...firms.get(firm).keys()].sort((a, b) => trSort(sortKey(a, NO_DEPT), sortKey(b, NO_DEPT))).map((department) => ({
      department,
      rows: firms.get(firm).get(department).sort((a, b) => trSort(a.plateNumber, b.plateNumber)),
    })),
  }));
}

const count = (g) => g.departments.reduce((n, d) => n + d.rows.length, 0);

/** meta: { filterText, generatedBy } */
async function buildExcel(plates, meta = {}) {
  const groups = groupRows(plates);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ParkNet';
  wb.created = new Date();

  // --- 1. sayfa: filtrelenebilir düz liste (firma → birim sıralı) ---
  const ws = wb.addWorksheet('İzinli Plakalar', { views: [{ state: 'frozen', ySplit: 4 }] });
  const cols = [
    { header: 'Firma', key: 'firm', width: 30 },
    { header: 'Grup', key: 'group', width: 22 },
    { header: 'Daire Başkanlığı / Müdürlük', key: 'department', width: 38 },
    { header: 'Plaka', key: 'plate', width: 14 },
    { header: 'Sürücü', key: 'driver', width: 26 },
    { header: 'Tür', key: 'owner', width: 10 },
    { header: 'Araç Türü', key: 'kind', width: 14 },
    { header: 'Araç', key: 'vehicle', width: 40 },
    { header: 'Referans', key: 'reference', width: 28 },
    { header: 'Açıklama', key: 'description', width: 34 },
    { header: 'Şube', key: 'branch', width: 20 },
    { header: 'Durum', key: 'status', width: 10 },
  ];
  ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
  ws.mergeCells(1, 1, 1, cols.length);
  ws.getCell('A1').value = 'İzinli (Ücretsiz) Plaka Listesi — Firma / Daire Başkanlığı-Müdürlük Bazında';
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF003D7E' } };
  ws.mergeCells(2, 1, 2, cols.length);
  ws.getCell('A2').value = [meta.filterText, `Oluşturma: ${fmtDate()}`, `Toplam: ${plates.length} kayıt`].filter(Boolean).join('  |  ');
  ws.getCell('A2').font = { size: 10, color: { argb: 'FF555555' } };
  const head = ws.getRow(4);
  cols.forEach((c, i) => { head.getCell(i + 1).value = c.header; });
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF003D7E' } };
  head.alignment = { vertical: 'middle' };
  head.height = 22;

  for (const g of groups) for (const d of g.departments) for (const p of d.rows) {
    ws.addRow({
      firm: p.firm || '', group: p.personGroup || '',
      department: d.department === NO_DEPT ? '' : d.department,
      plate: p.plateNumber, driver: p.name || '', owner: ownerLabel(p.ownerType), kind: kindLabel(p.vehicleKind),
      vehicle: p.vehicleInfo || '', reference: p.reference || '', description: p.description || '', branch: p.branch?.name || '', status: statusLabel(p.isActive),
    });
  }
  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: cols.length } };
  ws.eachRow((row, n) => {
    if (n < 4) return;
    row.eachCell((cell) => {
      cell.border = { top: { style: 'thin', color: { argb: 'FFD0D7E2' } }, bottom: { style: 'thin', color: { argb: 'FFD0D7E2' } }, left: { style: 'thin', color: { argb: 'FFD0D7E2' } }, right: { style: 'thin', color: { argb: 'FFD0D7E2' } } };
    });
    if (n > 4 && n % 2 === 1) row.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F7FB' } }; });
  });

  // --- 2. sayfa: özet (firma / birim başına araç sayısı) ---
  const sm = wb.addWorksheet('Özet');
  sm.columns = [{ key: 'a', width: 34 }, { key: 'b', width: 44 }, { key: 'c', width: 14 }];
  sm.addRow(['Firma', 'Daire Başkanlığı / Müdürlük', 'Araç Sayısı']);
  const sh = sm.getRow(1);
  sh.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sh.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF003D7E' } };
  for (const g of groups) {
    const fr = sm.addRow([g.firm, '', count(g)]);
    fr.font = { bold: true };
    fr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE3ECF7' } };
    for (const d of g.departments) sm.addRow(['', d.department, d.rows.length]);
  }
  const tr = sm.addRow(['TOPLAM', '', plates.length]);
  tr.font = { bold: true };
  sm.getColumn(3).alignment = { horizontal: 'center' };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** meta: { filterText, branchText } */
function buildPdf(plates, meta = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true, info: { Title: 'İzinli Plaka Listesi', Author: 'ParkNet' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('R', FONT_REG);
    doc.registerFont('B', FONT_BOLD);

    const L = 30;
    const W = doc.page.width - 60; // 782
    const BOTTOM = doc.page.height - 42;
    const cols = [
      { key: 'plate', label: 'Plaka', w: 70 },
      { key: 'driver', label: 'Sürücü', w: 110 },
      { key: 'owner', label: 'Tür', w: 42 },
      { key: 'kind', label: 'Araç Türü', w: 70 },
      { key: 'vehicle', label: 'Araç', w: 140 },
      { key: 'reference', label: 'Referans', w: 110 },
      { key: 'description', label: 'Açıklama', w: 110 },
      { key: 'branch', label: 'Şube', w: 70 },
      { key: 'status', label: 'Durum', w: 60 },
    ];

    // Logo: kare görselin çevresindeki boşluğu kırparak yerleştirir
    const drawLogo = (x, y, h) => {
      const full = h / 0.66;                 // içerik yüksekliği görselin ~%66'sı
      const ox = x - full * 0.269;           // içerik sol kenarı ≈ %27
      const oy = y - full * 0.167;           // içerik üst kenarı ≈ %17
      doc.save();
      doc.rect(x, y, full * 0.462, h).clip();
      doc.image(LOGO, ox, oy, { width: full, height: full });
      doc.restore();
    };
    const drawHeader = () => {
      drawLogo(L, 24, 46);
      doc.font('B').fontSize(17).fillColor(NAVY).text('İzinli (Ücretsiz) Plaka Listesi', L + 70, 40, { width: W - 70, lineBreak: false });
      doc.moveTo(L, 80).lineTo(L + W, 80).lineWidth(1.2).strokeColor(NAVY).stroke();
      doc.y = 90;
    };
    drawHeader();
    doc.on('pageAdded', drawHeader);

    const ensure = (h) => { if (doc.y + h > BOTTOM) doc.addPage(); };
    const band = (text, right, { size, bg, fg, h }) => {
      const y = doc.y; // text() doc.y'yi kaydırdığı için başlangıç y'sini sabitle
      const ty = y + (h - size) / 2 - 1;
      doc.rect(L, y, W, h).fill(bg);
      doc.font('B').fontSize(size).fillColor(fg);
      doc.text(text, L + 8, ty, { width: W - 100, lineBreak: false, ellipsis: true });
      doc.text(right, L + W - 88, ty, { width: 80, align: 'right', lineBreak: false });
      doc.y = y + h;
    };
    const tableHead = () => {
      const y = doc.y; let x = L;
      doc.rect(L, y, W, 17).fill('#dbe6f4');
      doc.font('B').fontSize(8).fillColor(NAVY);
      for (const c of cols) { doc.text(c.label, x + 5, y + 5, { width: c.w - 10, lineBreak: false }); x += c.w; }
      doc.y = y + 17;
    };

    const groups = groupRows(plates);
    let deptCount = 0;
    if (!plates.length) {
      doc.font('R').fontSize(11).fillColor('#555555').text('Seçili filtrelere uygun kayıt bulunamadı.', L, 110);
    }
    for (const g of groups) {
      ensure(24 + 20 + 17 + 24);
      band(g.firm, `${count(g)} araç`, { size: 11, bg: NAVY, fg: '#ffffff', h: 22 });
      for (const d of g.departments) {
        deptCount++;
        ensure(20 + 17 + 24);
        band(d.department, `${d.rows.length} araç`, { size: 9, bg: '#e8eef7', fg: NAVY, h: 18 });
        tableHead();
        d.rows.forEach((p, i) => {
          const vals = {
            plate: p.plateNumber, driver: p.name || '-', owner: ownerLabel(p.ownerType), kind: kindLabel(p.vehicleKind) || '-',
            vehicle: p.vehicleInfo || '-', reference: p.reference || '-', description: p.description || '-', branch: p.branch?.name || '-', status: statusLabel(p.isActive),
          };
          doc.font('R').fontSize(8);
          const h = Math.max(...cols.map((c) => doc.heightOfString(vals[c.key], { width: c.w - 10 }))) + 8;
          if (doc.y + h > BOTTOM) { doc.addPage(); tableHead(); }
          const y = doc.y; let x = L;
          if (i % 2) doc.rect(L, y, W, h).fill('#f6f8fb');
          for (const c of cols) {
            doc.font(c.key === 'plate' ? 'B' : 'R').fontSize(8).fillColor(c.key === 'status' && !p.isActive ? '#b91c1c' : '#1a1a2e')
              .text(vals[c.key], x + 5, y + 4, { width: c.w - 10 });
            x += c.w;
          }
          doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.4).strokeColor('#dde3ec').stroke();
          doc.y = y + h;
        });
        doc.y += 8;
      }
      doc.y += 4;
    }

    if (plates.length) {
      ensure(30);
      doc.font('B').fontSize(10).fillColor(NAVY)
        .text(`Toplam: ${plates.length} araç  ·  ${groups.length} firma  ·  ${deptCount} birim`, L, doc.y + 4, { width: W, align: 'right' });
    }

    // Sayfa numaraları
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // alt kenar boşluğunda yazarken yeni sayfa açılmasın
      doc.font('R').fontSize(8).fillColor('#888888')
        .text(`ParkNet — Sayfa ${i + 1} / ${range.count}`, L, doc.page.height - 26, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { buildExcel, buildPdf, groupRows };
