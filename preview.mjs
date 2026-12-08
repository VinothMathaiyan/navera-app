import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const codespaces = process.argv.includes('--codespaces') || process.env.CODESPACES === 'true';
for (const key of Object.keys(process.env)) {
  if (/^(MSG91_|RAZORPAY_|WHATSAPP_)/i.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB: ':memory:',
  ADMIN_KEY: randomUUID(),
  WALLET_TEST_MODE: codespaces ? 'false' : 'true'
});

const { start } = await import('./server.js');
const server = await start({ host: '127.0.0.1', port: codespaces ? 3000 : 0 });
const url = 'http://127.0.0.1:' + server.address().port + '/';
console.log('Navera customer preview: ' + url);

if (process.argv.includes('--check')) {
  try {
    const [page, catalog] = await Promise.all([fetch(url), fetch(url + 'api/catalog')]);
    if (!page.ok || !(await page.text()).includes('<html') || !catalog.ok || !(await catalog.json()).products.length)
      throw new Error('Preview check failed');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
} else if (!codespaces && process.platform === 'win32') {
  console.log('Keep this window open while browsing. Press Ctrl+C to stop.');
  const browser = spawn('explorer.exe', [url], { stdio: 'ignore', detached: true, windowsHide: true });
  browser.on('error', () => console.log('Open the address above in your browser.'));
  browser.unref();
}
