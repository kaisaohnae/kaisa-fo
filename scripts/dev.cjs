// Starts `next dev` on port 5551, first ending whatever process holds that port.
const {execSync, spawn} = require('child_process');

const PORT = 5551;

function pidsOnPort(port) {
  const cmd = process.platform === 'win32' ? `netstat -ano -p tcp` : `lsof -ti tcp:${port} -sTCP:LISTEN`;
  let out = '';
  try {
    out = execSync(cmd, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
  } catch {
    return []; // lsof exits 1 when nothing listens
  }
  if (process.platform !== 'win32') return out.split(/\s+/).filter(Boolean);
  return [...new Set(out.split(/\r?\n/)
    .filter(line => /LISTENING/.test(line) && new RegExp(`:${port}\\s`).test(line))
    .map(line => line.trim().split(/\s+/).pop())
    .filter(pid => pid && pid !== '0'))];
}

for (const pid of pidsOnPort(PORT)) {
  execSync(process.platform === 'win32' ? `taskkill /PID ${pid} /F /T` : `kill -9 ${pid}`, {stdio: 'ignore'});
  console.log(`stopped process ${pid} on port ${PORT}`);
}

const child = spawn('npx', ['next', 'dev', '-p', String(PORT)], {stdio: 'inherit', shell: true});
child.on('exit', code => process.exit(code ?? 0));
