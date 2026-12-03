/**
 * ANPR Kamera Simülatörü
 * Hikvision kameranın ard arda plaka göndermesini simüle eder.
 * X-Real-IP header ile kamera IP'sini taklit eder — DB'ye kayıt atar.
 *
 * Kullanım:
 *   node test-anpr.js                                  -> localhost, varsayılan IP
 *   node test-anpr.js localhost:3000 192.168.251.91    -> belirli kamera IP
 *   node test-anpr.js localhost:3000 192.168.251.91 keepalive
 */

const http = require('http');

const SERVER = process.argv[2] || 'localhost:3000';
const CAMERA_IP = process.argv[3] || '192.168.251.91';
const MODE = process.argv[4] || 'default';
const [HOST, PORT] = SERVER.split(':');

const plates = ['34ABC001', '34DEF002', '06XYZ003', '35GHI004', '34JKL005'];

function buildBody(plate) {
  return `--boundary\r\nContent-Type: application/xml\r\n\r\n<EventNotificationAlert><eventType>ANPR</eventType><dateTime>${new Date().toISOString()}</dateTime><licensePlate>${plate}</licensePlate><confidence>92</confidence></EventNotificationAlert>\r\n--boundary--`;
}

function sendPlate(plate, agent) {
  return new Promise((resolve, reject) => {
    const body = buildBody(plate);
    const opts = {
      hostname: HOST,
      port: parseInt(PORT),
      path: '/api/hikvision/anpr-event',
      method: 'POST',
      headers: {
        'Content-Type': 'multipart/form-data; boundary=boundary',
        'Content-Length': Buffer.byteLength(body),
        'X-Real-IP': CAMERA_IP,
      },
    };
    if (agent) {
      opts.agent = agent;
      opts.headers['Connection'] = 'keep-alive';
    }

    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        console.log(`  ${plate} -> ${res.statusCode} ${data}${agent ? ' (keep-alive)' : ''}`);
        resolve();
      });
    });
    req.on('error', (err) => {
      console.error(`  ${plate} -> HATA: ${err.message}`);
      reject(err);
    });
    req.write(body);
    req.end();
  });
}

async function run() {
  const delay = MODE === 'burst' ? 500 : 2000;

  console.log(`\n=== ANPR Kamera Simülatörü ===`);
  console.log(`Sunucu    : ${SERVER}`);
  console.log(`Kamera IP : ${CAMERA_IP} (X-Real-IP header)`);
  console.log(`Mod       : ${MODE}`);
  console.log(`Aralık    : ${delay}ms`);
  console.log(`Plakalar  : ${plates.join(', ')}\n`);

  const agent = MODE === 'keepalive'
    ? new http.Agent({ keepAlive: true, maxSockets: 1 })
    : null;

  for (const plate of plates) {
    await sendPlate(plate, agent);
    await new Promise(r => setTimeout(r, delay));
  }

  if (agent) agent.destroy();
  console.log('\nTamamlandı. PM2 loglarını ve DB\'yi kontrol edin.');
}

run().catch(console.error);
