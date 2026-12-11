import { loadConfig } from './config';
import { createApp } from './bootstrap';

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  app.enableShutdownHooks();
  await app.listen(config.PORT, config.HOST);
  console.log(`Dijitai Finans API ${config.HOST}:${config.PORT} adresinde çalışıyor (${config.NODE_ENV})`);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
