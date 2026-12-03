/**
 * UBL-TR 2.1 E-Arşiv Fatura XML Builder
 *
 * GİB'in UBL-TR formatına uygun e-Arşiv fatura XML'i oluşturur.
 * Otopark hizmetleri için KDV oranı %10.
 */

const fs = require('fs');
const path = require('path');

const SENDER_VKN = () => process.env.IZIBIZ_SENDER_VKN || '1234567890';
const SENDER_MERSIS = () => process.env.IZIBIZ_SENDER_MERSIS || '';
const SENDER_NAME = () => process.env.IZIBIZ_SENDER_NAME || 'Erzurum Büyükşehir Belediyesi';
const SENDER_ADDRESS = () => process.env.IZIBIZ_SENDER_ADDRESS || '';
const SENDER_BUILDING_NO = () => process.env.IZIBIZ_SENDER_BUILDING_NO || '';
const SENDER_DISTRICT = () => process.env.IZIBIZ_SENDER_DISTRICT || 'Yakutiye';
const SENDER_CITY = () => process.env.IZIBIZ_SENDER_CITY || 'Erzurum';
const SENDER_POSTAL_CODE = () => process.env.IZIBIZ_SENDER_POSTAL_CODE || '';
const SENDER_TAX_OFFICE = () => process.env.IZIBIZ_SENDER_TAX_OFFICE || '';
const SENDER_PHONE = () => process.env.IZIBIZ_SENDER_PHONE || '';
const SENDER_FAX = () => process.env.IZIBIZ_SENDER_FAX || '';
const SENDER_EMAIL = () => process.env.IZIBIZ_SENDER_EMAIL || '';
const SENDER_WEBSITE = () => process.env.IZIBIZ_SENDER_WEBSITE || '';
const SENDER_GB = () => process.env.IZIBIZ_SENDER_GB || '';
const SENDER_PK = () => process.env.IZIBIZ_SENDER_PK || '';

// e-Arşiv XSLT şablonu — earsiv.xslt dosyasından okunur
let _xsltBase64Cache = null;
function getDefaultXsltBase64() {
  if (_xsltBase64Cache) return _xsltBase64Cache;
  const xsltPath = path.resolve(__dirname, '../../../earsiv.xslt');
  const xslt = fs.readFileSync(xsltPath, 'utf-8');
  _xsltBase64Cache = Buffer.from(xslt, 'utf-8').toString('base64');
  return _xsltBase64Cache;
}

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDate(date) {
  const d = new Date(date);
  return d.toISOString().split('T')[0]; // YYYY-MM-DD
}

function formatTime(date) {
  const d = new Date(date);
  return d.toTimeString().split(' ')[0]; // HH:MM:SS
}

/**
 * E-Arşiv fatura XML'i oluştur
 *
 * @param {object} params
 * @param {string} params.invoiceNumber - Fatura numarası (16 karakter)
 * @param {string} params.invoiceUuid - UUID
 * @param {Date}   params.issueDate - Fatura tarihi
 * @param {string} params.buyerName - Alıcı adı
 * @param {string} params.buyerTcNo - TC Kimlik No (11111111111 anonim)
 * @param {string} [params.buyerTaxNo] - Vergi No (tüzel kişi)
 * @param {string} [params.buyerEmail] - E-posta
 * @param {string} [params.buyerPhone] - Telefon
 * @param {object[]} params.lines - Fatura satırları
 * @param {string} params.lines[].name - Ürün/hizmet adı
 * @param {number} params.lines[].quantity - Miktar
 * @param {number} params.lines[].unitPrice - KDV hariç birim fiyat
 * @param {number} params.lines[].vatRate - KDV oranı (%)
 * @param {number} params.totalAmount - KDV dahil toplam
 * @param {number} params.vatAmount - KDV tutarı
 * @param {number} params.netAmount - KDV hariç tutar
 * @param {string} [params.buyerAddress] - Alıcı adresi
 * @param {string} [params.buyerCity] - Alıcı il
 * @param {string} [params.buyerDistrict] - Alıcı ilçe
 * @param {string} [params.notes] - Fatura notu
 * @returns {string} UBL-TR XML
 */
function buildEArchiveInvoiceXml(params) {
  const {
    invoiceNumber, invoiceUuid, issueDate,
    buyerName, buyerTcNo, buyerTaxNo,
    buyerEmail, buyerPhone,
    buyerAddress, buyerCity, buyerDistrict, buyerTaxOffice,
    lines, totalAmount, vatAmount, netAmount,
    notes,
    // e-Fatura (TICARIFATURA) modu — GİB'e kayıtlı mükellefe gönderim
    documentType = 'EARSIV', // 'EARSIV' | 'EFATURA'
    receiverAlias, // örn: "urn:mail:defaultpk@firma.com.tr" (EFATURA için zorunlu)
  } = params;
  const isEFatura = documentType === 'EFATURA';
  const profileId = isEFatura ? 'TICARIFATURA' : 'EARSIVFATURA';

  const date = formatDate(issueDate);
  const time = formatTime(issueDate);
  const isTuzel = !!buyerTaxNo;
  const tcOrVkn = buyerTaxNo || buyerTcNo || '11111111111';

  const lineItemsXml = lines.map((line, idx) => {
    const lineVat = (line.unitPrice * line.quantity * line.vatRate / 100).toFixed(2);
    const lineTotal = (line.unitPrice * line.quantity).toFixed(2);
    const lineTotalWithVat = (parseFloat(lineTotal) + parseFloat(lineVat)).toFixed(2);

    return `
    <cac:InvoiceLine>
      <cbc:ID>${idx + 1}</cbc:ID>
      <cbc:InvoicedQuantity unitCode="C62">${line.quantity}</cbc:InvoicedQuantity>
      <cbc:LineExtensionAmount currencyID="TRY">${lineTotal}</cbc:LineExtensionAmount>
      <cac:TaxTotal>
        <cbc:TaxAmount currencyID="TRY">${lineVat}</cbc:TaxAmount>
        <cac:TaxSubtotal>
          <cbc:TaxableAmount currencyID="TRY">${lineTotal}</cbc:TaxableAmount>
          <cbc:TaxAmount currencyID="TRY">${lineVat}</cbc:TaxAmount>
          <cbc:Percent>${line.vatRate}</cbc:Percent>
          <cac:TaxCategory>
            <cac:TaxScheme>
              <cbc:Name>KDV</cbc:Name>
              <cbc:TaxTypeCode>0015</cbc:TaxTypeCode>
            </cac:TaxScheme>
          </cac:TaxCategory>
        </cac:TaxSubtotal>
      </cac:TaxTotal>
      <cac:Item>
        <cbc:Name>${escapeXml(line.name)}</cbc:Name>
      </cac:Item>
      <cac:Price>
        <cbc:PriceAmount currencyID="TRY">${Number(line.unitPrice).toFixed(2)}</cbc:PriceAmount>
      </cac:Price>
    </cac:InvoiceLine>`;
  }).join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">

  <ext:UBLExtensions xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
    <ext:UBLExtension><ext:ExtensionContent /></ext:UBLExtension>
  </ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>TR1.2</cbc:CustomizationID>
  <cbc:ProfileID>${profileId}</cbc:ProfileID>
  <cbc:ID>${escapeXml(invoiceNumber)}</cbc:ID>
  <cbc:CopyIndicator>false</cbc:CopyIndicator>
  <cbc:UUID>${escapeXml(invoiceUuid)}</cbc:UUID>
  <cbc:IssueDate>${date}</cbc:IssueDate>
  <cbc:IssueTime>${time}</cbc:IssueTime>
  <cbc:InvoiceTypeCode>SATIS</cbc:InvoiceTypeCode>
  ${notes ? `<cbc:Note>${escapeXml(notes)}</cbc:Note>` : ''}
  <cbc:DocumentCurrencyCode>TRY</cbc:DocumentCurrencyCode>
  <cbc:LineCountNumeric>${lines.length}</cbc:LineCountNumeric>

  <cac:AdditionalDocumentReference>
    <cbc:ID>${escapeXml(invoiceUuid)}</cbc:ID>
    <cbc:IssueDate>${date}</cbc:IssueDate>
    <cbc:DocumentTypeCode>XSLT</cbc:DocumentTypeCode>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="application/xml" characterSetCode="UTF-8" filename="earsiv.xslt">${getDefaultXsltBase64()}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>ELEKTRONIK</cbc:ID>
    <cbc:IssueDate>${date}</cbc:IssueDate>
    <cbc:DocumentTypeCode>SendingType</cbc:DocumentTypeCode>
    <cbc:DocumentType>ELEKTRONIK</cbc:DocumentType>
    <cbc:DocumentDescription>ELEKTRONIK</cbc:DocumentDescription>
  </cac:AdditionalDocumentReference>

  <!-- İmza (İZİBİZ tarafından doldurulur) -->
  <cac:Signature>
    <cbc:ID schemeID="VKN_TCKN">${escapeXml(SENDER_VKN())}</cbc:ID>
    <cac:SignatoryParty>
      <cac:PartyIdentification>
        <cbc:ID schemeID="VKN">${escapeXml(SENDER_VKN())}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PostalAddress>
        ${SENDER_ADDRESS() ? `<cbc:StreetName>${escapeXml(SENDER_ADDRESS())}</cbc:StreetName>` : ''}
        <cbc:CitySubdivisionName>${escapeXml(SENDER_DISTRICT())}</cbc:CitySubdivisionName>
        <cbc:CityName>${escapeXml(SENDER_CITY())}</cbc:CityName>
        ${SENDER_POSTAL_CODE() ? `<cbc:PostalZone>${escapeXml(SENDER_POSTAL_CODE())}</cbc:PostalZone>` : ''}
        <cac:Country>
          <cbc:Name>Türkiye</cbc:Name>
        </cac:Country>
      </cac:PostalAddress>
    </cac:SignatoryParty>
    <cac:DigitalSignatureAttachment>
      <cac:ExternalReference>
        <cbc:URI>#Signature</cbc:URI>
      </cac:ExternalReference>
    </cac:DigitalSignatureAttachment>
  </cac:Signature>

  <!-- Satıcı -->
  <cac:AccountingSupplierParty>
    <cac:Party>
      ${SENDER_WEBSITE() ? `<cbc:WebsiteURI>${escapeXml(SENDER_WEBSITE())}</cbc:WebsiteURI>` : ''}
      <cac:PartyIdentification>
        <cbc:ID schemeID="VKN">${escapeXml(SENDER_VKN())}</cbc:ID>
      </cac:PartyIdentification>
      ${SENDER_MERSIS() ? `<cac:PartyIdentification>
        <cbc:ID schemeID="MERSISNO">${escapeXml(SENDER_MERSIS())}</cbc:ID>
      </cac:PartyIdentification>` : ''}
      <cac:PartyName>
        <cbc:Name>${escapeXml(SENDER_NAME())}</cbc:Name>
      </cac:PartyName>
      <cac:PostalAddress>
        ${SENDER_ADDRESS() ? `<cbc:StreetName>${escapeXml(SENDER_ADDRESS())}</cbc:StreetName>` : ''}
        ${SENDER_BUILDING_NO() ? `<cbc:BuildingNumber>${escapeXml(SENDER_BUILDING_NO())}</cbc:BuildingNumber>` : ''}
        <cbc:CitySubdivisionName>${escapeXml(SENDER_DISTRICT())}</cbc:CitySubdivisionName>
        <cbc:CityName>${escapeXml(SENDER_CITY())}</cbc:CityName>
        ${SENDER_POSTAL_CODE() ? `<cbc:PostalZone>${escapeXml(SENDER_POSTAL_CODE())}</cbc:PostalZone>` : ''}
        <cac:Country>
          <cbc:Name>Türkiye</cbc:Name>
        </cac:Country>
      </cac:PostalAddress>
      ${SENDER_TAX_OFFICE() ? `<cac:PartyTaxScheme>
        <cac:TaxScheme>
          <cbc:Name>${escapeXml(SENDER_TAX_OFFICE())}</cbc:Name>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>` : ''}
      ${(SENDER_PHONE() || SENDER_FAX() || SENDER_EMAIL()) ? `<cac:Contact>
        ${SENDER_PHONE() ? `<cbc:Telephone>${escapeXml(SENDER_PHONE())}</cbc:Telephone>` : ''}
        ${SENDER_FAX() ? `<cbc:Telefax>${escapeXml(SENDER_FAX())}</cbc:Telefax>` : ''}
        ${SENDER_EMAIL() ? `<cbc:ElectronicMail>${escapeXml(SENDER_EMAIL())}</cbc:ElectronicMail>` : ''}
      </cac:Contact>` : ''}
    </cac:Party>
  </cac:AccountingSupplierParty>

  <!-- Alıcı -->
  <cac:AccountingCustomerParty>
    <cac:Party>
      ${isEFatura && receiverAlias ? `<cbc:EndpointID schemeID="POSTA_KUTUSU">${escapeXml(receiverAlias)}</cbc:EndpointID>` : ''}
      <cac:PartyIdentification>
        <cbc:ID schemeID="${isTuzel ? 'VKN' : 'TCKN'}">${escapeXml(tcOrVkn)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name>${escapeXml(buyerName || 'PARKNET MÜŞTERİSİ')}</cbc:Name>
      </cac:PartyName>
      <cac:PostalAddress>
        ${buyerAddress ? `<cbc:StreetName>${escapeXml(buyerAddress)}</cbc:StreetName>` : ''}
        <cbc:CitySubdivisionName>${escapeXml(buyerDistrict || 'Merkez')}</cbc:CitySubdivisionName>
        <cbc:CityName>${escapeXml(buyerCity || 'Erzurum')}</cbc:CityName>
        <cac:Country>
          <cbc:Name>Türkiye</cbc:Name>
        </cac:Country>
      </cac:PostalAddress>
      ${isTuzel && buyerTaxOffice ? `<cac:PartyTaxScheme><cbc:Name>${escapeXml(buyerTaxOffice)}</cbc:Name><cac:TaxScheme><cbc:Name>VD</cbc:Name></cac:TaxScheme></cac:PartyTaxScheme>` : ''}
      ${buyerEmail ? `<cac:Contact><cbc:ElectronicMail>${escapeXml(buyerEmail)}</cbc:ElectronicMail>${buyerPhone ? `<cbc:Telephone>${escapeXml(buyerPhone)}</cbc:Telephone>` : ''}</cac:Contact>` : (buyerPhone ? `<cac:Contact><cbc:Telephone>${escapeXml(buyerPhone)}</cbc:Telephone></cac:Contact>` : '')}
      ${!isTuzel ? `<cac:Person><cbc:FirstName>${escapeXml((buyerName || 'NIHAI').split(' ')[0])}</cbc:FirstName><cbc:FamilyName>${escapeXml((buyerName || 'TUKETICI').split(' ').slice(1).join(' ') || 'TUKETICI')}</cbc:FamilyName></cac:Person>` : ''}
    </cac:Party>
  </cac:AccountingCustomerParty>

  <!-- Vergiler -->
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="TRY">${Number(vatAmount).toFixed(2)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="TRY">${Number(netAmount).toFixed(2)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="TRY">${Number(vatAmount).toFixed(2)}</cbc:TaxAmount>
      <cbc:Percent>${lines[0]?.vatRate || 10}</cbc:Percent>
      <cac:TaxCategory>
        <cac:TaxScheme>
          <cbc:Name>KDV</cbc:Name>
          <cbc:TaxTypeCode>0015</cbc:TaxTypeCode>
        </cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>

  <!-- Toplamlar -->
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="TRY">${Number(netAmount).toFixed(2)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="TRY">${Number(netAmount).toFixed(2)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="TRY">${Number(totalAmount).toFixed(2)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="TRY">${Number(totalAmount).toFixed(2)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>

  <!-- Satırlar -->
  ${lineItemsXml}

</Invoice>`;

  return xml;
}

module.exports = { buildEArchiveInvoiceXml };
