import { buildApp } from './app.js';
import { config } from './config.js';
import { startMatchWorker } from './queue/match-queue.js';

async function main(): Promise<void> {
  startMatchWorker();
  const app = await buildApp();
  await app.listen({ host: config.host, port: config.port });
  console.log(`API 已启动: http://localhost:${config.port}${config.apiPrefix}`);
}

main().catch((error) => {
  console.error('服务启动失败：', error);
  process.exit(1);
});
