require('dotenv').config();
const { HikvisionISAPI } = require('../src/services/hikvision.service');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

(async () => {
  const cams = await prisma.camera.findMany({ where: { isActive: true } });
  for (const c of cams) {
    const isapi = new HikvisionISAPI(c);
    await isapi.closeAlarmOutput();
    console.log('Kapatildi:', c.name, c.ipAddress);
  }
  await prisma.$disconnect();
})();
