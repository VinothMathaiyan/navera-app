import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
for (const k of Object.keys(process.env)) {
  if (/^(MSG91_|RAZORPAY_|WHATSAPP_)/i.test(k)) delete process.env[k];
}
Object.assign(process.env,{NODE_ENV:'test', NAVERA_PILOT:'1', DB:':memory:', ADMIN_KEY:randomUUID()});
const hosted = process.argv.includes('--codespaces');
const { start, seedReviewExample } = await import('./server.js');
seedReviewExample();
const server = await start(hosted ? 3000 : 0, '127.0.0.1');
const url='http://127.0.0.1:'+server.address().port+'/';
console.log('Navera Fresh customer preview: '+url);
if (process.argv.includes('--check')) {
  const page=await fetch(url);
  const catalog=await fetch(url+'api/catalog');
  if (!page.ok || !(await page.text()).includes('<html') || !catalog.ok || !(await catalog.json()).products.length) throw Error('Preview check failed');
  await new Promise(resolve=>server.close(resolve));
} else if (!hosted && process.platform === 'win32') {
  console.log('Keep this window open while browsing. Press Ctrl+C to stop.');
  const browser=spawn('explorer.exe',[url],{stdio:'ignore',detached:true});
  browser.on('error',()=>console.log('Open the address above in your browser.'));
  browser.unref();
}
