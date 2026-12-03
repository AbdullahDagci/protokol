const { prisma } = require('./src/config/database');
(async () => {
  const tariffs = await prisma.tariff.findMany({ include: { timeRules: true } });
  console.log(JSON.stringify(tariffs, null, 2));
  await prisma.$disconnect();
})();
