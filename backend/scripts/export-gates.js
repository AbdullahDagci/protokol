const { prisma } = require('../src/config/database');
(async () => {
  const gates = await prisma.gate.findMany({ include: { branch: true } });
  console.log(JSON.stringify(gates, null, 2));
  const cameras = await prisma.camera.findMany({ select: { id: true, name: true, type: true, gateId: true, branchId: true } });
  console.log('\nCameras:');
  console.log(JSON.stringify(cameras, null, 2));
  await prisma.$disconnect();
})();
