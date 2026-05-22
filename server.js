const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const puppeteer = require('puppeteer-core');

const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = process.env.PORT || 3000;
const VIEWPORT = { width: 1280, height: 720 };

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const sessions = new Map();

async function startSession(ws) {
  const sessionId = crypto.randomUUID();
  let cdp;

  try {
    const browser = sessions.get('__browser__') || await (async () => {
      const b = await puppeteer.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--disable-accelerated-2d-canvas',
          '--no-first-run',
          '--no-default-browser-check',
          `--window-size=${VIEWPORT.width},${VIEWPORT.height}`
        ]
      });
      sessions.set('__browser__', b);
      return b;
    })();

    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport(VIEWPORT);

    cdp = await page.target().createCDPSession();

    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      send(ws, { type: 'url', url: frame.url() });
    });

    await cdp.send('Page.enable');
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 90,
      maxWidth: VIEWPORT.width,
      maxHeight: VIEWPORT.height
    });

    cdp.on('Page.screencastFrame', frame => {
      send(ws, {
        type: 'frame',
        data: frame.data,
        frameSessionId: frame.sessionId
      });
    });

    await page.goto('data:text/html,<html><body style="background:%23111;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:%23888;font-family:sans-serif"><h1>SafeBrowse</h1><p style="color:%23555;text-align:center;margin-top:1em">Enter a URL above to start browsing safely</p></body></html>');

    sessions.set(sessionId, { browser, context, page, cdp });

    send(ws, { type: 'ready', viewport: VIEWPORT });

    ws.on('message', async raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (!cdp) return;

        switch (msg.type) {
          case 'navigate': {
            let url = msg.url.trim();
            if (url && !/^https?:\/\//i.test(url)) {
              url = 'https://' + url;
            }
            if (url) page.goto(url, { timeout: 15000 }).catch(() => {});
            break;
          }
          case 'back':
            page.goBack();
            break;
          case 'forward':
            page.goForward();
            break;
          case 'reload':
            page.reload();
            break;
          case 'resize':
            await page.setViewport(msg.viewport);
            await cdp.send('Page.startScreencast', {
              format: 'jpeg',
              quality: 80,
              maxWidth: msg.viewport.width,
              maxHeight: msg.viewport.height
            });
            break;
          case 'mouse':
            if (msg.event) {
              await cdp.send('Input.dispatchMouseEvent', msg.event).catch(() => {});
            }
            break;
          case 'key':
            if (msg.event) {
              await cdp.send('Input.dispatchKeyEvent', msg.event).catch(() => {});
            }
            break;
          case 'ackFrame':
            if (msg.frameSessionId) {
              await cdp.send('Page.screencastFrameAck', { sessionId: msg.frameSessionId }).catch(() => {});
            }
            break;
          case 'newSession':
            cleanup();
            startSession(ws);
            break;
        }
      } catch (e) {
        // ignore malformed messages
      }
    });

    ws.on('close', cleanup);

    function cleanup() {
      sessions.delete(sessionId);
      try { context.close().catch(() => {}); } catch {}
      cdp = null;
    }

  } catch (e) {
    console.error('Session error:', e.stack || e.message);
    send(ws, { type: 'error', message: e.message });
    try { ws.close(); } catch {}
  }
}

function send(ws, data) {
  try {
    ws.send(JSON.stringify(data));
  } catch {
    // ignore
  }
}

wss.on('connection', startSession);

server.listen(PORT, () => {
  console.log(`SafeBrowse running at http://localhost:${PORT}`);
});
