/**
 * ParkNet - Hikvision ISAPI istemcisi
 *
 * Kamera yönetimi için: bağlantı testi, snapshot/MJPEG, bariyer (alarm output),
 * plaka whitelist'i. ANPR olaylarını şube bilgisayarındaki ParkNet Desktop işler;
 * sunucu tarafında ANPR işleme yoktur.
 *
 * Hikvision ISAPI HTTP Digest Authentication kullanır (RFC 2617)
 */

const http = require('http');
const crypto = require('crypto');
const { parseStringPromise } = require('xml2js');
const { prisma } = require('../config/database');
const logger = require('../config/logger');

class HikvisionISAPI {
  constructor(camera) {
    this.camera = camera;
    const { decrypt } = require('../config/encryption');
    this.ip = camera.ipAddress;
    this.port = camera.port || 80;
    this.username = camera.username || 'admin';
    this.password = decrypt(camera.password);
    this.baseUrl = `http://${this.ip}:${this.port}`;
  }

  /**
   * HTTP Digest Authentication ile ISAPI isteği gönder
   */
  async request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, this.baseUrl);

      // İlk istek (401 alacağız)
      const firstHeaders = {
        'Content-Type': 'application/xml',
        Accept: 'application/xml',
      };
      if (body) firstHeaders['Content-Length'] = Buffer.byteLength(body);

      const firstReq = http.request(
        {
          hostname: this.ip,
          port: this.port,
          path: url.pathname + url.search,
          method,
          timeout: parseInt(process.env.HIKVISION_TIMEOUT) || 5000,
          headers: firstHeaders,
        },
        (res) => {
          if (res.statusCode === 401) {
            // Digest auth challenge'ı parse et
            const wwwAuth = res.headers['www-authenticate'];
            if (!wwwAuth) return reject(new Error('WWW-Authenticate header yok'));
            res.resume(); // drain response

            const authParams = this._parseDigestChallenge(wwwAuth);
            const authHeader = this._buildDigestAuth(method, url.pathname, authParams);

            // İkinci istek (auth ile)
            const authHeaders = {
              'Content-Type': 'application/xml',
              Accept: 'application/xml',
              Authorization: authHeader,
            };
            if (body) authHeaders['Content-Length'] = Buffer.byteLength(body);

            const authReq = http.request(
              {
                hostname: this.ip,
                port: this.port,
                path: url.pathname + url.search,
                method,
                timeout: parseInt(process.env.HIKVISION_TIMEOUT) || 5000,
                headers: authHeaders,
              },
              (authRes) => {
                let data = '';
                authRes.on('data', (chunk) => (data += chunk));
                authRes.on('end', () => {
                  if (authRes.statusCode >= 200 && authRes.statusCode < 300) {
                    resolve({ status: authRes.statusCode, data, headers: authRes.headers });
                  } else {
                    reject(new Error(`ISAPI hata: ${authRes.statusCode} - ${data}`));
                  }
                });
              }
            );

            authReq.on('error', reject);
            authReq.on('timeout', () => {
              authReq.destroy();
              reject(new Error('ISAPI isteği zaman aşımı'));
            });

            if (body) authReq.write(body);
            authReq.end();
          } else if (res.statusCode >= 200 && res.statusCode < 300) {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }));
          } else {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => reject(new Error(`ISAPI hata: ${res.statusCode} - ${data}`)));
          }
        }
      );

      firstReq.on('error', reject);
      firstReq.on('timeout', () => {
        firstReq.destroy();
        reject(new Error('ISAPI bağlantı zaman aşımı'));
      });

      if (body) firstReq.write(body);
      firstReq.end();
    });
  }

  /**
   * Digest Authentication challenge parse
   */
  _parseDigestChallenge(header) {
    const params = {};
    const regex = /(\w+)=(?:"([^"]+)"|([^\s,]+))/g;
    let match;
    while ((match = regex.exec(header)) !== null) {
      params[match[1]] = match[2] || match[3];
    }
    return params;
  }

  /**
   * Digest Authentication header oluştur
   */
  _buildDigestAuth(method, uri, params) {
    const nc = '00000001';
    const cnonce = crypto.randomBytes(16).toString('hex');

    const ha1 = crypto
      .createHash('md5')
      .update(`${this.username}:${params.realm}:${this.password}`)
      .digest('hex');

    const ha2 = crypto.createHash('md5').update(`${method}:${uri}`).digest('hex');

    const response = crypto
      .createHash('md5')
      .update(`${ha1}:${params.nonce}:${nc}:${cnonce}:${params.qop || 'auth'}:${ha2}`)
      .digest('hex');

    return (
      `Digest username="${this.username}", realm="${params.realm}", ` +
      `nonce="${params.nonce}", uri="${uri}", algorithm=MD5, ` +
      `qop=${params.qop || 'auth'}, nc=${nc}, cnonce="${cnonce}", ` +
      `response="${response}"` +
      (params.opaque ? `, opaque="${params.opaque}"` : '')
    );
  }

  /**
   * HTTP Digest Authentication ile binary (Buffer) istek gönder (snapshot vb.)
   */
  async requestBinary(method, path) {
    return new Promise((resolve, reject) => {
      const url = new URL(path, this.baseUrl);

      const makeRequest = (authHeader) => {
        const headers = { Accept: '*/*' };
        if (authHeader) headers.Authorization = authHeader;

        const req = http.request(
          {
            hostname: this.ip,
            port: this.port,
            path: url.pathname + url.search,
            method,
            timeout: parseInt(process.env.HIKVISION_TIMEOUT) || 5000,
            headers,
          },
          (res) => {
            if (res.statusCode === 401 && !authHeader) {
              // Digest auth challenge
              const wwwAuth = res.headers['www-authenticate'];
              if (!wwwAuth) return reject(new Error('WWW-Authenticate header yok'));
              res.resume(); // drain
              const authParams = this._parseDigestChallenge(wwwAuth);
              const digest = this._buildDigestAuth(method, url.pathname, authParams);
              makeRequest(digest);
              return;
            }

            if (res.statusCode >= 200 && res.statusCode < 300) {
              const chunks = [];
              res.on('data', (chunk) => chunks.push(chunk));
              res.on('end', () => {
                resolve({
                  data: Buffer.concat(chunks),
                  contentType: res.headers['content-type'] || 'application/octet-stream',
                });
              });
            } else {
              let data = '';
              res.on('data', (chunk) => (data += chunk));
              res.on('end', () => reject(new Error(`ISAPI hata: ${res.statusCode} - ${data}`)));
            }
          }
        );

        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error('ISAPI isteği zaman aşımı'));
        });
        req.end();
      };

      makeRequest(null);
    });
  }

  /**
   * Kameradan anlık görüntü (snapshot) al
   * Hikvision ISAPI: /ISAPI/Streaming/channels/{channel}/picture
   * channel 101 = ana akış kanal 1
   */
  async getSnapshot(channel = 101) {
    return this.requestBinary('GET', `/ISAPI/Streaming/channels/${channel}/picture`);
  }

  /**
   * MJPEG stream proxy — kameradan sürekli video akışı al
   * Hikvision ISAPI: /ISAPI/Streaming/channels/{channel}/httpPreview
   * channel 101 = ana akış, 102 = alt akış (daha düşük çözünürlük, daha az bant genişliği)
   * Dönen response doğrudan pipe edilir (multipart/x-mixed-replace)
   */
  /**
   * Bir streaming channel'ın codec'ini MJPEG'e çevirir.
   * Browser <img> MJPEG stream'ini native render edebilir, H.264/H.265 edemez.
   * @param {number} channel — hangi kanal (102 = sub stream tipik olarak)
   */
  async setStreamCodec(channel, codec = 'MJPEG') {
    // Mevcut config'i çek — tüm alanları koruyup sadece codec/resolution/bitrate değiştir
    const getRes = await this.request('GET', `/ISAPI/Streaming/channels/${channel}`);
    let xml = getRes.data;

    // videoCodecType değiştir
    xml = xml.replace(/<videoCodecType>[^<]+<\/videoCodecType>/, `<videoCodecType>${codec}</videoCodecType>`);

    // MJPEG için mantıklı varsayılanlar (bandwidth için)
    if (codec === 'MJPEG') {
      // Çözünürlüğü alt akış için 704x576'da bırak (kamera değiştiriyorsa korur)
      // Bitrate 2048 kbps MJPEG için makul
      xml = xml.replace(/<constantBitRate>[^<]+<\/constantBitRate>/, '<constantBitRate>2048</constantBitRate>');
      xml = xml.replace(/<vbrUpperCap>[^<]+<\/vbrUpperCap>/, '<vbrUpperCap>2048</vbrUpperCap>');
    }

    const putRes = await this.request('PUT', `/ISAPI/Streaming/channels/${channel}`, xml);
    return { success: putRes.statusCode >= 200 && putRes.statusCode < 300, status: putRes.statusCode, response: putRes.data };
  }

  /**
   * JPEG snapshot'ı Buffer olarak çek — binary safe (request() string döndürüyor)
   */
  fetchPictureBuffer(channel = 102) {
    const picturePath = `/ISAPI/Streaming/channels/${channel}/picture`;
    return new Promise((resolve, reject) => {
      const makeReq = (authHeader) => {
        const headers = { Accept: 'image/jpeg' };
        if (authHeader) headers.Authorization = authHeader;
        const r = http.request({ hostname: this.ip, port: this.port, path: picturePath, method: 'GET', headers, timeout: 3000 }, (res) => {
          if (res.statusCode === 401 && !authHeader) {
            const wwwAuth = res.headers['www-authenticate'];
            if (!wwwAuth) return reject(new Error('WWW-Authenticate yok'));
            res.resume();
            const authParams = this._parseDigestChallenge(wwwAuth);
            const digest = this._buildDigestAuth('GET', picturePath, authParams);
            makeReq(digest).end();
            return;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
          } else {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => reject(new Error(`ISAPI hata: ${res.statusCode}`)));
          }
        });
        r.on('error', reject);
        r.on('timeout', () => { r.destroy(new Error('Picture timeout')); });
        return r;
      };
      makeReq(null).end();
    });
  }

  /**
   * Manuel MJPEG stream — Hikvision httpPreview MJPEG için desteklemediği için
   * /picture endpoint'inden JPEG snapshot'ları hızla çekip multipart/x-mixed-replace olarak akıtıyoruz.
   * Browser <img> bu formatı native render eder.
   *
   * @param {number} channel — 101 (main) veya 102 (sub). Ana akış yüksek çözünürlük, alt akış daha az bandwidth.
   * @param {Function} onResponse — stream Readable; express'te res.pipe(stream) yerine stream.on('data') ile yazacağız
   * @param {Function} onError
   */
  streamMJPEG(channel = 102, onResponse, onError) {
    const { PassThrough } = require('stream');
    const stream = new PassThrough();
    const boundary = 'parknet-mjpeg-boundary';

    // İlk olarak multipart header ile pseudo-response oluştur
    const pseudoRes = {
      headers: { 'content-type': `multipart/x-mixed-replace;boundary=${boundary}` },
      pipe: (dest) => stream.pipe(dest),
      destroy: () => {
        stopped = true;
        stream.end();
      },
      on: (ev, cb) => stream.on(ev, cb),
    };

    let stopped = false;
    const INTERVAL_MS = 100; // ~10 fps
    const picturePath = `/ISAPI/Streaming/channels/${channel}/picture`;

    const fetchFrame = () => new Promise((resolve, reject) => {
      // this.request ile JPEG al
      this.request('GET', picturePath).then(r => {
        // data string — binary JPEG için buffer lazım
        // request()'in data'sı string (utf8). JPEG binary! Düzgün buffer için farklı yöntem lazım.
        resolve(r.data);
      }).catch(reject);
    });

    // request() string döndürüyor — binary JPEG için özel request yapmalıyız
    const fetchFrameBuffer = () => new Promise((resolve, reject) => {
      const makeReq = (authHeader) => {
        const headers = { Accept: 'image/jpeg' };
        if (authHeader) headers.Authorization = authHeader;
        const r = http.request({ hostname: this.ip, port: this.port, path: picturePath, method: 'GET', headers }, (res) => {
          if (res.statusCode === 401 && !authHeader) {
            const wwwAuth = res.headers['www-authenticate'];
            if (!wwwAuth) return reject(new Error('WWW-Authenticate yok'));
            res.resume();
            const authParams = this._parseDigestChallenge(wwwAuth);
            const digest = this._buildDigestAuth('GET', picturePath, authParams);
            makeReq(digest).end();
            return;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
          } else {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => reject(new Error(`ISAPI hata: ${res.statusCode} - ${data.substring(0, 200)}`)));
          }
        });
        r.on('error', reject);
        return r;
      };
      makeReq(null).end();
    });

    // İlk frame'i hemen al — hata varsa callback
    fetchFrameBuffer().then((firstJpeg) => {
      onResponse(pseudoRes);
      // İlk frame'i yaz
      stream.write(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${firstJpeg.length}\r\n\r\n`);
      stream.write(firstJpeg);
      stream.write('\r\n');

      // Loop — sürekli yeni frame
      const tick = async () => {
        if (stopped) return;
        try {
          const buf = await fetchFrameBuffer();
          if (stopped) return;
          stream.write(`--${boundary}\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
          stream.write(buf);
          stream.write('\r\n');
        } catch (err) {
          // Tek frame hatası stream'i düşürmesin — bir sonrakini dene
          logger.warn(`[MJPEG] Frame hatası: ${err.message}`);
        }
        setTimeout(tick, INTERVAL_MS);
      };
      setTimeout(tick, INTERVAL_MS);
    }).catch((err) => {
      onError(err);
    });

    // Stream destroy olunca temizlik
    stream.on('close', () => { stopped = true; });
  }

  // ========== ANPR İŞLEMLERİ ==========

  /**
   * Kamera cihaz bilgilerini al
   */
  async getDeviceInfo() {
    const res = await this.request('GET', '/ISAPI/System/deviceInfo');
    return parseStringPromise(res.data, { explicitArray: false });
  }

  /**
   * Kamera ANPR yeteneğini kontrol et
   */
  async checkAnprCapability() {
    try {
      const res = await this.request('GET', '/ISAPI/System/capabilities');
      const caps = await parseStringPromise(res.data, { explicitArray: false });
      return caps;
    } catch (err) {
      logger.error(`ANPR yetenek kontrolü başarısız (${this.ip}): ${err.message}`);
      return null;
    }
  }

  /**
   * Son algılanan plakaları sorgula (Polling modu)
   * Yeni kameralarda: /ISAPI/Traffic/channels/1/licensePlateAuditData/record?format=json
   * Eski kameralarda: /ISAPI/Traffic/channels/1/vehicleDetect/plates
   */
  async getRecentPlates(afterTime = null) {
    // Önce yeni endpoint'i dene
    try {
      const res = await this.request(
        'POST',
        '/ISAPI/Traffic/channels/1/licensePlateAuditData/record?format=json'
      );
      // JSON response
      const data = JSON.parse(res.data);
      return this._normalizeModernPlateData(data);
    } catch {
      // Eski endpoint'e düş
      try {
        const timeFilter = afterTime
          ? `<AfterTime><picTime>${afterTime}</picTime></AfterTime>`
          : '<AfterTime><picTime>20260101000000000</picTime></AfterTime>';

        const res = await this.request(
          'POST',
          '/ISAPI/Traffic/channels/1/vehicleDetect/plates',
          timeFilter
        );
        const data = await parseStringPromise(res.data, { explicitArray: false });
        return this._normalizeLegacyPlateData(data);
      } catch (err) {
        logger.error(`Plaka sorgulama başarısız (${this.ip}): ${err.message}`);
        return [];
      }
    }
  }

  /**
   * Yeni format plaka verisini normalize et
   */
  _normalizeModernPlateData(data) {
    if (!data?.AuditDataList?.AuditData) return [];
    const items = Array.isArray(data.AuditDataList.AuditData)
      ? data.AuditDataList.AuditData
      : [data.AuditDataList.AuditData];

    return items.map((item) => ({
      plateNumber: (item.plateNumber || item.licensePlate || '').trim(),
      captureTime: item.captureTime || item.dateTime || new Date().toISOString(),
      confidence: parseFloat(item.plateConfidence || item.confidence || 0),
      vehicleType: item.vehicleType || null,
      vehicleColor: item.vehicleColor || null,
      direction: item.direction || null,
    }));
  }

  /**
   * Eski format plaka verisini normalize et
   */
  _normalizeLegacyPlateData(data) {
    if (!data?.Plates?.Plate) return [];
    const plates = Array.isArray(data.Plates.Plate) ? data.Plates.Plate : [data.Plates.Plate];

    return plates.map((plate) => ({
      plateNumber: (plate.plateNumber || plate.licensePlate || '').trim(),
      captureTime: plate.captureTime || plate.picTime || new Date().toISOString(),
      confidence: parseFloat(plate.plateConfidence || plate.confidence || 0),
      vehicleType: plate.vehicleType || null,
      vehicleColor: plate.vehicleColor || null,
      direction: plate.direction || null,
    }));
  }

  /**
   * Kamera plaka görüntüsünü indir
   */
  async downloadImage(imageUrl) {
    try {
      const res = await this.request('GET', imageUrl);
      return Buffer.from(res.data, 'binary');
    } catch (err) {
      logger.error(`Görüntü indirme başarısız: ${err.message}`);
      return null;
    }
  }

  // ========== WHITELIST/BLACKLIST YÖNETİMİ ==========

  /**
   * Abone plakasını kamera whitelist'ine ekle
   * Böylece kamera abone araçlarını otomatik tanır
   */
  async addToWhitelist(plateNumber, name = '') {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <SetVCLData>
      <VCLDataList>
        <singleVCLData>
          <id>0</id>
          <runNum>0</runNum>
          <listType>0</listType>
          <plateNum>${plateNumber}</plateNum>
          <cardNo/>
          <startTime>2025-01-01T00:00:00Z</startTime>
          <endTime>2030-12-31T23:59:59Z</endTime>
          <ownerName>${name}</ownerName>
        </singleVCLData>
      </VCLDataList>
    </SetVCLData>`;

    try {
      await this.request('PUT', '/ISAPI/ITC/Entrance/VCL', xml);
      logger.info(`Whitelist'e eklendi: ${plateNumber} (${this.ip})`);
      return true;
    } catch (err) {
      logger.error(`Whitelist ekleme hatası (${this.ip}): ${err.message}`);
      return false;
    }
  }

  /**
   * Plakayı whitelist'ten sil
   */
  async removeFromWhitelist(plateNumber) {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <DelVCLCond>
      <delVCLCond>1</delVCLCond>
      <plateNum>${plateNumber}</plateNum>
    </DelVCLCond>`;

    try {
      await this.request('PUT', '/ISAPI/ITC/Entrance/VCL', xml);
      logger.info(`Whitelist'ten silindi: ${plateNumber} (${this.ip})`);
      return true;
    } catch (err) {
      logger.error(`Whitelist silme hatası (${this.ip}): ${err.message}`);
      return false;
    }
  }

  /**
   * Plaka listesini (izinli plakalar) kameranın whitelist'ine senkronize et
   * @param {{plateNumber: string, name?: string}[]} plates
   */
  async syncWhitelist(plates) {
    let success = 0;
    let failed = 0;

    // Paralel batch — 5'erli gruplar halinde gönder (kamerayı boğmamak için)
    const BATCH_SIZE = 5;
    for (let i = 0; i < plates.length; i += BATCH_SIZE) {
      const batch = plates.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(p => this.addToWhitelist(p.plateNumber, p.name))
      );
      results.forEach(r => r.status === 'fulfilled' && r.value ? success++ : failed++);
      // Batch arası kısa bekleme — kamera rate limit
      if (i + BATCH_SIZE < plates.length) await new Promise(r => setTimeout(r, 100));
    }

    logger.info(`Whitelist senkronizasyon: ${success} başarılı, ${failed} hatalı (${this.ip})`);
    return { success, failed };
  }

  // ========== BARİYER KONTROLÜ ==========

  /**
   * Alarm output tetikle (bariyer aç)
   * IO Output'u tetikleyerek bariyeri kontrol eder
   */
  async triggerAlarmOutput(outputId = 1, autoCloseMs = 10000) {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <IOPortData version="1.0">
      <outputState>high</outputState>
    </IOPortData>`;

    try {
      await this.request('PUT', `/ISAPI/System/IO/outputs/${outputId}/trigger`, xml);
      logger.info(`Bariyer açıldı: output ${outputId} (${this.ip})`);

      // Otomatik kapat — araç geçişi için süre ver
      if (autoCloseMs > 0) {
        const cameraData = { ipAddress: this.ip, port: this.port, username: this.username, password: this.password };
        setTimeout(async () => {
          try {
            const fresh = new HikvisionISAPI(cameraData);
            await fresh.closeAlarmOutput(outputId);
          } catch (e) {
            logger.error(`Bariyer otomatik kapatma hatası (${cameraData.ipAddress}): ${e.message}`);
          }
        }, autoCloseMs);
      }

      return true;
    } catch (err) {
      logger.error(`Bariyer kontrol hatası (${this.ip}): ${err.message}`);
      return false;
    }
  }

  /**
   * Alarm output kapat (bariyer kapat)
   */
  async closeAlarmOutput(outputId = 1) {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
    <IOPortData version="1.0">
      <outputState>low</outputState>
    </IOPortData>`;

    try {
      await this.request('PUT', `/ISAPI/System/IO/outputs/${outputId}/trigger`, xml);
      logger.info(`Bariyer kapatıldı: output ${outputId} (${this.ip})`);
      return true;
    } catch (err) {
      logger.error(`Bariyer kapatma hatası (${this.ip}): ${err.message}`);
      return false;
    }
  }

  /**
   * Kamera bağlantı testi
   */
  async testConnection() {
    try {
      const info = await this.getDeviceInfo();
      const deviceInfo = info?.DeviceInfo || {};
      return {
        success: true,
        deviceName: deviceInfo.deviceName || 'Bilinmiyor',
        model: deviceInfo.model || 'Bilinmiyor',
        serialNumber: deviceInfo.serialNumber || '',
        firmwareVersion: deviceInfo.firmwareVersion || '',
        macAddress: deviceInfo.macAddress || '',
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Kameranın HTTP Listening (push) ayarlarını sorgula
   * Kameranın sunucuya veri gönderebilmesi için bu ayarların doğru yapılandırılması gerekir
   */
  async getHttpListeningConfig() {
    try {
      const result = await this.request('GET', '/ISAPI/Event/notification/httpHosts');
      const hosts = result?.HttpHostNotificationList?.HttpHostNotification || [];
      const hostList = Array.isArray(hosts) ? hosts : [hosts];
      return {
        success: true,
        hosts: hostList.map(h => ({
          id: h.id || '',
          url: h.url || '',
          ipAddress: h.ipAddress || h.hostName || '',
          port: h.portNo || '',
          protocol: h.protocolType || '',
          enabled: h.httpAuthenticationMethod !== undefined,
          parameterFormatType: h.parameterFormatType || '',
        })),
      };
    } catch (err) {
      return { success: false, error: err.message, hosts: [] };
    }
  }

  /**
   * Kameraya HTTP Push (HTTP Listening) ayarını otomatik yaz
   * Kamera ANPR event'lerini bu adrese POST atacak
   */
  async configureHttpPush(serverIp, serverPort = 3000, callbackUrl = '/api/hikvision/anpr-event') {
    try {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<HttpHostNotification version="2.0" xmlns="http://www.hikvision.com/ver20/XMLSchema">
<id>1</id>
<url>${callbackUrl}</url>
<protocolType>HTTP</protocolType>
<parameterFormatType>XML</parameterFormatType>
<addressingFormatType>ipaddress</addressingFormatType>
<ipAddress>${serverIp}</ipAddress>
<portNo>${serverPort}</portNo>
<userName></userName>
<httpAuthenticationMethod>none</httpAuthenticationMethod>
</HttpHostNotification>`;

      await this.request('PUT', '/ISAPI/Event/notification/httpHosts/1', xml);
      logger.info(`[ISAPI] HTTP Push ayarlandı: ${this.ip} → http://${serverIp}:${serverPort}${callbackUrl}`);
      return { success: true };
    } catch (err) {
      logger.error(`[ISAPI] HTTP Push ayar hatası (${this.ip}): ${err.message}`);
      return { success: false, error: err.message };
    }
  }

  /**
   * Kamera → Sunucu bağlantı testi
   * Kameranın HTTP Listening ayarını kontrol eder ve bir manualCapture tetikler.
   * Eğer kamera ayarları doğruysa, sunucuya /api/hikvision/anpr-event POST gelecek
   * ve bu ANPR Test sayfasında Gerçek Kamera Trafiği sekmesinde görünecektir.
   */
  async testPushConnection(serverIp, serverPort = 3000) {
    const result = {
      serverToCamera: false,
      httpListening: { configured: false, hosts: [] },
      manualCapture: false,
    };

    // 1. Sunucu → Kamera bağlantısı
    try {
      const info = await this.getDeviceInfo();
      result.serverToCamera = true;
      result.deviceName = info?.DeviceInfo?.deviceName || '';
      result.model = info?.DeviceInfo?.model || '';
    } catch (err) {
      result.serverToCameraError = err.message;
      return result;
    }

    // 2. HTTP Listening ayarlarını kontrol et
    try {
      const config = await this.getHttpListeningConfig();
      result.httpListening.hosts = config.hosts || [];
      // Sunucu IP'sini arıyoruz
      const matchingHost = config.hosts.find(h =>
        h.ipAddress === serverIp || h.url?.includes(serverIp)
      );
      result.httpListening.configured = !!matchingHost;
      result.httpListening.matchingHost = matchingHost || null;
    } catch (err) {
      result.httpListening.error = err.message;
    }

    // 3. Manual capture tetikle — kamera plaka okursa sunucuya POST yapacak
    try {
      await this.request('PUT', '/ISAPI/Traffic/channels/1/vehicleDetect/manualCapture');
      result.manualCapture = true;
    } catch (err) {
      // manualCapture desteklenmeyebilir, hata kritik değil
      result.manualCaptureError = err.message;
    }

    return result;
  }
}

module.exports = { HikvisionISAPI };
