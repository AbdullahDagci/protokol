const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

class ExportService {
  /**
   * Excel dosyası oluştur
   * @param {Array} data - Satır verileri
   * @param {Array} columns - { key, header, width? }
   * @param {string} title - Sayfa başlığı
   * @returns {Buffer}
   */
  static async generateExcel(data, columns, title = 'Rapor') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ParkNet';
    const ws = wb.addWorksheet(title);

    ws.columns = columns.map(c => ({ header: c.header, key: c.key, width: c.width || 18 }));

    // Header stili
    ws.getRow(1).font = { bold: true, size: 11 };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0EA5E9' } };
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

    data.forEach(row => ws.addRow(row));

    // Kenarlıklar
    ws.eachRow((row, idx) => {
      row.eachCell(cell => {
        cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      });
    });

    return await wb.xlsx.writeBuffer();
  }

  /**
   * PDF dosyası oluştur
   * @param {Array} data - Satır verileri
   * @param {Array} columns - { key, header, width? }
   * @param {string} title - Rapor başlığı
   * @param {object} meta - { branchName, dateRange, generatedBy }
   * @returns {Buffer}
   */
  static generatePDF(data, columns, title = 'Rapor', meta = {}) {
    return new Promise((resolve) => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
      const chunks = [];
      doc.on('data', c => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));

      // Başlık
      doc.fontSize(16).text('ParkNet - ' + title, { align: 'center' });
      doc.fontSize(9).text(
        [meta.branchName, meta.dateRange, `Oluşturma: ${new Date().toLocaleString('tr-TR')}`].filter(Boolean).join(' | '),
        { align: 'center' }
      );
      doc.moveDown();

      // Tablo
      const colWidths = columns.map(c => c.width || Math.floor(730 / columns.length));
      let x = 30;
      let y = doc.y;

      // Header
      doc.fontSize(8).font('Helvetica-Bold');
      columns.forEach((col, i) => {
        doc.rect(x, y, colWidths[i], 18).fill('#0ea5e9').stroke();
        doc.fillColor('#ffffff').text(col.header, x + 3, y + 4, { width: colWidths[i] - 6 });
        x += colWidths[i];
      });
      y += 18;
      doc.fillColor('#000000').font('Helvetica');

      // Rows
      data.forEach((row, ri) => {
        if (y > 550) { doc.addPage(); y = 30; }
        x = 30;
        const bg = ri % 2 === 0 ? '#f8fafc' : '#ffffff';
        columns.forEach((col, i) => {
          doc.rect(x, y, colWidths[i], 16).fill(bg).stroke('#e2e8f0');
          doc.fillColor('#1a1a2e').fontSize(7).text(String(row[col.key] ?? ''), x + 3, y + 4, { width: colWidths[i] - 6 });
          x += colWidths[i];
        });
        y += 16;
      });

      doc.end();
    });
  }
}

module.exports = { ExportService };
