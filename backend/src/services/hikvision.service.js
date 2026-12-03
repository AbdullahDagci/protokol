/**
 * ParkNet - Hikvision ISAPI Entegrasyon Servisi
 *
 * Bu servis Hikvision ANPR kameraları ile iletişimi yönetir.
 * İki mod desteklenir:
 *
 * 1. HTTP Listening (Push): Kamera plaka algıladığında sunucuya POST yapar
 *    - Kamera ayarı: Configuration > Network > Advanced > HTTP Listening
 *    - URL: http://<SUNUCU_IP>:3000/api/hikvision/anpr-event
 *    - En düşük gecikme süresi
 *
 * 2. ISAPI Polling (Pull): Sunucu kamerayı periyodik olarak sorgular
 *    - /ISAPI/Traffic/channels/1/vehicleDetect/plates endpoint'i
 *    - Yedek mekanizma (ağ kesintisi durumunda)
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
   * Tüm aboneleri kameraya senkronize et
   */
  async syncWhitelist(subscribers) {
    let success = 0;
    let failed = 0;

    // Paralel batch — 5'erli gruplar halinde gönder (kamerayı boğmamak için)
    const BATCH_SIZE = 5;
    for (let i = 0; i < subscribers.length; i += BATCH_SIZE) {
      const batch = subscribers.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map(sub => this.addToWhitelist(sub.plateNumber, sub.name))
      );
      results.forEach(r => r.status === 'fulfilled' && r.value ? success++ : failed++);
      // Batch arası kısa bekleme — kamera rate limit
      if (i + BATCH_SIZE < subscribers.length) await new Promise(r => setTimeout(r, 100));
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

// ========== ALERT STREAM SERVİSİ ==========

// AlertStream dedup: aynı kamera+plaka 5sn içinde tekrar gelirse yoksay
const alertStreamDedup = new Map();
const ALERT_DEDUP_INTERVAL = 15000;
setInterval(() => {
  const now = Date.now();
  for (const [key, time] of alertStreamDedup) {
    if (now - time > ALERT_DEDUP_INTERVAL) alertStreamDedup.delete(key);
  }
}, 10000);

const MIN_CONFIDENCE = parseInt(process.env.MIN_PLATE_CONFIDENCE) || 60;

class HikvisionPollingService {
  constructor(io) {
    this.io = io;
    this.connections = new Map(); // cameraId -> { res, reconnectTimer }
    this.retryCount = new Map(); // cameraId -> retry count (for exponential backoff)
    this.cameraCache = new Map(); // cameraId -> camera object (with branch, gate)
  }

  /**
   * Cache'den kamera bilgisi al. Yoksa DB'den çek ve cache'le.
   */
  async _getCachedCamera(cameraId) {
    if (this.cameraCache.has(cameraId)) return this.cameraCache.get(cameraId);
    const cam = await prisma.camera.findUnique({
      where: { id: cameraId },
      include: { branch: true, gate: true },
    });
    if (cam) this.cameraCache.set(cameraId, cam);
    return cam;
  }

  /**
   * Kamera veya branch güncellendiğinde cache'i temizle.
   * Route'lardan çağrılır: HikvisionPollingService.invalidateCache(cameraId)
   */
  invalidateCamera(cameraId) {
    this.cameraCache.delete(cameraId);
    logger.info(`[Cache] Kamera cache temizlendi: ${cameraId}`);
  }

  invalidateBranch(branchId) {
    for (const [id, cam] of this.cameraCache) {
      if (cam.branchId === branchId) this.cameraCache.delete(id);
    }
    logger.info(`[Cache] Branch cache temizlendi: ${branchId}`);
  }

  invalidateAllCameras() {
    this.cameraCache.clear();
    logger.info(`[Cache] Tüm kamera cache temizlendi`);
  }

  async startPolling() {
    try {
      const cameras = await prisma.camera.findMany({
        where: { isActive: true },
        include: { branch: true, gate: true },
      });

      // Cache'e yükle
      cameras.forEach(cam => this.cameraCache.set(cam.id, cam));

      // Kameraları paralel bağla (sıralı bağlantıda 12 kamera × 5sn = 60sn)
      await Promise.allSettled(cameras.map(camera => this._connectAlertStream(camera)));

      logger.info(`${cameras.length} kamera için alertStream bağlantısı başlatıldı`);
    } catch (err) {
      logger.error('AlertStream başlatma hatası:', err.message);
    }
  }

  _connectAlertStream(camera) {
    const isapi = new HikvisionISAPI(camera);
    const url = '/ISAPI/Event/notification/alertStream';

    const connect = (authHeader) => {
      const headers = { Accept: 'multipart/x-mixed-replace' };
      if (authHeader) headers.Authorization = authHeader;

      const req = http.request({
        hostname: camera.ipAddress,
        port: camera.port || 80,
        path: url,
        method: 'GET',
        headers,
      }, (res) => {
        if (res.statusCode === 401 && !authHeader) {
          const wwwAuth = res.headers['www-authenticate'];
          res.resume();
          if (!wwwAuth) {
            logger.error(`AlertStream auth başarısız (${camera.ipAddress})`);
            this._scheduleReconnect(camera);
            return;
          }
          const authParams = isapi._parseDigestChallenge(wwwAuth);
          const digest = isapi._buildDigestAuth('GET', url, authParams);
          connect(digest);
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          logger.error(`AlertStream bağlantı hatası (${camera.ipAddress}): ${res.statusCode}`);
          this._scheduleReconnect(camera);
          return;
        }

        logger.info(`AlertStream bağlandı: ${camera.name} (${camera.ipAddress})`);
        this.retryCount.delete(camera.id); // Başarılı bağlantıda retry sayacını sıfırla
        this.connections.set(camera.id, { res, req });

        // lastSeen güncelle
        prisma.camera.update({
          where: { id: camera.id },
          data: { lastSeen: new Date() },
        }).catch(() => {});

        // Multipart verisini parse et
        let buffer = '';
        const boundary = this._extractBoundary(res.headers['content-type']);
        let lastHeartbeat = Date.now();

        res.on('data', (chunk) => {
          buffer += chunk.toString();

          // AlertStream'den veri geldi → kamera çevrimiçi, lastSeen güncelle (30 saniyede bir)
          const now = Date.now();
          if (now - lastHeartbeat > 30000) {
            lastHeartbeat = now;
            prisma.camera.update({
              where: { id: camera.id },
              data: { lastSeen: new Date() },
            }).catch(() => {});
          }

          // Her boundary ile ayrılan event'i işle
          const parts = buffer.split(`--${boundary}`);
          // Son parça tamamlanmamış olabilir, onu sakla
          buffer = parts.pop() || '';

          for (const part of parts) {
            if (!part.trim() || part.trim() === '--') continue;
            this._parseAlertEvent(camera, part);
          }
        });

        res.on('end', () => {
          logger.warn(`AlertStream bağlantı kapandı: ${camera.ipAddress}`);
          this._scheduleReconnect(camera);
        });

        res.on('error', (err) => {
          logger.error(`AlertStream hata (${camera.ipAddress}): ${err.message}`);
          this._scheduleReconnect(camera);
        });
      });

      req.on('error', (err) => {
        logger.error(`AlertStream bağlantı hatası (${camera.ipAddress}): ${err.message}`);
        this._scheduleReconnect(camera);
      });

      req.end();
    };

    connect(null);
  }

  _extractBoundary(contentType) {
    if (!contentType) return 'boundary';
    const match = contentType.match(/boundary=([^\s;]+)/);
    return match ? match[1] : 'boundary';
  }

  _parseAlertEvent(camera, part) {
    try {
      // XML kısmını çıkar (Content-Type ve Content-Length header'larından sonra)
      const xmlMatch = part.match(/<EventNotificationAlert[\s\S]*<\/EventNotificationAlert>/);
      if (!xmlMatch) return;

      const xml = xmlMatch[0];

      // Ham XML verisini konsola yazdır (debug)
      logger.info(`\n========== KAMERA RAW XML (${camera.name}) ==========\n${xml}\n========== /RAW XML ==========`);

      // vehicleDetection veya ANPR event mi?
      const eventTypeMatch = xml.match(/<eventType>([^<]+)<\/eventType>/);
      if (!eventTypeMatch) return;
      const eventType = eventTypeMatch[1];

      if (eventType !== 'vehicleDetection' && eventType !== 'ANPR') return;

      // Plaka bilgisini çıkar
      const plateMatch = xml.match(/<licensePlate>([^<]+)<\/licensePlate>/) ||
                          xml.match(/<plateNumber>([^<]+)<\/plateNumber>/);
      if (!plateMatch) return;

      const plateNumber = plateMatch[1].trim().toUpperCase();
      if (!plateNumber || plateNumber.length < 3) return;

      // Okunamayan plaka kontrolü
      const INVALID_PLATES = ['UNKNOWN', 'NOPLAT', 'NOPLATE', 'NO PLATE', '无', '---', '000000'];
      if (INVALID_PLATES.includes(plateNumber) || /^[^A-Z0-9]+$/.test(plateNumber) || /^0+$/.test(plateNumber)) {
        logger.warn(`AlertStream: plaka okunamadı (${camera.name})`);
        this.io?.to(`branch:${camera.branchId}`).emit('plate-unreadable', {
          cameraId: camera.id,
          cameraName: camera.name,
          branchId: camera.branchId,
          gateId: camera.gateId || null,
          gateName: camera.gate?.name || null,
          timestamp: new Date().toISOString(),
        });
        try { const { AlertService } = require('./alert.service'); AlertService.createAlert({ branchId: camera.branchId, type: 'PLATE_UNREADABLE', severity: 'WARNING', title: `Plaka okunamadı (${camera.name})`, cameraId: camera.id, gateId: camera.gateId }, this.io); } catch (_) {}
        return;
      }

      const confidenceMatch = xml.match(/<confidence>([^<]+)<\/confidence>/) ||
                              xml.match(/<plateConfidence>([^<]+)<\/plateConfidence>/);
      const confidence = confidenceMatch ? parseFloat(confidenceMatch[1]) : null;

      const directionMatch = xml.match(/<direction>([^<]+)<\/direction>/);
      const direction = directionMatch ? directionMatch[1] : null;

      const dateTimeMatch = xml.match(/<dateTime>([^<]+)<\/dateTime>/);
      const captureTime = dateTimeMatch ? dateTimeMatch[1] : new Date().toISOString();

      logger.info(`AlertStream plaka algılandı: ${plateNumber} (${camera.name})`);

      // ANPR Test sayfası için initial request debug
      this.io?.emit('anpr-debug', {
        id: `AS-${Date.now()}`,
        type: 'request',
        timestamp: new Date().toISOString(),
        sourceIp: camera.ipAddress,
        method: 'AlertStream',
        url: '/ISAPI/Event/notification/alertStream',
        plateNumber,
        headers: { 'source': 'AlertStream', 'camera': camera.name },
        rawBody: xml.substring(0, 2000),
      });

      this._processPlateDetection(camera, {
        plateNumber,
        captureTime,
        confidence,
        vehicleType: null,
        vehicleColor: null,
        direction,
      }).catch(err => {
        logger.error(`[AlertStream] Plaka işleme hatası (${plateNumber}): ${err.message}`);
      });

      // lastSeen güncelle
      prisma.camera.update({
        where: { id: camera.id },
        data: { lastSeen: new Date() },
      }).catch(() => {});

    } catch (err) {
      logger.error(`AlertStream event parse hatası (${camera.ipAddress}): ${err.message}`);
    }
  }

  _scheduleReconnect(camera) {
    const existing = this.connections.get(camera.id);
    if (existing?.res) {
      try { existing.res.destroy(); } catch {}
    }
    this.connections.delete(camera.id);

    // Exponential backoff: 10s → 30s → 60s → 5dk → 10dk (max)
    const retries = this.retryCount.get(camera.id) || 0;
    this.retryCount.set(camera.id, retries + 1);
    const delays = [10000, 30000, 60000, 300000, 600000];
    const delay = delays[Math.min(retries, delays.length - 1)];

    const logFn = retries < 3 ? logger.info.bind(logger) : logger.debug.bind(logger);
    logFn(`AlertStream yeniden bağlanıyor (${retries + 1}. deneme, ${delay / 1000}s sonra): ${camera.name} (${camera.ipAddress})`);

    setTimeout(async () => {
      // Reconnect öncesi kameranın hala aktif olduğunu kontrol et
      try {
        const current = await prisma.camera.findUnique({ where: { id: camera.id }, select: { isActive: true } });
        if (!current?.isActive) {
          logger.info(`AlertStream reconnect iptal: ${camera.name} deaktif edilmiş`);
          this.retryCount.delete(camera.id);
          return;
        }
      } catch {}
      this._connectAlertStream(camera);
    }, delay);
  }

  async _processPlateDetection(camera, plateData) {
    let { plateNumber, captureTime, confidence, vehicleType, vehicleColor, direction } = plateData;

    if (!plateNumber || plateNumber.length < 3) return;

    // Plaka normalizasyonu — boşlukları kaldır, büyük harfe çevir
    plateNumber = plateNumber.replace(/\s+/g, '').toUpperCase();

    // 2.4 — Düşük güven skorlu plakalar
    if (confidence !== null && confidence < MIN_CONFIDENCE) {
      logger.warn(`AlertStream: düşük güven skoru — ${plateNumber} (%${confidence}) (${camera.name})`);
      return;
    }

    // 2.3 — Dedup: aynı kamera+plaka 5sn içinde
    const dedupKey = `${camera.id}:${plateNumber}`;
    const lastSeen = alertStreamDedup.get(dedupKey);
    if (lastSeen && Date.now() - lastSeen < ALERT_DEDUP_INTERVAL) {
      logger.debug(`AlertStream: mükerrer atlandı — ${plateNumber} (${camera.name})`);
      return;
    }
    alertStreamDedup.set(dedupKey, Date.now());

    logger.info(`Plaka algılandı: ${plateNumber} (${camera.name} - ${camera.branch.name})`);

    // Cache'den güncel kamera+branch bilgisi al
    const cached = await this._getCachedCamera(camera.id);
    if (cached) {
      camera.type = cached.type;
      camera.name = cached.name;
      camera.gateId = cached.gateId;
      if (cached.branch) Object.assign(camera.branch, cached.branch);
      if (cached.gate) camera.gate = cached.gate;
    }

    // ANPR event + abone + ücretsiz plaka + park kontrolü — paralel çalıştır (hız optimizasyonu)
    const [anprEvent, subscriber, freePlate, existingParked] = await Promise.all([
      prisma.anprEvent.create({
        data: {
          cameraId: camera.id,
          plateNumber,
          confidence,
          vehicleType,
          vehicleColor,
          direction,
          captureTime: new Date(captureTime),
        },
      }),
      prisma.$queryRawUnsafe(
        `SELECT * FROM subscribers WHERE UPPER(REPLACE("plateNumber", ' ', '')) = $1 AND "branchId"::text = $2 AND status = 'ACTIVE' AND "endDate" >= NOW() LIMIT 1`,
        plateNumber.toUpperCase().replace(/\s/g, ''), camera.branchId
      ).then(rows => rows[0] || null),
      prisma.freePlate.findFirst({
        include: { exemptionType: true },
        where: {
          plateNumber: { equals: plateNumber, mode: 'insensitive' },
          isActive: true,
          OR: [
            { branchId: camera.branchId },
            { branchId: null },
          ],
        },
      }),
      // PARKED öncelikli — eski PAYMENT_PENDING borcu varken yeni PARKED kaydını doğru yakala
      prisma.vehicleLog.findFirst({
        where: { branchId: camera.branchId, plateNumber: { equals: plateNumber, mode: 'insensitive' }, status: 'PARKED' },
      }).then(async (parked) => parked || prisma.vehicleLog.findFirst({
        where: { branchId: camera.branchId, plateNumber: { equals: plateNumber, mode: 'insensitive' }, status: { in: ['PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
        orderBy: { createdAt: 'desc' },
      })),
    ]);

    const isFree = !!subscriber || (!!freePlate && !freePlate.exemptionTypeId);

    // Kamera tipine göre yön belirle
    let exitData = null;
    let actualDirection;
    let skipped = false;
    let skipReason = '';

    if (camera.type === 'ENTRY') {
      if (existingParked && existingParked.status === 'ENTRY_PENDING') {
        // Bariyer ilk seferde açılamamıştı — tekrar dene (HTTP Callback ile tutarlı)
        logger.info(`[AlertStream] ${plateNumber} ENTRY_PENDING — bariyer tekrar denenecek`);
        try {
          const isapi = new HikvisionISAPI(camera);
          const retryResult = await isapi.triggerAlarmOutput();
          if (retryResult) {
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PARKED', entryTime: new Date() } });
            logger.info(`[AlertStream] ${plateNumber} bariyer tekrar denendi — BAŞARILI, PARKED yapıldı`);
            this.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', {
              id: existingParked.id, plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
              gateId: camera.gateId || null, gateName: camera.gate?.name || null,
              isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
              entryTime: new Date(), barrierOpened: true, status: 'PARKED',
            });
            this.io?.emit('occupancy-update', { branchId: camera.branchId });
          } else {
            logger.warn(`[AlertStream] ${plateNumber} bariyer tekrar denendi — BAŞARISIZ`);
          }
        } catch (retryErr) {
          logger.error(`[AlertStream] ${plateNumber} bariyer tekrar hatası: ${retryErr.message}`);
        }
        skipped = true;
        skipReason = `${plateNumber} ENTRY_PENDING — bariyer tekrar denendi`;
      } else if (existingParked) {
        // PAYMENT_PENDING — araç borçlu ama tekrar giriş yapıyor, eski borç kaydına dokunma, yeni giriş oluştur
        if (existingParked.status === 'PAYMENT_PENDING') {
          // Giriş kamerasında PAYMENT_PENDING araç — bariyer aç (araç girmeye çalışıyor)
          logger.info(`${plateNumber} PAYMENT_PENDING borcu var — giriş bariyeri açılıyor`);
          try {
            const isapi = new HikvisionISAPI(camera);
            await isapi.triggerAlarmOutput();
          } catch (e) { logger.error(`[AlertStream] Giriş bariyeri açma hatası: ${e.message}`); }
          return;
        } else if (existingParked.status === 'EXITING') {
          logger.info(`${plateNumber} çıkış süreci devam ediyor (EXITING) — ENTRY kamerasından okuma yoksayıldı`);
          return;
        } else {
          // Araç PARKED ama bariyer kapanmış olabilir — tekrar aç
          logger.info(`${plateNumber} zaten içeride (${existingParked.status}) — giriş bariyeri tekrar açılıyor`);
          try {
            const isapi = new HikvisionISAPI(camera);
            await isapi.triggerAlarmOutput();
          } catch (e) { logger.error(`[AlertStream] Giriş bariyeri tekrar açma hatası: ${e.message}`); }
          skipped = true;
          skipReason = `${plateNumber} zaten içeride — bariyer tekrar açıldı`;
        }
      }
      actualDirection = 'in';
    } else if (camera.type === 'EXIT') {
      const paymentEnabled = camera.branch.paymentEnabled === true;
      if (!existingParked) {
        // Son EXITED + ödeme COMPLETED kaydı var mı?
        const lastPaidExit = await prisma.vehicleLog.findFirst({
          where: {
            branchId: camera.branchId,
            plateNumber: { equals: plateNumber, mode: 'insensitive' },
            status: 'EXITED',
          },
          include: { payment: true },
          orderBy: { exitTime: 'desc' },
        });

        if (lastPaidExit?.payment?.status === 'COMPLETED' && lastPaidExit.exitTime) {
          const now = new Date();
          const msSinceExit = now.getTime() - new Date(lastPaidExit.exitTime).getTime();
          const REOPEN_WINDOW_MS = 2 * 60 * 1000;

          if (msSinceExit <= REOPEN_WINDOW_MS) {
            logger.info(`[AlertStream] ${plateNumber} ödemesi yapılmış (${Math.round(msSinceExit/1000)}sn önce), bariyer tekrar açılıyor`);
            try { const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (e) { logger.error(`[AlertStream] Bariyer tekrar açma hatası: ${e.message}`); }
            return;
          } else {
            // 2dk geçmiş — fark ücreti hesapla
            const PricingService = require('./pricing.service');
            const diffMinutes = Math.ceil(msSinceExit / 60000);
            const tariff = await prisma.tariff.findFirst({
              where: { type: 'HOURLY', isActive: true },
              include: { timeRules: { where: { isActive: true } } },
            });

            let extraAmount = 0;
            if (tariff) {
              extraAmount = await PricingService.calculateAmount(tariff, lastPaidExit.exitTime, now);
            }

            if (extraAmount <= 0) {
              logger.info(`[AlertStream] ${plateNumber} ödeme sonrası ${diffMinutes}dk kaldı, fark ücreti ₺0 — bariyer açılıyor`);
              try { const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (_) {}
              return;
            }

            logger.info(`[AlertStream] ${plateNumber} ödeme sonrası ${diffMinutes}dk kaldı — fark ücreti: ₺${extraAmount}`);
            const extraLog = await prisma.vehicleLog.create({
              data: {
                branchId: camera.branchId,
                cameraId: camera.id,
                plateNumber,
                entryTime: lastPaidExit.exitTime,
                exitTime: now,
                duration: diffMinutes,
                amount: extraAmount,
                status: 'PAYMENT_PENDING',
                notes: `Ek süre ücreti (önceki çıkış: ${new Date(lastPaidExit.exitTime).toLocaleTimeString('tr-TR')}, fark: ${diffMinutes}dk)`,
              },
            });

            this.io?.to(`branch:${camera.branchId}`).emit('payment-required', {
              vehicleLogId: extraLog.id, plateNumber, amount: parseFloat(extraAmount), branchId: camera.branchId,
            });
            this.io?.to(`branch:${camera.branchId}`).emit('vehicle-exit', {
              id: extraLog.id, plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
              amount: parseFloat(extraAmount), duration: diffMinutes, requiresPayment: true,
              gateId: camera.gateId || null, gateName: camera.gate?.name || null,
            });

            try { const { captureExit } = require('./snapshot.service'); captureExit(extraLog.id, camera, plateNumber); } catch (_) {}
            return;
          }
        }

        // Giriş kaydı yok — bariyer AÇILMAZ, operatör müdahalesi beklenir
        logger.warn(`[AlertStream] ${plateNumber} içeride değil — bariyer açılmadı, operatör müdahalesi gerekli`);
        try {
          const { AlertService } = require('./alert.service');
          await AlertService.createAlert({
            branchId: camera.branchId,
            type: 'NO_ENTRY_RECORD',
            severity: 'CRITICAL',
            title: `Giriş kaydı yok — bariyer açılmadı: ${plateNumber}`,
            details: { reason: 'Araç çıkış kamerasında algılandı fakat giriş kaydı yok.' },
            plateNumber,
            cameraId: camera.id,
            gateId: camera.gateId,
          }, this.io);
        } catch (_) {}
        this.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('no-entry-record', {
          plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
          cameraId: camera.id, cameraName: camera.name,
          message: `${plateNumber} giriş kaydı yok — bariyer açılmadı`,
        });
        return;
      } else if (existingParked) {
        if (existingParked.status === 'ENTRY_PENDING') {
          logger.info(`${plateNumber} giriş süreci devam ediyor (ENTRY_PENDING) — EXIT kamerasından okuma yoksayıldı`);
          return;
        }
        if (existingParked.status === 'PAYMENT_PENDING') {
          // Ödeme yapılmış mı kontrol et
          const paidPayment = await prisma.payment.findFirst({
            where: { vehicleLogId: existingParked.id, status: 'COMPLETED' },
          });
          if (paidPayment) {
            logger.info(`[AlertStream] ${plateNumber} PAYMENT_PENDING ama ödeme alınmış — EXITED yapılıyor, bariyer açılıyor`);
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'EXITED' } });
            try {
              const isapi = new HikvisionISAPI(camera);
              await isapi.triggerAlarmOutput();
            } catch (e) { logger.error(`[AlertStream] Bariyer açma hatası: ${e.message}`); }
            return;
          }
          // autoCharge zaten çalışıyorsa tekrar tetikleme
          const chargeKey = `autocharge:${existingParked.id}`;
          if (this._activeCharges?.has(chargeKey)) {
            logger.info(`[AlertStream] ${plateNumber} PAYMENT_PENDING — autoCharge zaten çalışıyor, yoksayıldı`);
            return;
          }
          // PAYMENT_PENDING — autoCharge'ı yeniden başlat
          const pendingAmount = parseFloat(existingParked.amount || 0);
          if (pendingAmount > 0) {
            logger.info(`[AlertStream] ${plateNumber} PAYMENT_PENDING — autoCharge yeniden başlatılıyor (₺${pendingAmount})`);
            this.io?.to(`branch:${camera.branchId}`).emit('payment-required', {
              vehicleLogId: existingParked.id,
              plateNumber,
              amount: pendingAmount,
              branchId: camera.branchId,
            });
            const { PaymentService } = require('./payment.service');
            PaymentService.autoCharge({
              vehicleLogId: existingParked.id,
              amount: pendingAmount,
              branchId: camera.branchId,
              io: this.io,
              camera,
            }).catch(err => {
              logger.warn(`[AlertStream] ${plateNumber} autoCharge retry hatası: ${err.message}`);
            });
          }
          return;
        }
        // EXIT kamerasında araç PARKED ise → normal çıkış akışına devam et
      }
      actualDirection = 'out';
    } else {
      // BOTH — state-based: içerideyse çıkış, değilse giriş
      if (existingParked && existingParked.status === 'ENTRY_PENDING') {
        // BOTH kamerada da ENTRY_PENDING retry: bariyer tekrar dene
        logger.info(`[AlertStream] ${plateNumber} ENTRY_PENDING (BOTH kamera) — bariyer tekrar denenecek`);
        try {
          const isapi = new HikvisionISAPI(camera);
          const retryResult = await isapi.triggerAlarmOutput();
          if (retryResult) {
            await prisma.vehicleLog.update({ where: { id: existingParked.id }, data: { status: 'PARKED', entryTime: new Date() } });
            logger.info(`[AlertStream] ${plateNumber} bariyer tekrar denendi (BOTH) — BAŞARILI, PARKED yapıldı`);
            this.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', {
              id: existingParked.id, plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
              gateId: camera.gateId || null, gateName: camera.gate?.name || null,
              isSubscriber: isFree, subscriberName: subscriber?.name || freePlate?.name,
              entryTime: new Date(), barrierOpened: true, status: 'PARKED',
            });
            this.io?.emit('occupancy-update', { branchId: camera.branchId });
          } else {
            logger.warn(`[AlertStream] ${plateNumber} bariyer tekrar denendi (BOTH) — BAŞARISIZ`);
          }
        } catch (retryErr) {
          logger.error(`[AlertStream] ${plateNumber} bariyer tekrar hatası (BOTH): ${retryErr.message}`);
        }
        skipped = true;
        skipReason = `${plateNumber} ENTRY_PENDING (BOTH) — bariyer tekrar denendi`;
        actualDirection = 'in';
      } else {
        actualDirection = existingParked ? 'out' : 'in';
      }
    }

    let entryDenied = false;
    if (!skipped) {
      if (actualDirection === 'in') {
        try {
          const result = await this._handleVehicleEntry(camera, plateNumber, subscriber, anprEvent.id, freePlate);
          if (result?.denied) entryDenied = true;
        } catch (entryErr) {
          logger.error(`[AlertStream] _handleVehicleEntry hatası (${plateNumber}): ${entryErr.message}`);
        }
      } else {
        exitData = await this._handleVehicleExit(camera, plateNumber, subscriber, anprEvent.id, freePlate);
      }
    }

    // Giriş reddedildiyse _handleVehicleEntry kendi anpr-detection emit'ini yaptı — tekrar emit etme
    if (entryDenied) return;

    // WebSocket ile frontend'e bildir — tüm gerekli alanlarla
    const anprPayload = {
      cameraId: camera.id,
      cameraName: camera.name,
      branchId: camera.branchId,
      branchName: camera.branch.name,
      gateId: camera.gateId || null,
      gateName: camera.gate?.name || null,
      plateNumber,
      isSubscriber: isFree,
      subscriberName: subscriber?.name || freePlate?.name,
      confidence,
      timestamp: captureTime,
      direction: actualDirection,
      ...(skipped ? { skipped: true, skipReason } : {}),
      ...(exitData || {}),
    };

    this.io?.to(`branch:${camera.branchId}`).emit('anpr-detection', anprPayload);

    // ANPR Test sayfası için debug event
    this.io?.emit('anpr-debug', {
      id: `AS-${Date.now()}`,
      type: skipped ? 'skipped' : 'response',
      timestamp: new Date().toISOString(),
      sourceIp: camera.ipAddress,
      plateNumber,
      direction: actualDirection,
      cameraName: camera.name,
      cameraType: camera.type,
      branchName: camera.branch.name,
      ...(skipped ? { reason: skipReason } : {}),
      result: exitData ? { ...exitData, status: 'EXIT' } : { status: skipped ? 'SKIPPED' : 'ENTRY' },
    });
  }

  async _handleVehicleEntry(camera, plateNumber, subscriber, anprEventId, freePlate = null) {
    const isFree = !!subscriber || (!!freePlate && !freePlate.exemptionTypeId);


    // Aynı plaka zaten içerideyse tekrar kayıt oluşturma
    const existing = await prisma.vehicleLog.findFirst({
      where: {
        branchId: camera.branchId,
        plateNumber: { equals: plateNumber, mode: 'insensitive' },
        status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] },
      },
    });

    if (existing) {
      logger.debug(`${plateNumber} zaten ${existing.status} durumunda (${camera.branch.name})`);
      return;
    }

    // 2.5 — Kapasite kontrolü (DB'den güncel kapasite al — cache'deki eski değeri kullanma)
    const freshBranch = await prisma.branch.findUnique({ where: { id: camera.branchId }, select: { capacity: true } });
    const branchCapacity = freshBranch?.capacity ?? camera.branch.capacity;
    if (branchCapacity > 0) {
      const parkedCount = await prisma.vehicleLog.count({
        where: { branchId: camera.branchId, status: { in: ['PARKED', 'PAYMENT_PENDING', 'EXITING', 'ENTRY_PENDING'] } },
      });
      if (parkedCount >= branchCapacity) {
        logger.warn(`${camera.branch.name} kapasitesi dolu (${parkedCount}/${branchCapacity}) — ${plateNumber} girişi reddedildi`);
        this.io?.to(`branch:${camera.branchId}`).emit('capacity-full', {
          branchId: camera.branchId,
          branchName: camera.branch.name,
          plateNumber,
          current: parkedCount,
          capacity: branchCapacity,
        });
        this.io?.to(`branch:${camera.branchId}`).emit('anpr-detection', {
          plateNumber, cameraId: camera.id, cameraName: camera.name,
          branchId: camera.branchId, branchName: camera.branch.name,
          gateId: camera.gateId, gateName: camera.gate?.name,
          isSubscriber: false, timestamp: new Date().toISOString(), direction: 'in',
          denied: true, denyReason: `Kapasite dolu (${parkedCount}/${branchCapacity})`,
        });
        return { denied: true };
      }
    }

    // Tariff sorgusu + bariyer açma paralel başlat (hız optimizasyonu)
    logger.info(`[AlertStream] Giriş bariyeri açılıyor: ${plateNumber} (${camera.name} - ${camera.ipAddress}:${camera.port})`);
    const [hourlyTariff, barrierResult] = await Promise.all([
      prisma.tariff.findFirst({ where: { type: 'HOURLY', isActive: true } }),
      (async () => {
        const isapi = new HikvisionISAPI(camera);
        return await isapi.triggerAlarmOutput();
      })(),
    ]);

    if (!barrierResult) {
      logger.error(`[AlertStream] Giriş bariyeri açılamadı: ${plateNumber} (${camera.name})`);
      { const bd = { plateNumber, branchId: camera.branchId, cameraId: camera.id, cameraName: camera.name, gateId: camera.gateId, direction: 'in' }; this.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('barrier-error', bd); }
      try { const { AlertService } = require('./alert.service'); AlertService.createAlert({ branchId: camera.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Giriş bariyeri açılamadı (${camera.name})`, plateNumber, cameraId: camera.id, gateId: camera.gateId }, this.io); } catch (_) {}
    } else {
      logger.info(`[AlertStream] Giriş bariyeri açıldı: ${plateNumber} (${camera.name})`);
    }

    // Bariyer açıldıysa PARKED, açılamadıysa ENTRY_PENDING (HTTP Callback ile tutarlı)
    const entryStatus = barrierResult ? 'PARKED' : 'ENTRY_PENDING';

    const vehicleLog = await prisma.vehicleLog.create({
      data: {
        branchId: camera.branchId,
        cameraId: camera.id,
        plateNumber,
        isSubscriber: isFree,
        subscriberId: subscriber?.id,
        tariffId: subscriber?.tariffId || hourlyTariff?.id,
        status: entryStatus,
      },
    });

    // ANPR event'i vehicle log'a bağla
    await prisma.anprEvent.update({
      where: { id: anprEventId },
      data: { processed: true, vehicleLogId: vehicleLog.id },
    });

    // Giriş fotoğrafını kaydet (fire-and-forget)
    try { const { captureEntry } = require('./snapshot.service'); captureEntry(vehicleLog.id, camera, plateNumber); } catch (_) {}

    { const entryData = {
      id: vehicleLog.id,
      plateNumber,
      branchId: camera.branchId,
      branchName: camera.branch.name,
      gateId: camera.gateId || null,
      gateName: camera.gate?.name || null,
      isSubscriber: isFree,
      subscriberName: subscriber?.name || freePlate?.name,
      entryTime: vehicleLog.entryTime,
      barrierOpened: !!barrierResult,
      status: entryStatus,
    };
    this.io?.to(`branch:${camera.branchId}`).emit('vehicle-entry', entryData); }

    if (barrierResult) {
      this.io?.emit('occupancy-update', { branchId: camera.branchId, gateId: camera.gateId || null, gateName: camera.gate?.name || null });
    }

    logger.info(`Araç girişi: ${plateNumber} -> ${camera.branch.name} (Ücretsiz: ${isFree}, Bariyer: ${barrierResult ? 'AÇIK' : 'KAPALI'})`);

    // Push bildirim (fire-and-forget)
    try { const { PushService } = require('./push.service'); PushService.notifyEntry(plateNumber, camera.branch.name); } catch {}
  }

  async _handleVehicleExit(camera, plateNumber, subscriber, anprEventId, freePlate = null) {
    // 3.2 — Abonelik süresini çıkış anında tekrar kontrol et (race condition önleme)
    let validSubscriber = subscriber;
    if (subscriber) {
      const freshSub = await prisma.subscriber.findUnique({ where: { id: subscriber.id }, select: { status: true, endDate: true } });
      if (!freshSub || freshSub.status !== 'ACTIVE' || freshSub.endDate < new Date()) {
        validSubscriber = null;
      }
    }
    const isFree = !!validSubscriber || (!!freePlate && !freePlate.exemptionTypeId);

    // Park halindeki aracı bul (PAYMENT_PENDING ve EXITING hariç — işlem devam ediyor)
    const vehicleLog = await prisma.vehicleLog.findFirst({
      where: {
        branchId: camera.branchId,
        plateNumber: { equals: plateNumber, mode: 'insensitive' },
        status: 'PARKED',
      },
      include: { tariff: { include: { timeRules: { where: { isActive: true } } } } },
    });

    // PAYMENT_PENDING kontrolü — ödeme işlemi devam ediyorsa çıkış algılamasını yoksay
    const pendingLog = !vehicleLog ? await prisma.vehicleLog.findFirst({
      where: {
        branchId: camera.branchId,
        plateNumber: { equals: plateNumber, mode: 'insensitive' },
        status: { in: ['PAYMENT_PENDING', 'EXITING'] },
      },
    }) : null;

    if (pendingLog) {
      // Abone ise ödeme beklemeden çıkışa izin ver
      if (isFree) {
        logger.info(`[AlertStream] ${plateNumber} abone — PAYMENT_PENDING kaydı ücretsiz çıkışa dönüştürülüyor`);
        await prisma.vehicleLog.update({
          where: { id: pendingLog.id },
          data: { status: 'EXITED', amount: 0, isSubscriber: true, subscriberId: validSubscriber?.id },
        });
        // Ücretsiz ödeme kaydı oluştur
        await prisma.payment.create({
          data: {
            vehicleLogId: pendingLog.id,
            branchId: camera.branchId,
            subscriberId: validSubscriber?.id,
            amount: 0,
            paymentMethod: 'FREE',
            status: 'COMPLETED',
            paidAt: new Date(),
            description: 'Abone - ücretsiz geçiş',
          },
        });
        // Bariyeri aç
        try {
          const barrier = await prisma.camera.findFirst({ where: { branchId: camera.branchId, type: 'EXIT', isActive: true } });
          if (barrier) await this._openBarrier(barrier);
        } catch (e) { logger.error(`[AlertStream] Bariyer açma hatası: ${e.message}`); }
        return { vehicleLogId: pendingLog.id, isSubscriber: true, amount: 0 };
      }
      // Ödeme yapılmış ama status güncellenmemiş olabilir — bariyer tekrar aç
      const pendingPayment = await prisma.payment.findFirst({
        where: { vehicleLogId: pendingLog.id, status: 'COMPLETED' },
      });
      if (pendingPayment) {
        logger.info(`[AlertStream] ${plateNumber} ödemesi alınmış (${pendingLog.status}) — bariyer tekrar açılıyor`);
        // Status'ü EXITED yap
        await prisma.vehicleLog.update({ where: { id: pendingLog.id }, data: { status: 'EXITED' } });
        try {
          const isapi = new HikvisionISAPI(camera);
          await isapi.triggerAlarmOutput();
        } catch (e) { logger.error(`[AlertStream] Bariyer tekrar açma hatası: ${e.message}`); }
        return { vehicleLogId: pendingLog.id, reopened: true, amount: parseFloat(pendingPayment.amount) };
      }

      logger.info(`[AlertStream] ${plateNumber} için ${pendingLog.status} işlemi devam ediyor — çıkış algılaması yoksayıldı`);
      return null;
    }

    const now = new Date();

    // Ödeme yapılmış ama çıkmamış araç — 2dk içinde tekrar aç, sonra fark ücreti hesapla
    if (!vehicleLog) {
      const lastPaidExit = await prisma.vehicleLog.findFirst({
        where: {
          branchId: camera.branchId,
          plateNumber: { equals: plateNumber, mode: 'insensitive' },
          status: 'EXITED',
        },
        include: { payment: true },
        orderBy: { exitTime: 'desc' },
      });

      if (lastPaidExit?.payment?.status === 'COMPLETED' && lastPaidExit.exitTime) {
        const msSinceExit = now.getTime() - new Date(lastPaidExit.exitTime).getTime();
        const REOPEN_WINDOW_MS = 2 * 60 * 1000;

        if (msSinceExit <= REOPEN_WINDOW_MS) {
          logger.info(`[AlertStream/_handleVehicleExit] ${plateNumber} ödemesi yapılmış (${Math.round(msSinceExit/1000)}sn önce), bariyer tekrar açılıyor`);
          try { const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (_) {}
          return { vehicleLogId: lastPaidExit.id, reopened: true, amount: 0 };
        } else {
          const PricingService = require('./pricing.service');
          const diffMinutes = Math.ceil(msSinceExit / 60000);
          const tariff = await prisma.tariff.findFirst({
            where: { type: 'HOURLY', isActive: true },
            include: { timeRules: { where: { isActive: true } } },
          });

          let extraAmount = 0;
          if (tariff) extraAmount = await PricingService.calculateAmount(tariff, lastPaidExit.exitTime, now);

          if (extraAmount <= 0) {
            logger.info(`[AlertStream/_handleVehicleExit] ${plateNumber} ödeme sonrası ${diffMinutes}dk kaldı, fark ₺0 — bariyer açılıyor`);
            try { const isapi = new HikvisionISAPI(camera); await isapi.triggerAlarmOutput(); } catch (_) {}
            return { vehicleLogId: lastPaidExit.id, reopened: true, amount: 0 };
          }

          logger.info(`[AlertStream/_handleVehicleExit] ${plateNumber} ödeme sonrası ${diffMinutes}dk — fark ücreti: ₺${extraAmount}`);
          const extraLog = await prisma.vehicleLog.create({
            data: {
              branchId: camera.branchId, cameraId: camera.id, plateNumber,
              entryTime: lastPaidExit.exitTime, exitTime: now, duration: diffMinutes,
              amount: extraAmount, status: 'PAYMENT_PENDING',
              notes: `Ek süre ücreti (önceki çıkış: ${new Date(lastPaidExit.exitTime).toLocaleTimeString('tr-TR')}, fark: ${diffMinutes}dk)`,
            },
          });

          this.io?.to(`branch:${camera.branchId}`).emit('payment-required', {
            vehicleLogId: extraLog.id, plateNumber, amount: parseFloat(extraAmount), branchId: camera.branchId,
          });

          try { const { captureExit } = require('./snapshot.service'); captureExit(extraLog.id, camera, plateNumber); } catch (_) {}
          return { vehicleLogId: extraLog.id, amount: parseFloat(extraAmount), duration: diffMinutes, requiresPayment: true };
        }
      }
    }

    if (!vehicleLog) {
      // Giriş kaydı yok — bariyer AÇILMAZ, operatör müdahalesi beklenir
      logger.warn(`[AlertStream/_handleVehicleExit] ${plateNumber} içeride değil — bariyer açılmadı, operatör müdahalesi gerekli`);

      await prisma.anprEvent.update({
        where: { id: anprEventId },
        data: { processed: true },
      });

      try {
        const { AlertService } = require('./alert.service');
        await AlertService.createAlert({
          branchId: camera.branchId,
          type: 'NO_ENTRY_RECORD',
          severity: 'CRITICAL',
          title: `Giriş kaydı yok — bariyer açılmadı: ${plateNumber}`,
          details: { reason: 'Araç çıkış kamerasında algılandı fakat giriş kaydı yok.' },
          plateNumber,
          cameraId: camera.id,
          gateId: camera.gateId,
        }, this.io);
      } catch (_) {}

      this.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('no-entry-record', {
        plateNumber, branchId: camera.branchId, branchName: camera.branch.name,
        cameraId: camera.id, cameraName: camera.name,
        message: `${plateNumber} giriş kaydı yok — bariyer açılmadı`,
      });

      return { noEntryRecord: true, plateNumber, amount: 0 };
    }

    // Atomik kilit: aracı EXITING yap — ikinci algılamayı engelle (HTTP Callback ile tutarlı)
    const lockResult = await prisma.vehicleLog.updateMany({
      where: { id: vehicleLog.id, status: 'PARKED' },
      data: { status: 'EXITING' },
    });
    if (lockResult.count === 0) {
      logger.info(`[AlertStream] ${plateNumber} çıkış zaten işleniyor — yoksayıldı`);
      return null;
    }

    const entryTime = new Date(vehicleLog.entryTime);
    const durationMinutes = Math.max(1, Math.round((now - entryTime) / (1000 * 60)));

    let amount = 0;

    // Araç yıkama indirimi kontrolü
    let carWashDiscount = null;
    if (!isFree) {
      const { CarWashService } = require('./car-wash.service');
      carWashDiscount = await CarWashService.findActiveDiscount(plateNumber, camera.branchId);
    }

    // FreePlate exemptionType indirimi
    let freePlateDiscountMinutes = 0;
    if (!isFree && freePlate) {
      const { getFreePlateDiscount } = require('./exemption.service');
      const d = await getFreePlateDiscount(freePlate);
      if (d.isFree) { isFree = true; }
      else freePlateDiscountMinutes = d.freeMinutes;
    }

    // Ücretsiz değilse ücret hesapla (zaman kuralları dahil)
    if (!isFree) {
      if (!vehicleLog.tariff) {
        logger.warn(`[AlertStream] ${plateNumber} için tarife bulunamadı — araç PARKED'a geri alınıyor`);
        await prisma.vehicleLog.update({ where: { id: vehicleLog.id }, data: { status: 'PARKED' } });
        this.io?.to(`branch:${camera.branchId}`).emit('system-alert', {
          type: 'NO_TARIFF',
          plateNumber,
          branchId: camera.branchId,
          message: `${plateNumber} için tarife tanımlanmamış. Lütfen tarife tanımlayın veya manuel çıkış yapın.`,
        });
        return { vehicleLogId: vehicleLog.id, entryTime: vehicleLog.entryTime, amount: 0, duration: durationMinutes, requiresPayment: false, error: 'Tarife bulunamadı' };
      }
      const PricingService = require('./pricing.service');
      const totalDiscountMinutes = (carWashDiscount?.freeMinutes || 0) + freePlateDiscountMinutes;
      if (totalDiscountMinutes > 0) {
        amount = await PricingService.calculateAmountWithDiscount(vehicleLog.tariff, vehicleLog.entryTime, now, vehicleLog.vehicleType, totalDiscountMinutes);
        logger.info(`İndirim uygulandı: ${plateNumber} (${totalDiscountMinutes}dk ücretsiz, hesaplanan: ₺${amount})`);
      } else {
        amount = await PricingService.calculateAmount(vehicleLog.tariff, vehicleLog.entryTime, now);
      }
    }

    const paymentEnabled = camera.branch.paymentEnabled === true;
    const autoExit = isFree || amount <= 0 || !paymentEnabled;

    if (!paymentEnabled && !isFree && amount > 0) {
      logger.info(`[AlertStream] Ödeme devre dışı: ${plateNumber} — ₺${amount} tahsil edilmedi (${camera.branch.name})`);
    }

    await prisma.vehicleLog.update({
      where: { id: vehicleLog.id },
      data: {
        exitTime: now,
        duration: durationMinutes,
        amount,
        // autoExit: doğrudan EXITED | ödeme gerekli: EXITING (autoCharge tamamlanana kadar kilit)
        status: autoExit ? 'EXITED' : 'EXITING',
      },
    });

    // Ücret 0 veya abone/ücretsiz plaka ise direkt çıkış + bariyer aç
    if (autoExit) {
      try {
        logger.info(`[AlertStream] Çıkış bariyeri açılıyor (autoExit): ${plateNumber} (${camera.name} - ${camera.ipAddress}:${camera.port})`);
        const isapi = new HikvisionISAPI(camera);
        const barrierResult = await isapi.triggerAlarmOutput();
        if (!barrierResult) {
          logger.error(`[AlertStream] Çıkış bariyeri açılamadı: ${plateNumber} (${camera.name})`);
          { const bd = { plateNumber, branchId: camera.branchId, cameraId: camera.id, cameraName: camera.name, gateId: camera.gateId, direction: 'out' }; this.io?.to([`branch:${camera.branchId}`, 'control-center']).emit('barrier-error', bd); }
          try { const { AlertService } = require('./alert.service'); AlertService.createAlert({ branchId: camera.branchId, type: 'BARRIER_ERROR', severity: 'CRITICAL', title: `Çıkış bariyeri açılamadı (${camera.name})`, plateNumber, cameraId: camera.id, gateId: camera.gateId }, this.io); } catch (_) {}
        } else {
          logger.info(`[AlertStream] Çıkış bariyeri açıldı: ${plateNumber} (${camera.name})`);
        }
      } catch (barrierErr) {
        logger.error(`[AlertStream] Çıkış bariyeri hatası: ${plateNumber} — ${barrierErr.message}`);
      }

      // Çift ödeme kontrolü
      const existingPayment = await prisma.payment.findFirst({ where: { vehicleLogId: vehicleLog.id } });
      if (!existingPayment) {
        await prisma.payment.create({
          data: {
            branchId: camera.branchId,
            vehicleLogId: vehicleLog.id,
            subscriberId: subscriber?.id,
            amount: 0,
            paymentMethod: 'FREE',
            status: 'COMPLETED',
            paidAt: now,
            description: isFree
              ? (freePlate ? `Ücretsiz plaka - ${freePlate.reason || freePlate.name}` : 'Abone - ücretsiz geçiş')
              : carWashDiscount ? `Araç yıkama indirimi - ${carWashDiscount.freeMinutes} dk ücretsiz`
              : 'Ücret 0 - otomatik çıkış',
          },
        });
      }
    }

    // ANPR event güncelle
    await prisma.anprEvent.update({
      where: { id: anprEventId },
      data: { processed: true, vehicleLogId: vehicleLog.id },
    });

    // Araç yıkama indirimi kullanıldıysa USED olarak işaretle
    if (carWashDiscount) {
      const { CarWashService } = require('./car-wash.service');
      await CarWashService.applyDiscount(carWashDiscount.id, vehicleLog.id);
    }

    this.io?.to(`branch:${camera.branchId}`).emit('vehicle-exit', {
      id: vehicleLog.id,
      plateNumber,
      branchId: camera.branchId,
      branchName: camera.branch.name,
      gateId: camera.gateId || null,
      gateName: camera.gate?.name || null,
      amount: parseFloat(amount),
      duration: durationMinutes,
      durationMinutes,
      isSubscriber: isFree,
      subscriberName: subscriber?.name || freePlate?.name,
      entryTime: vehicleLog.entryTime,
      requiresPayment: !isFree && amount > 0 && paymentEnabled,
      carWashDiscount: carWashDiscount ? { freeMinutes: carWashDiscount.freeMinutes } : null,
    });

    logger.info(
      `Araç çıkışı: ${plateNumber} <- ${camera.branch.name} ` +
        `(Süre: ${durationMinutes}dk, Tutar: ₺${amount}, Ücretsiz: ${isFree}, Ödeme: ${paymentEnabled ? 'aktif' : 'devre dışı'})`
    );

    // Push bildirim — çıkış (fire-and-forget)
    try {
      const { PushService } = require('./push.service');
      if (!isFree && amount > 0 && paymentEnabled) {
        // Ödeme gerekli — ödeme bekliyor bildirimi
        PushService.notifyPaymentFailed(plateNumber, camera.branch.name, parseFloat(amount));
      } else {
        PushService.notifyExit(plateNumber, camera.branch.name, parseFloat(amount));
      }
    } catch {}

    // Ödeme gerekli — autoCharge (PaymentService._activeCharges ile çift ödeme önlenir)
    if (!isFree && amount > 0 && paymentEnabled) {
      this.io?.to(`branch:${camera.branchId}`).emit('payment-required', {
        vehicleLogId: vehicleLog.id,
        plateNumber,
        amount: parseFloat(amount),
        branchId: camera.branchId,
        autoCharging: true,
      });

      const { PaymentService } = require('./payment.service');
      PaymentService.autoCharge({
        vehicleLogId: vehicleLog.id,
        amount: parseFloat(amount),
        branchId: camera.branchId,
        io: this.io,
        camera,
      }).catch(err => {
        logger.error(`autoCharge hatası (AlertStream ${plateNumber}): ${err.message}`);
      });
    }

    // Çıkış fotoğrafını kaydet (fire-and-forget)
    try { const { captureExit } = require('./snapshot.service'); captureExit(vehicleLog.id, camera, plateNumber); } catch (_) {}

    // Çıkış verilerini döndür (anpr-detection event'ine eklenecek)
    return {
      vehicleLogId: vehicleLog.id,
      entryTime: vehicleLog.entryTime,
      amount: parseFloat(amount),
      duration: durationMinutes,
      requiresPayment: !isFree && amount > 0 && paymentEnabled,
    };
  }

  /**
   * Tarife bazında ücret hesapla
   */
  _calculateFee(tariff, durationMinutes) {
    const hours = Math.ceil(durationMinutes / 60);

    switch (tariff.type) {
      case 'HOURLY': {
        const firstHour = parseFloat(tariff.firstHourPrice || tariff.price);
        const extraHour = parseFloat(tariff.extraHourPrice || tariff.price);
        const maxDaily = tariff.maxDailyPrice ? parseFloat(tariff.maxDailyPrice) : Infinity;

        let total = firstHour;
        if (hours > 1) {
          total += (hours - 1) * extraHour;
        }
        return Math.min(total, maxDaily);
      }
      case 'DAILY':
        return parseFloat(tariff.price) * Math.ceil(durationMinutes / (24 * 60));
      default:
        return parseFloat(tariff.price);
    }
  }

  stopPolling(cameraId) {
    const conn = this.connections.get(cameraId);
    if (conn) {
      try { conn.res?.destroy(); } catch {}
      try { conn.req?.destroy(); } catch {}
      this.connections.delete(cameraId);
    }
  }

  stopAll() {
    for (const [id, conn] of this.connections) {
      try { conn.res?.destroy(); } catch {}
      try { conn.req?.destroy(); } catch {}
    }
    this.connections.clear();
  }
}

module.exports = { HikvisionISAPI, HikvisionPollingService };
