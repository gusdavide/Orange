import { OrangeHrmWebSession } from './src/ohr/web-session.js';
import fs from 'node:fs';

async function checkTodayRecords() {
  const envContent = fs.readFileSync('r:/dg/Orange/.env', 'utf-8');
  const env: Record<string, string> = {};
  for (const line of envContent.split('\n')) {
    const idx = line.indexOf('=');
    if (idx > 0) env[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }

  const session = new OrangeHrmWebSession('https://hr.gussrl.it', env.USER, env.PASS);
  const cookie = await session.getSessionCookie();

  const today = new Date().toISOString().slice(0, 10);
  console.log('Querying records for date:', today);

  // Proviamo diverse query su attendance/records
  const url1 = `https://hr.gussrl.it/web/index.php/api/v2/attendance/records?date=${today}`;
  const res1 = await fetch(url1, {
    headers: { Cookie: cookie, Accept: 'application/json' },
  });
  console.log('GET /records?date=today status:', res1.status);
  const data1 = await res1.json();
  console.log('data1:', JSON.stringify(data1, null, 2));

  // Proviamo anche con fromDate e toDate
  const url2 = `https://hr.gussrl.it/web/index.php/api/v2/attendance/records?fromDate=${today}&toDate=${today}`;
  const res2 = await fetch(url2, {
    headers: { Cookie: cookie, Accept: 'application/json' },
  });
  console.log('GET /records?fromDate=today status:', res2.status);
  const data2 = await res2.json();
  console.log('data2:', JSON.stringify(data2, null, 2));
}

checkTodayRecords().catch(console.error);
