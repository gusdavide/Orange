import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function curlRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    cookies?: string;
  } = {}
): Promise<{ status: number; headers: Record<string, string>; body: string; cookies: string[] }> {
  const args = ['-s', '-i', '--connect-timeout', '10'];

  if (options.method && options.method !== 'GET') {
    args.push('-X', options.method);
  }

  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      args.push('-H', `${k}: ${v}`);
    }
  }

  if (options.cookies) {
    args.push('-H', `Cookie: ${options.cookies}`);
  }

  if (options.body) {
    args.push('-d', options.body);
  }

  args.push(url);

  const { stdout } = await execFileAsync('curl.exe', args, { maxBuffer: 10 * 1024 * 1024 });

  // Parsing risposta HTTP: headers e body
  // Possono esserci più blocchi di headers per i redirect (100 Continue o 302)
  const parts = stdout.split(/\r?\n\r?\n/);
  let headerBlock = parts[0];
  let body = parts.slice(1).join('\n\n');

  // Se è un redirect 302, prendi l'ultimo blocco di headers valido se seguito da body
  const lines = headerBlock.split(/\r?\n/);
  const statusLine = lines[0] || '';
  const statusMatch = statusLine.match(/HTTP\/[\d.]+\s+(\d+)/);
  const status = statusMatch ? parseInt(statusMatch[1], 10) : 0;

  const resHeaders: Record<string, string> = {};
  const setCookies: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colonIdx = line.indexOf(':');
    if (colonIdx > 0) {
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      resHeaders[key] = val;
      if (key === 'set-cookie') {
        setCookies.push(val);
      }
    }
  }

  return { status, headers: resHeaders, body, cookies: setCookies };
}
