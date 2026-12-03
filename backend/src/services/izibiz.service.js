/**
 * İZİBİZ E-Arşiv Fatura SOAP Client
 *
 * İZİBİZ web servislerine SOAP üzerinden bağlanır.
 * Test modunda gerçek API çağrısı yapmaz, simüle eder.
 */

const crypto = require('crypto');
const logger = require('../config/logger');

const TEST_MODE = process.env.IZIBIZ_TEST_MODE === '1';

// WSDL URL'leri.
// Production Archive WSDL için local dosya kullanıyoruz — İZİBİZ load-balancer
// WSDL XSD import'larını ardışık isteklerde 503 ile reddediyor. Local WSDL ile parse edilir,
// asıl SOAP request yine prod endpoint'e (WSDL içindeki location) gider.
const path = require('path');
const WSDL_URLS = {
  test: {
    auth: 'https://efaturatest.izibiz.com.tr/AuthenticationWS?wsdl',
    archive: 'https://efaturatest.izibiz.com.tr/EIArchiveWS/EFaturaArchive?wsdl',
  },
  production: {
    auth: 'https://authenticationws.izibiz.com.tr/AuthenticationWS?wsdl',
    archive: path.join(__dirname, '..', '..', 'wsdl', 'archive.wsdl'),
  },
};

// Session cache
let cachedSessionId = null;
let sessionExpiresAt = 0;

class IzibizService {
  /**
   * SOAP client oluştur (lazy init)
   */
  static async _getSoapClient(wsdlUrl) {
    try {
      const soap = require('soap');
      // node-soap default `Accept-Encoding: none` gönderiyor — İZİBİZ load balancer
      // bunu reddedip 503 dönüyor. Hem WSDL yükleme hem SOAP request için override et.
      const headers = {
        'Accept-Encoding': 'gzip, deflate',
      };
      const client = await soap.createClientAsync(wsdlUrl, {
        wsdl_options: { timeout: 15000, wsdl_headers: headers },
        wsdl_headers: headers,
        forceSoap12Headers: false,
      });
      client.addHttpHeader('Accept-Encoding', 'gzip, deflate');
      return client;
    } catch (err) {
      logger.error(`[İZİBİZ] SOAP client oluşturulamadı: ${err.message}`);
      throw new Error(`İZİBİZ bağlantı hatası: ${err.message}`);
    }
  }

  /**
   * Login — SESSION_ID al (7 saat cache)
   */
  static async getSessionId() {
    if (cachedSessionId && Date.now() < sessionExpiresAt) {
      return cachedSessionId;
    }

    if (TEST_MODE) {
      cachedSessionId = `TEST-SESSION-${Date.now()}`;
      sessionExpiresAt = Date.now() + 7 * 60 * 60 * 1000;
      logger.info('[İZİBİZ] Test modu — simüle session oluşturuldu');
      return cachedSessionId;
    }

    const username = process.env.IZIBIZ_USERNAME;
    const password = process.env.IZIBIZ_PASSWORD;
    if (!username || !password) {
      throw new Error('İZİBİZ kullanıcı bilgileri tanımlı değil (IZIBIZ_USERNAME, IZIBIZ_PASSWORD)');
    }

    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
    const client = await this._getSoapClient(WSDL_URLS[env].auth);

    const [result] = await client.LoginAsync({
      REQUEST_HEADER: {
        SESSION_ID: '',
        APPLICATION_NAME: 'ParkNet',
        CHANNEL_NAME: 'ParkNet',
        COMPRESSED: 'N',
      },
      USER_NAME: username,
      PASSWORD: password,
    });

    cachedSessionId = result?.SESSION_ID || result?.REQUEST_RETURN?.SESSION_ID;
    if (!cachedSessionId) {
      throw new Error('İZİBİZ login başarısız — SESSION_ID alınamadı');
    }

    sessionExpiresAt = Date.now() + 7 * 60 * 60 * 1000; // 7 saat
    logger.info('[İZİBİZ] Login başarılı, session alındı');
    return cachedSessionId;
  }

  /**
   * E-Arşiv fatura gönder (WriteToArchiveExtended)
   * @param {string} ublXml - UBL-TR XML içeriği
   * @param {string} invoiceUuid - Fatura UUID
   * @returns {{ success: boolean, status?: string, error?: string }}
   */
  static async sendInvoice(ublXml, invoiceUuid) {
    if (TEST_MODE) {
      logger.info(`[İZİBİZ] Test modu — fatura simüle gönderildi: ${invoiceUuid}`);
      return { success: true, status: 'SUCCEEDED', response: { test: true, uuid: invoiceUuid } };
    }

    const sessionId = await this.getSessionId();
    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';

    try {
      // XML'i base64 encode et
      const invoiceContent = Buffer.from(ublXml, 'utf-8').toString('base64');

      // SOAP envelope'u manuel oluştur — node-soap library İZİBİZ load balancer ile
      // uyuşmuyordu (503). Raw HTTPS POST kullanıyoruz.
      // Element adı DİKKAT: `ArchiveInvoiceExtendedRequest` (WSDL schema element name)
      // değil `WriteToArchiveExtendedRequest` (operation name). Yanlışı 10015 döner.
      const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://schemas.i2i.com/ei/wsdl/archive">
  <soap:Body>
    <tns:ArchiveInvoiceExtendedRequest>
      <REQUEST_HEADER>
        <SESSION_ID>${sessionId}</SESSION_ID>
        <APPLICATION_NAME>ParkNet</APPLICATION_NAME>
        <COMPRESSED>N</COMPRESSED>
      </REQUEST_HEADER>
      <ArchiveInvoiceExtendedContent>
        <INVOICE_PROPERTIES>
          <EARSIV_FLAG>Y</EARSIV_FLAG>
          <EARSIV_PROPERTIES>
            <EARSIV_TYPE>NORMAL</EARSIV_TYPE>
          </EARSIV_PROPERTIES>
          <INVOICE_CONTENT>${invoiceContent}</INVOICE_CONTENT>
        </INVOICE_PROPERTIES>
      </ArchiveInvoiceExtendedContent>
    </tns:ArchiveInvoiceExtendedRequest>
  </soap:Body>
</soap:Envelope>`;

      const endpointHost = env === 'production' ? 'earsivws.izibiz.com.tr' : 'efaturatest.izibiz.com.tr';
      const result = await this._rawSoapPost(endpointHost, '/EIArchiveWS/EFaturaArchive', soapEnvelope);

      // SOAP response parse
      const responseBody = result.body;

      // ERROR_CODE kontrolü
      const errCodeMatch = responseBody.match(/<ERROR_CODE[^>]*>([^<]+)<\/ERROR_CODE>/);
      const errShortMatch = responseBody.match(/<ERROR_SHORT_DES[^>]*>([^<]+)<\/ERROR_SHORT_DES>/);
      const errDescMatch = responseBody.match(/<ERROR_DESC[^>]*>([^<]+)<\/ERROR_DESC>/);
      if (errCodeMatch && errCodeMatch[1] !== '0') {
        const errCode = errCodeMatch[1];
        const errMsg = (errShortMatch?.[1] || errDescMatch?.[1] || 'Bilinmeyen hata').trim();
        logger.error(`[İZİBİZ] E-Arşiv fatura reddedildi: ${invoiceUuid} — [${errCode}] ${errMsg}`);
        return { success: false, status: 'FAILED', error: `[${errCode}] ${errMsg}`, rawResponse: responseBody.substring(0, 500) };
      }

      // Başarı — WEB_KEY (PDF URL) parse et
      const webKeyMatch = responseBody.match(/<WEB_KEY[^>]*>([^<]+)<\/WEB_KEY>/);
      const webKey = webKeyMatch?.[1] || null;
      const returnCodeMatch = responseBody.match(/<RETURN_CODE[^>]*>([^<]+)<\/RETURN_CODE>/);
      const returnCode = returnCodeMatch?.[1];

      logger.info(`[İZİBİZ] E-Arşiv fatura gönderildi: ${invoiceUuid} | RETURN_CODE=${returnCode} | WEB_KEY=${webKey?.substring(0, 80)}`);
      return { success: true, status: 'SUCCEEDED', webKey, returnCode, rawResponse: responseBody.substring(0, 500) };

    } catch (err) {
      logger.error(`[İZİBİZ] E-Arşiv fatura gönderim hatası: ${invoiceUuid} — ${err.message}`);
      return { success: false, status: 'FAILED', error: err.message };
    }
  }

  /**
   * Raw HTTPS SOAP POST — node-soap bypass.
   * node-soap'ın İZİBİZ load balancer ile uyuşmaması nedeniyle kullanılıyor.
   */
  static _rawSoapPost(host, path, soapBody) {
    return new Promise((resolve, reject) => {
      const https = require('https');
      const body = soapBody;
      const req = https.request({
        host, port: 443, path, method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          'SOAPAction': '""',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'ParkNet-izibiz-client/1.0',
          'Accept': 'text/xml, application/xml',
        },
        timeout: 30000,
      }, (res) => {
        let data = '';
        res.on('data', (c) => data += c);
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ status: res.statusCode, body: data });
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data.substring(0, 200)}`));
          }
        });
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('İZİBİZ timeout')); });
      req.write(body);
      req.end();
    });
  }

  /**
   * E-Arşiv fatura durumu sorgula (GetEArchiveInvoiceStatus)
   */
  static async getInvoiceStatus(invoiceUuid) {
    if (TEST_MODE) {
      return { status: 'SUCCEEDED', description: 'Test modu — otomatik başarılı' };
    }

    const sessionId = await this.getSessionId();
    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
    const client = await this._getSoapClient(WSDL_URLS[env].archive);

    try {
      const [result] = await client.GetEArchiveInvoiceStatusAsync({
        REQUEST_HEADER: {
          SESSION_ID: sessionId,
          APPLICATION_NAME: 'ParkNet',
        },
        UUID: invoiceUuid,
      });

      // Gerçek yanıt yapısı: result.INVOICE[0].HEADER.STATUS_DESC / .STATUS / .WEB_KEY
      const header = Array.isArray(result?.INVOICE) ? result.INVOICE[0]?.HEADER : result?.INVOICE?.HEADER;
      const statusDesc = header?.STATUS_DESC || result?.INVOICE_STATUS || result?.STATUS || 'UNKNOWN';
      const statusCode = header?.STATUS; // sayısal kod (örn. "130" = RAPORLANDI)
      const webKey = header?.WEB_KEY || null; // fatura görüntüleme URL'i (PDF)
      const rawStatus = String(statusDesc);
      // TR harf dönüşümü (İ→I, Ş→S, Ğ→G, Ü→U, Ö→O, Ç→C) ve büyük harf
      let normalized = rawStatus.toUpperCase().replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C');
      if (normalized.includes('SUCCEED') || normalized.includes('COMPLETE') || normalized.includes('RAPORLAN') || normalized.includes('BASARILI')) normalized = 'SUCCEEDED';
      else if (normalized.includes('FAIL') || normalized.includes('ERROR') || normalized.includes('BASARISIZ') || normalized.includes('HATA') || normalized.includes('REDDEDIL')) normalized = 'FAILED';
      else if (normalized.includes('PROCESS') || normalized.includes('QUEUE') || normalized.includes('ISLENIYOR') || normalized.includes('KUYRUK') || normalized.includes('BEKLIYOR')) normalized = 'PROCESSING';
      else if (normalized.includes('SIGN') || normalized.includes('IMZALAN')) normalized = 'SIGNED';
      else if (normalized.includes('SENT') || normalized.includes('GONDERIL')) normalized = 'SENT';

      logger.info(`[İZİBİZ] Durum: ${invoiceUuid} — ham="${rawStatus}" (kod=${statusCode}) → normalize="${normalized}"`);
      return { status: normalized, description: rawStatus, statusCode, pdfUrl: webKey, response: result };
    } catch (err) {
      logger.error(`[İZİBİZ] Durum sorgulama hatası: ${invoiceUuid} — ${err.message}`);
      return { status: 'UNKNOWN', error: err.message };
    }
  }

  /**
   * E-Arşiv fatura listesi (tarih bazlı) — mutabakat için
   * @param {Date|string} startDate - başlangıç (ISO veya Date)
   * @param {Date|string} endDate - bitiş
   * @param {object} opts - { limit, headerOnly }
   * @returns {{ success: boolean, invoices: Array, error?: string }}
   */
  static async getEArchiveInvoiceList(startDate, endDate, opts = {}) {
    if (TEST_MODE) {
      return { success: true, invoices: [], message: 'Test modu — boş liste' };
    }

    const sessionId = await this.getSessionId();
    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
    const endpointHost = env === 'production' ? 'earsivws.izibiz.com.tr' : 'efaturatest.izibiz.com.tr';

    const toIso = (d) => {
      const dt = (d instanceof Date) ? d : new Date(d);
      return dt.toISOString().slice(0, 19);
    };

    const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://schemas.i2i.com/ei/wsdl/archive">
  <soap:Body>
    <tns:GetEArchiveInvoiceListRequest>
      <REQUEST_HEADER><SESSION_ID>${sessionId}</SESSION_ID><APPLICATION_NAME>ParkNet</APPLICATION_NAME></REQUEST_HEADER>
      <LIMIT>${opts.limit || 1000}</LIMIT>
      <START_DATE>${toIso(startDate)}</START_DATE>
      <END_DATE>${toIso(endDate)}</END_DATE>
      <HEADER_ONLY>${opts.headerOnly === false ? 'N' : 'Y'}</HEADER_ONLY>
    </tns:GetEArchiveInvoiceListRequest>
  </soap:Body>
</soap:Envelope>`;

    try {
      const result = await this._rawSoapPost(endpointHost, '/EIArchiveWS/EFaturaArchive', soapEnvelope);
      const rawXml = result.body || '';
      logger.info(`[İZİBİZ] GetEArchiveInvoiceList HTTP=${result.statusCode}, ${rawXml.length} byte`);

      // Hata kontrolü
      const errCodeMatch = /<ERROR_CODE>([^<]+)<\/ERROR_CODE>[\s\S]*?<ERROR_SHORT_DES>([^<]+)<\/ERROR_SHORT_DES>/.exec(rawXml);
      if (errCodeMatch) {
        logger.warn(`[İZİBİZ] Hata kodu: ${errCodeMatch[1]} — ${errCodeMatch[2]}`);
        return { success: false, invoices: [], error: `[${errCodeMatch[1]}] ${errCodeMatch[2]}` };
      }

      // INVOICE blokları parse et
      const invoices = [];
      const re = /<INVOICE[^>]*>([\s\S]*?)<\/INVOICE>/g;
      let m;
      while ((m = re.exec(rawXml)) !== null) {
        const block = m[1];
        const get = (tag) => {
          const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(block);
          return r ? r[1].trim() : null;
        };
        invoices.push({
          invoiceId: get('INVOICE_ID'),
          uuid: get('UUID'),
          customerName: get('CUSTOMER_NAME'),
          customerIdentifier: get('CUSTOMER_IDENTIFIER'),
          invoiceType: get('INVOICE_TYPE'),
          status: get('STATUS'),
          statusCode: get('STATUS_CODE'),
          issueDate: get('ISSUE_DATE'),
          payableAmount: parseFloat(get('PAYABLE_AMOUNT') || 0),
          taxableAmount: parseFloat(get('TAXABLE_AMOUNT') || 0),
          currency: get('CURRENCY_CODE') || 'TRY',
          reported: get('REPORTED'),
        });
      }

      logger.info(`[İZİBİZ] Liste: ${invoices.length} fatura (${toIso(startDate)} → ${toIso(endDate)})`);
      return { success: true, invoices, total: invoices.length };
    } catch (err) {
      logger.error(`[İZİBİZ] Liste hatası: ${err.message}`);
      return { success: false, invoices: [], error: err.message };
    }
  }

  /**
   * E-Arşiv fatura al (ReadFromArchive)
   */
  static async getInvoicePdf(invoiceUuid) {
    if (TEST_MODE) {
      return { success: true, content: null, message: 'Test modu — PDF mevcut değil' };
    }

    const sessionId = await this.getSessionId();
    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
    const client = await this._getSoapClient(WSDL_URLS[env].archive);

    try {
      const [result] = await client.ReadFromArchiveAsync({
        REQUEST_HEADER: {
          SESSION_ID: sessionId,
          APPLICATION_NAME: 'ParkNet',
        },
        INVOICEID: invoiceUuid,
        PORTAL_DIRECTION: 'OUT',
        PROFILE: 'PDF',
      });

      const content = result?.INVOICE?.CONTENT || result?.CONTENT;
      return { success: true, content: content ? Buffer.from(content, 'base64') : null };
    } catch (err) {
      logger.error(`[İZİBİZ] PDF alma hatası: ${invoiceUuid} — ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /**
   * E-Arşiv fatura iptal (CancelEArchiveInvoice)
   * @param {string} invoiceUuid - Fatura UUID
   * @returns {{ success: boolean, error?: string }}
   */
  static async cancelInvoice(invoiceUuid) {
    if (TEST_MODE) {
      logger.info(`[İZİBİZ] Test modu — fatura simüle iptal edildi: ${invoiceUuid}`);
      return { success: true };
    }

    const sessionId = await this.getSessionId();
    const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
    const client = await this._getSoapClient(WSDL_URLS[env].archive);

    try {
      // Önce silmeyi dene (RAPORLANACAK durumundaki faturalar silinebilir)
      let result;
      try {
        [result] = await client.CancelEArchiveInvoiceAsync({
          REQUEST_HEADER: { SESSION_ID: sessionId, APPLICATION_NAME: 'ParkNet' },
          CancelEArsivInvoiceContent: { FATURA_UUID: invoiceUuid, DELETE_FLAG: 'Y' },
        });
      } catch (deleteErr) {
        // Silme başarısız — iptal talebi gönder (RAPORLANDI durumu için)
        logger.info(`[İZİBİZ] Silme başarısız, iptal talebi deneniyor: ${invoiceUuid}`);
        [result] = await client.CancelEArchiveInvoiceAsync({
          REQUEST_HEADER: { SESSION_ID: sessionId, APPLICATION_NAME: 'ParkNet' },
          CancelEArsivInvoiceContent: { FATURA_UUID: invoiceUuid, IPTAL_NOTU: 'Kurumsal fatura ile değiştirildi' },
        });
      }

      // "Silinemez" hatası → iptal talebi gönder
      if (result?.ERROR_TYPE?.ERROR_CODE === 10020) {
        logger.info(`[İZİBİZ] Fatura raporlanmış, iptal talebi gönderiliyor: ${invoiceUuid}`);
        [result] = await client.CancelEArchiveInvoiceAsync({
          REQUEST_HEADER: { SESSION_ID: sessionId, APPLICATION_NAME: 'ParkNet' },
          CancelEArsivInvoiceContent: { FATURA_UUID: invoiceUuid, IPTAL_NOTU: 'Kurumsal fatura ile değiştirildi' },
        });
      }

      // Hata kontrolü
      if (result?.ERROR_TYPE?.ERROR_CODE) {
        const errCode = result.ERROR_TYPE.ERROR_CODE;
        const errMsg = result.ERROR_TYPE.ERROR_SHORT_DES || 'Bilinmeyen hata';
        logger.error(`[İZİBİZ] E-Arşiv fatura iptal edilemedi: ${invoiceUuid} — [${errCode}] ${errMsg}`);
        return { success: false, error: errMsg };
      }

      const returnCode = result?.REQUEST_RETURN?.RETURN_CODE;
      if (returnCode === '0' || returnCode === 0 || !returnCode) {
        logger.info(`[İZİBİZ] E-Arşiv fatura iptal edildi: ${invoiceUuid}`);
        return { success: true, response: result };
      } else {
        const errorMsg = result?.REQUEST_RETURN?.RETURN_MESSAGE || 'Bilinmeyen hata';
        logger.error(`[İZİBİZ] E-Arşiv fatura iptal edilemedi: ${invoiceUuid} — ${errorMsg}`);
        return { success: false, error: errorMsg };
      }
    } catch (err) {
      logger.error(`[İZİBİZ] E-Arşiv fatura iptal hatası: ${invoiceUuid} — ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /**
   * Session'ı temizle (logout veya hata durumunda)
   */
  static clearSession() {
    cachedSessionId = null;
    sessionExpiresAt = 0;
  }

  /**
   * VKN'nin GİB e-Fatura mükellefi olup olmadığını kontrol et (GetUserList).
   * Kayıtlıysa etiket (alias) listesi döner — e-Fatura göndermek için PK alias gerekli.
   *
   * @param {string} vkn - 10 haneli VKN (tüzel) veya 11 haneli TCKN (şahıs şirketi)
   * @returns {{ registered: boolean, aliases: string[], error?: string }}
   */
  static async checkEFaturaRegistered(vkn) {
    if (TEST_MODE) {
      logger.info(`[İZİBİZ] Test modu — e-Fatura check simüle: ${vkn}`);
      return { registered: true, aliases: [`urn:mail:test@${vkn}.com.tr`] };
    }

    try {
      const sessionId = await this.getSessionId();
      const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
      const host = env === 'production' ? 'efaturaws.izibiz.com.tr' : 'efaturatest.izibiz.com.tr';

      const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://schemas.i2i.com/ei/wsdl">
  <soap:Body>
    <tns:CheckUserRequest>
      <REQUEST_HEADER>
        <SESSION_ID>${sessionId}</SESSION_ID>
        <APPLICATION_NAME>ParkNet</APPLICATION_NAME>
        <COMPRESSED>N</COMPRESSED>
      </REQUEST_HEADER>
      <USER>
        <IDENTIFIER>${escapeXmlText(vkn)}</IDENTIFIER>
      </USER>
    </tns:CheckUserRequest>
  </soap:Body>
</soap:Envelope>`;

      const result = await this._rawSoapPost(host, '/EInvoiceWS', soapEnvelope);
      const body = result.body;

      // ERROR_CODE check
      const errCodeMatch = body.match(/<ERROR_CODE[^>]*>([^<]+)<\/ERROR_CODE>/);
      if (errCodeMatch && errCodeMatch[1] !== '0') {
        // Mükellef bulunamadı → kayıtlı değil
        const errCode = errCodeMatch[1];
        if (errCode === '3101' || errCode === '9001' || /bulunamad/i.test(body)) {
          return { registered: false, aliases: [] };
        }
        const errShort = body.match(/<ERROR_SHORT_DES[^>]*>([^<]+)<\/ERROR_SHORT_DES>/)?.[1] || 'Bilinmeyen hata';
        return { registered: false, aliases: [], error: `[${errCode}] ${errShort}` };
      }

      // USERS/USER → ALIAS listesi
      const userMatches = [...body.matchAll(/<USER[^>]*>([\s\S]*?)<\/USER>/g)];
      const aliases = [];
      for (const u of userMatches) {
        const aliasMatch = u[1].match(/<ALIAS[^>]*>([^<]+)<\/ALIAS>/);
        if (aliasMatch) aliases.push(aliasMatch[1].trim());
      }

      return { registered: aliases.length > 0, aliases };
    } catch (err) {
      logger.error(`[İZİBİZ] e-Fatura check hatası: ${vkn} — ${err.message}`);
      return { registered: false, aliases: [], error: err.message };
    }
  }

  /**
   * e-Fatura (TICARIFATURA) gönder — GİB'e kayıtlı mükellefe direk fatura.
   *
   * @param {string} ublXml - UBL-TR XML (ProfileID=TICARIFATURA içermeli)
   * @param {string} invoiceUuid - Fatura UUID
   * @returns {{ success: boolean, status?: string, error?: string, rawResponse?: string }}
   */
  static async sendEFatura(ublXml, invoiceUuid) {
    if (TEST_MODE) {
      logger.info(`[İZİBİZ] Test modu — e-Fatura simüle gönderildi: ${invoiceUuid}`);
      return { success: true, status: 'QUEUED', response: { test: true, uuid: invoiceUuid } };
    }

    try {
      const sessionId = await this.getSessionId();
      const env = process.env.IZIBIZ_ENV === 'production' ? 'production' : 'test';
      const host = env === 'production' ? 'efaturaws.izibiz.com.tr' : 'efaturatest.izibiz.com.tr';

      const invoiceContent = Buffer.from(ublXml, 'utf-8').toString('base64');

      const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="http://schemas.i2i.com/ei/wsdl">
  <soap:Body>
    <tns:SendInvoiceRequest>
      <REQUEST_HEADER>
        <SESSION_ID>${sessionId}</SESSION_ID>
        <APPLICATION_NAME>ParkNet</APPLICATION_NAME>
        <COMPRESSED>N</COMPRESSED>
      </REQUEST_HEADER>
      <INVOICE>
        <HEADER><STATUS>SENDING</STATUS></HEADER>
        <CONTENT>${invoiceContent}</CONTENT>
      </INVOICE>
    </tns:SendInvoiceRequest>
  </soap:Body>
</soap:Envelope>`;

      const result = await this._rawSoapPost(host, '/EInvoiceWS', soapEnvelope);
      const body = result.body;

      const errCodeMatch = body.match(/<ERROR_CODE[^>]*>([^<]+)<\/ERROR_CODE>/);
      if (errCodeMatch && errCodeMatch[1] !== '0') {
        const errCode = errCodeMatch[1];
        const errShort = body.match(/<ERROR_SHORT_DES[^>]*>([^<]+)<\/ERROR_SHORT_DES>/)?.[1] || '';
        const errDesc = body.match(/<ERROR_DESC[^>]*>([^<]+)<\/ERROR_DESC>/)?.[1] || '';
        const errMsg = (errShort || errDesc || 'Bilinmeyen hata').trim();
        logger.error(`[İZİBİZ] e-Fatura reddedildi: ${invoiceUuid} — [${errCode}] ${errMsg}`);
        return { success: false, status: 'FAILED', error: `[${errCode}] ${errMsg}`, rawResponse: body.substring(0, 500) };
      }

      logger.info(`[İZİBİZ] e-Fatura gönderildi (SENDING): ${invoiceUuid}`);
      return { success: true, status: 'SENDING', rawResponse: body.substring(0, 500) };
    } catch (err) {
      logger.error(`[İZİBİZ] e-Fatura gönderim hatası: ${invoiceUuid} — ${err.message}`);
      return { success: false, status: 'FAILED', error: err.message };
    }
  }
}

function escapeXmlText(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

module.exports = { IzibizService };
