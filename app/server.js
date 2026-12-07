/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
// 极小的本地静态站 + 日历 API（给页面和其他本地应用用）。
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.moc3': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
};

// Calendar API for other local apps (127.0.0.1 only):
//   GET  /api/calendar/read?date=YYYY-MM-DD
//   GET  /api/calendar/range?from=YYYY-MM-DD&to=YYYY-MM-DD
//   POST /api/calendar/create  {"subject":"...","start":"YYYY-MM-DD HH:mm","end":"...","body":"...","reminderMinutes":15}
async function handleApi(req, res, url) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const calendar = require('./calendar');
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    if (url === '/api/calendar/read') {
      const dateParam = parsed.searchParams.get('date');
      const target = dateParam ? new Date(dateParam + 'T00:00:00') : new Date();
      const events = await calendar.readDay(target);
      res.end(JSON.stringify({ ok: true, events }));
      return;
    }
    if (url === '/api/calendar/range') {
      const from = parsed.searchParams.get('from');
      const to = parsed.searchParams.get('to');
      if (!from || !to) {
        res.end(JSON.stringify({ ok: false, error: 'from/to required (YYYY-MM-DD)' }));
        return;
      }
      const events = await calendar.readRange(new Date(from + 'T00:00:00'), new Date(to + 'T00:00:00'));
      res.end(JSON.stringify({ ok: true, events }));
      return;
    }
    if (url === '/api/calendar/create' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', async () => {
        try {
          const data = JSON.parse(body || '{}');
          const result = await calendar.createEvent(
            data.subject,
            data.start,
            data.end || '',
            data.body || '',
            data.reminderMinutes,
          );
          res.end(JSON.stringify(result));
        } catch (error) {
          res.end(JSON.stringify({ ok: false, error: (error && error.message) || 'bad-request' }));
        }
      });
      return;
    }
    res.end(JSON.stringify({
      ok: false,
      error: 'unknown-api',
      endpoints: [
        'GET /api/calendar/read?date=YYYY-MM-DD',
        'GET /api/calendar/range?from=YYYY-MM-DD&to=YYYY-MM-DD',
        'POST /api/calendar/create {subject,start,end,body,reminderMinutes}',
      ],
    }));
  } catch (error) {
    res.end(JSON.stringify({ ok: false, error: (error && error.message) || 'error' }));
  }
}

function start(root, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = decodeURIComponent((req.url || '/').split('?')[0]);
        if (url.startsWith('/api/')) {
          await handleApi(req, res, url);
          return;
        }
        let p = path.join(root, url === '/' ? '/app/index.html' : url);
        if (!p.startsWith(root)) { res.writeHead(403); return res.end('no'); }
        if (!fs.existsSync(p)) { res.writeHead(404); return res.end('404'); }
        const actual = fs.realpathSync.native(p);
        const relative = path.relative(fs.realpathSync.native(root), actual);
        if (relative.startsWith('..') || path.isAbsolute(relative) ||
            relative.split(path.sep).some(part => part.toLowerCase() === 'private') || relative.includes(':')) {
          res.writeHead(403); return res.end('no');
        }
        fs.readFile(actual, (err, buf) => {
          if (err) { res.writeHead(404); return res.end('404 ' + url); }
          res.writeHead(200, {
            'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(buf);
        });
      } catch (e) {
        res.writeHead(500); res.end('err');
      }
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

module.exports = { start };
