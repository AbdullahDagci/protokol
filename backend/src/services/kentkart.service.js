/**
 * Kentkart Validatör Servisi
 *
 * SERIALLISTENER_KENT.dll ile RS232 seri port üzerinden haberleşme.
 * DLL: SERIALLISTENER_KENTKART.kentkartlistener
 *
 * DLL Metotları:
 *   - initReader(string readerName) → bool
 *   - Debit(int value)              → string (kuruş cinsinden)
 *   - SendFile()                    → bool
 *   - OpenFile()                    → string
 *   - CloseFile()                   → string
 *   - ConnectCard()                 → bool
 *   - DisconnectCard()              → bool
 *   - Getcard()                     → string
 *   - BlockCard(int value)          → string
 *   - Refund()                      → string
 *
 * Debit Cevap Formatı:
 *   Başarılı: "0|<uid>|<card_number>|X|<total_money>|X|<transaction_number>"
 *   Hata:     "1|INITNEEDED", "1|INVALIDMONEY", "5|...|BLACKLIST_CARD", "9|X|READ_TIMEOUT"
 */

const logger = require('../config/logger');
const path = require('path');

const DLL_PATH = process.env.KENTKART_DLL_PATH || 'C:\\Users\\User\\Desktop\\parkNet\\SERIALLISTENER_KENT.dll';
const COM_PORT = process.env.KENTKART_COM_PORT || 'COM3';
const SIMULATE = process.env.KENTKART_SIMULATE === 'true';

let edge = null;
let dllMethods = null;
let initialized = false;

// Seri porta eşzamanlı erişimi önleyen basit mutex
let mutexQueue = Promise.resolve();
function withMutex(fn) {
  const result = mutexQueue.then(() => fn());
  mutexQueue = result.catch(() => {});
  return result;
}

/**
 * Edge.js ile .NET DLL yükle
 *
 * Tek bir C# Startup sınıfı ile tüm DLL metotlarını çağırıyoruz.
 * Bu sayede kentkartlistener instance'ı paylaşılır ve initReader durumu korunur.
 */
function loadDLL() {
  if (SIMULATE) {
    logger.info('Kentkart: Simülasyon modu aktif (KENTKART_SIMULATE=true)');
    return;
  }

  try {
    edge = require('edge-js');
  } catch (err) {
    logger.error('edge-js yüklenemedi. npm install edge-js çalıştırın:', err.message);
    throw new Error('edge-js modülü bulunamadı');
  }

  const assemblyPath = path.resolve(DLL_PATH);

  // Tek bir dispatcher — tüm metot çağrıları aynı kentkartlistener instance'ını kullanır
  const dispatcher = edge.func({
    source: `
      using System;
      using System.Collections.Generic;
      using System.Reflection;
      using System.Threading.Tasks;

      public class Startup {
        static Assembly _assembly;
        static Type _type;
        static object _instance;

        static Startup() {
          _assembly = Assembly.LoadFrom(@"${assemblyPath}");
          _type = _assembly.GetType("SERIALLISTENER_KENTKART.kentkartlistener");
          _instance = Activator.CreateInstance(_type);
        }

        public async Task<object> Invoke(object input) {
          var dict = (IDictionary<string, object>)input;
          string methodName = (string)dict["method"];
          var method = _type.GetMethod(methodName);

          if (dict.ContainsKey("param") && dict["param"] != null) {
            object param = dict["param"];
            if (methodName == "Debit" || methodName == "BlockCard") {
              param = Convert.ToInt32(param);
            } else {
              param = param.ToString();
            }
            return method.Invoke(_instance, new object[] { param });
          }

          return method.Invoke(_instance, null);
        }
      }
    `,
  });

  // Dispatcher üzerinden her metot için wrapper oluştur
  const callDLL = (methodName, param) => new Promise((resolve, reject) => {
    dispatcher({ method: methodName, param: param ?? null }, (err, result) => {
      if (err) return reject(err);
      resolve(result);
    });
  });

  dllMethods = {
    initReader: (port) => callDLL('initReader', port),
    sendFile: () => callDLL('SendFile'),
    debit: (amount) => callDLL('Debit', amount),
    getcard: () => callDLL('Getcard'),
    openFile: () => callDLL('OpenFile'),
    closeFile: () => callDLL('CloseFile'),
  };

  logger.info(`Kentkart DLL yüklendi: ${assemblyPath}`);
}

class KentkartService {
  /**
   * Validatör bağlantısını başlat
   */
  static async init(comPort) {
    const port = comPort || COM_PORT;

    if (SIMULATE) {
      initialized = true;
      logger.info(`Kentkart [SİM]: initReader(${port}) → true`);
      return { success: true, comPort: port, simulate: true };
    }

    if (!dllMethods) loadDLL();

    try {
      const result = await dllMethods.initReader(port);
      initialized = result === true;
      logger.info(`Kentkart: initReader(${port}) → ${result}`);
      return { success: initialized, comPort: port };
    } catch (err) {
      logger.error(`Kentkart initReader hatası: ${err.message}`);
      throw new Error(`Validatör bağlantı hatası: ${err.message}`);
    }
  }

  /**
   * DLL versiyonunu getir
   * Not: getVersion metodu DLL'de mevcut değil, assembly version döndürülür
   */
  static async getVersion() {
    if (SIMULATE) return 'SERIALLISTENER_KENT_V_SIM.2.0';
    return 'SERIALLISTENER_KENT_V_2.0.0.0';
  }

  /**
   * Validatörü iletime zorla
   */
  static async sendFile() {
    if (SIMULATE) return true;

    if (!initialized) {
      throw new Error('Validatör başlatılmamış. Önce initReader çağırın.');
    }

    if (!dllMethods) loadDLL();

    return withMutex(() => dllMethods.sendFile());
  }

  /**
   * Karttan bakiye düş
   * @param {number} amountTL - TL cinsinden tutar (örn: 25.50)
   * @returns {Object} { success, uid, cardNumber, totalMoney, transactionNumber, rawResponse }
   */
  static async debitCard(amountTL) {
    const amountKurus = Math.round(amountTL * 1000); // TL → DLL birimi (1 TL = 1000)

    if (amountKurus <= 0) {
      throw new Error('Geçersiz tutar');
    }

    if (SIMULATE) {
      return KentkartService._simulateDebit(amountTL, amountKurus);
    }

    if (!initialized) {
      throw new Error('Validatör başlatılmamış. Önce initReader çağırın.');
    }

    if (!dllMethods) loadDLL();

    return withMutex(async () => {
      try {
        const result = await dllMethods.debit(amountKurus);

        const parsed = KentkartService._parseDebitResponse(result);
        logger.info(`Kentkart DebitCard(${amountKurus}kr): ${result} → ${parsed.success ? 'BAŞARILI' : 'BAŞARISIZ'}`);

        if (!parsed.success) {
          throw new Error(parsed.errorMessage);
        }

        return parsed;
      } catch (err) {
        if (err.message && !err.message.includes('Validatör')) {
          logger.error(`Kentkart DebitCard hatası: ${err.message}`);
        }
        throw err;
      }
    });
  }

  /**
   * DLL cevabını parse et
   * Başarılı: "0|<uid>|<card_number>|X|<total_money>|X|<transaction_number>"
   * Hata örnekleri: "1|INITNEEDED", "9|X|READ_TIMEOUT", "5|<card>|BLACKLIST_CARD"
   */
  static _parseDebitResponse(raw) {
    if (!raw || typeof raw !== 'string') {
      return { success: false, errorMessage: 'Boş cevap', rawResponse: raw };
    }

    const parts = raw.split('|');
    const statusCode = parts[0];

    if (statusCode === '0') {
      // Başarılı: 0|uid|card_number|X|total_money|X|transaction_number
      return {
        success: true,
        uid: parts[1],
        cardNumber: parts[2],
        totalMoney: parts[4] ? parseInt(parts[4]) : null, // kuruş cinsinden kalan bakiye
        transactionNumber: parts[6],
        rawResponse: raw,
      };
    }

    // Hata durumları
    const errorMap = {
      'INITNEEDED': 'Validatör başlatılmamış',
      'INVALIDMONEY': 'Geçersiz tutar',
      'BLACKLIST_CARD': 'Kara listedeki kart',
      'READ_TIMEOUT': 'Kart okuma zaman aşımı (5sn)',
      'SERIALERROR': 'Validatör seri port iletişim hatası — cihaz bağlantısını kontrol edin',
    };

    // Hata mesajını bul
    const knownError = parts.find(p => errorMap[p]);
    const errorMessage = knownError
      ? errorMap[knownError]
      : `Bakiye düşme başarısız (kod: ${statusCode})`;

    return {
      success: false,
      statusCode,
      cardNumber: parts[1] !== 'X' ? parts[1] : null,
      transactionNumber: parts.length >= 7 ? parts[6] : null,
      errorMessage,
      rawResponse: raw,
    };
  }

  /**
   * Simülasyon modu - gerçek cihaz olmadan test
   */
  static _simulateDebit(amountTL, amountKurus) {
    const uid = 'SIM' + Math.random().toString(36).substring(2, 10).toUpperCase();
    const cardNumber = '5325' + String(Math.floor(Math.random() * 1e12)).padStart(12, '0');
    const remainingBalance = Math.max(0, Math.floor(Math.random() * 50000)); // rastgele kalan bakiye
    const txNo = String(Date.now()).slice(-8);

    logger.info(`Kentkart [SİM]: DebitCard(${amountKurus}kr) → Başarılı | Kart: ${cardNumber} | Kalan: ${remainingBalance}kr`);

    return {
      success: true,
      uid,
      cardNumber,
      totalMoney: remainingBalance,
      transactionNumber: txNo,
      rawResponse: `0|${uid}|${cardNumber}|X|${remainingBalance}|X|${txNo}`,
      simulate: true,
    };
  }

  /**
   * Durum bilgisi
   */
  static getStatus() {
    return {
      initialized,
      simulate: SIMULATE,
      comPort: COM_PORT,
      dllPath: DLL_PATH,
    };
  }
}

module.exports = { KentkartService };
