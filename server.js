'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

// Load .env if present (zero external dependencies)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !(key in process.env)) process.env[key] = val;
  }
}

function cleanEnv(raw, key) {
  let v = String(raw || '').trim();
  if (key) v = v.replace(new RegExp(`^${key}\\s*=\\s*`, 'i'), '').trim();
  return v.replace(/^["']|["']$/g, '').trim();
}

const PORT = Number(process.env.PORT) || 3080;
const RAW_BASE = cleanEnv(process.env.BASE_URL, 'BASE_URL') || cleanEnv(process.env.RENDER_EXTERNAL_URL, 'RENDER_EXTERNAL_URL') || `http://127.0.0.1:${PORT}`;
const BASE_URL = (/^https?:\/\//i.test(RAW_BASE) ? RAW_BASE : `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');
let FB_APP_ID = cleanEnv(process.env.FB_APP_ID, 'FB_APP_ID');
let FB_APP_SECRET = cleanEnv(process.env.FB_APP_SECRET, 'FB_APP_SECRET');
const FB_LOGIN_CONFIG_ID = cleanEnv(process.env.FB_LOGIN_CONFIG_ID, 'FB_LOGIN_CONFIG_ID') || '1411795277519984';
const COMPANY_NAME = cleanEnv(process.env.COMPANY_NAME, 'COMPANY_NAME') || 'HEALER Media';
const CONTACT_EMAIL = cleanEnv(process.env.CONTACT_EMAIL, 'CONTACT_EMAIL') || 'support@healersocial.com';
const SESSION_SECRET = (process.env.SESSION_SECRET || crypto.randomBytes(24).toString('hex')).trim();
const GRAPH_VERSION = 'v19.0';

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml'
};

// Session store persisted to /tmp so Render wake-ups don't drop active logins
const os = require('node:os');
const SESSION_FILE = path.join(os.tmpdir(), 'healer_social_sessions.json');
const sessions = new Map();
try {
  if (fs.existsSync(SESSION_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) sessions.set(k, v);
    }
  }
} catch (_) {}

function saveSessionsToDisk() {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify(Object.fromEntries(sessions)), 'utf8');
  } catch (_) {}
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    out[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return out;
}

function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies.healer_sid;
  if (!sid) return null;
  return sessions.get(sid) || null;
}

function setSessionCookie(res, sid) {
  const isHttps = BASE_URL.startsWith('https://');
  const flags = [`healer_sid=${encodeURIComponent(sid)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=86400'];
  if (isHttps) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'healer_sid=; Path=/; HttpOnly; Max-Age=0');
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(html);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => {
      raw += c;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function renderTemplate(fileName) {
  let html = fs.readFileSync(path.join(PUBLIC_DIR, fileName), 'utf8');
  return html
    .replaceAll('{{COMPANY_NAME}}', COMPANY_NAME)
    .replaceAll('{{CONTACT_EMAIL}}', CONTACT_EMAIL)
    .replaceAll('{{BASE_URL}}', BASE_URL);
}

function parseMetaSignedRequest(signedRequest, secret) {
  if (!signedRequest || !signedRequest.includes('.') || !secret) return null;
  const [encodedSig, payload] = signedRequest.split('.');
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  if (encodedSig !== expectedSig) return null;
  const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
  return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, BASE_URL);
  const p = urlObj.pathname;

  try {
    // Health check
    if (req.method === 'GET' && p === '/health') {
      return sendJson(res, 200, { ok: true, service: 'healer-social-studio', configured: Boolean(FB_APP_ID && FB_APP_SECRET) });
    }

    // Localhost-only quick setup to save FB_APP_ID & FB_APP_SECRET into .env
    if (req.method === 'POST' && p === '/api/setup') {
      const host = String(req.headers.host || '');
      if (!/^127\.0\.0\.1|^localhost/i.test(host)) {
        return sendJson(res, 403, { ok: false, error: 'Setup API is only allowed on localhost.' });
      }
      const body = JSON.parse(await readBody(req) || '{}');
      const appId = String(body.appId || '').trim();
      const appSecret = String(body.appSecret || '').trim();
      if (!appId || !appSecret) {
        return sendJson(res, 400, { ok: false, error: 'Please enter both App ID and App Secret.' });
      }
      FB_APP_ID = appId;
      FB_APP_SECRET = appSecret;
      const envContent = [
        `PORT=${PORT}`,
        `BASE_URL=${BASE_URL}`,
        `FB_APP_ID=${FB_APP_ID}`,
        `FB_APP_SECRET=${FB_APP_SECRET}`,
        `COMPANY_NAME=${COMPANY_NAME}`,
        `CONTACT_EMAIL=${CONTACT_EMAIL}`,
        `SESSION_SECRET=${SESSION_SECRET}`
      ].join('\n') + '\n';
      await fsp.writeFile(envPath, envContent, 'utf8');
      return sendJson(res, 200, { ok: true, configured: true });
    }

    // Legal & Landing Pages
    if (req.method === 'GET' && p === '/') {
      return sendHtml(res, 200, renderTemplate('index.html'));
    }
    if (req.method === 'GET' && p === '/app') {
      return sendHtml(res, 200, renderTemplate('app.html'));
    }
    if (req.method === 'GET' && (p === '/privacy' || p === '/privacy-policy')) {
      return sendHtml(res, 200, renderTemplate('privacy.html'));
    }
    if (req.method === 'GET' && (p === '/terms' || p === '/terms-of-service')) {
      return sendHtml(res, 200, renderTemplate('terms.html'));
    }
    if (req.method === 'GET' && p === '/data-deletion') {
      return sendHtml(res, 200, renderTemplate('data-deletion.html'));
    }

    // Meta Data Deletion Callback (POST signed_request)
    if (req.method === 'POST' && p === '/api/fb/data-deletion-callback') {
      const raw = await readBody(req);
      const params = new URLSearchParams(raw);
      const signedReq = params.get('signed_request') || '';
      const parsed = parseMetaSignedRequest(signedReq, FB_APP_SECRET);
      const confirmationCode = `DEL-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      if (parsed && parsed.user_id) {
        for (const [sid, sess] of sessions.entries()) {
          if (sess?.user?.id === parsed.user_id) sessions.delete(sid);
        }
      }
      return sendJson(res, 200, {
        url: `${BASE_URL}/data-deletion?code=${confirmationCode}`,
        confirmation_code: confirmationCode
      });
    }

    // Facebook OAuth Login
    if (req.method === 'GET' && p === '/auth/facebook') {
      if (!FB_APP_ID || !FB_APP_SECRET) {
        return redirect(res, '/app?error=' + encodeURIComponent('FB_APP_ID and FB_APP_SECRET are not configured in .env yet.'));
      }
      const state = crypto.randomBytes(12).toString('hex');
      const redirectUri = `${BASE_URL}/auth/facebook/callback`;
      const scopes = [
        'public_profile',
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts'
      ].join(',');
      let authUrl = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?client_id=${encodeURIComponent(FB_APP_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&response_type=code&auth_type=rerequest`;
      if (FB_LOGIN_CONFIG_ID) {
        authUrl += `&config_id=${encodeURIComponent(FB_LOGIN_CONFIG_ID)}&override_default_response_type=true`;
      } else {
        authUrl += `&scope=${encodeURIComponent(scopes)}`;
      }
      return redirect(res, authUrl);
    }

    // Facebook OAuth Callback
    if (req.method === 'GET' && p === '/auth/facebook/callback') {
      const errParam = urlObj.searchParams.get('error_message') || urlObj.searchParams.get('error');
      if (errParam) {
        return redirect(res, '/app?error=' + encodeURIComponent(errParam));
      }
      const code = urlObj.searchParams.get('code');
      if (!code) {
        return redirect(res, '/app?error=' + encodeURIComponent('Missing authorization code from Facebook.'));
      }

      const redirectUri = `${BASE_URL}/auth/facebook/callback`;
      const tokenUrl = `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token?client_id=${encodeURIComponent(FB_APP_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&client_secret=${encodeURIComponent(FB_APP_SECRET)}&code=${encodeURIComponent(code)}`;
      const tRes = await fetch(tokenUrl, { signal: AbortSignal.timeout(15000) });
      const tJson = await tRes.json();
      if (!tRes.ok || !tJson.access_token) {
        return redirect(res, '/app?error=' + encodeURIComponent(tJson?.error?.message || 'Failed to exchange OAuth code.'));
      }
      const userAccessToken = tJson.access_token;

      // Fetch user profile
      const meRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/me?fields=id,name,picture&access_token=${encodeURIComponent(userAccessToken)}`);
      const meJson = await meRes.json();

      // Fetch managed Facebook Pages (pages_show_list)
      const accRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/me/accounts?fields=id,name,category,fan_count,tasks,access_token,picture&limit=100&access_token=${encodeURIComponent(userAccessToken)}`);
      const accJson = await accRes.json();
      const pages = Array.isArray(accJson.data) ? accJson.data : [];

      // Fetch granted permissions for diagnostics
      const permRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/me/permissions?access_token=${encodeURIComponent(userAccessToken)}`);
      const permJson = await permRes.json();
      const permissions = Array.isArray(permJson.data) ? permJson.data : [];

      const sid = crypto.createHmac('sha256', SESSION_SECRET).update(`${Date.now()}-${Math.random()}`).digest('hex');
      sessions.set(sid, {
        user: {
          id: meJson.id || '',
          name: meJson.name || 'Facebook User',
          picture: meJson?.picture?.data?.url || ''
        },
        userAccessToken,
        pages,
        permissions,
        createdAt: Date.now()
      });
      saveSessionsToDisk();

      setSessionCookie(res, sid);
      return redirect(res, '/app');
    }

    if (req.method === 'POST' && p === '/auth/logout') {
      const cookies = parseCookies(req);
      if (cookies.healer_sid) {
        sessions.delete(cookies.healer_sid);
        saveSessionsToDisk();
      }
      clearSessionCookie(res);
      return sendJson(res, 200, { ok: true });
    }

    // API: Session & Pages
    if (req.method === 'GET' && p === '/api/me') {
      const sess = getSession(req);
      if (!sess) {
        return sendJson(res, 200, {
          authenticated: false,
          configured: Boolean(FB_APP_ID && FB_APP_SECRET),
          baseUrl: BASE_URL
        });
      }
      return sendJson(res, 200, {
        authenticated: true,
        configured: true,
        user: sess.user,
        permissions: sess.permissions || [],
        pages: sess.pages.map(pg => ({
          id: pg.id,
          name: pg.name,
          category: pg.category || '',
          fanCount: Number(pg.fan_count) || 0,
          tasks: pg.tasks || [],
          picture: pg?.picture?.data?.url || ''
        }))
      });
    }

    // API: Read recent posts & engagement (demonstrates pages_read_engagement)
    if (req.method === 'GET' && p === '/api/fb/posts') {
      const sess = getSession(req);
      if (!sess) return sendJson(res, 401, { ok: false, error: 'Not authenticated' });
      const pageId = urlObj.searchParams.get('pageId') || '';
      const page = sess.pages.find(x => String(x.id) === String(pageId));
      if (!page) return sendJson(res, 404, { ok: false, error: 'Page not found in your authorized list' });

      const url = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(page.id)}/posts?fields=id,message,created_time,permalink_url,shares,likes.summary(true),comments.summary(true)&limit=10&access_token=${encodeURIComponent(page.access_token)}`;
      let r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      let json = await r.json();
      if (!r.ok || json.error) {
        const fbUrl = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(page.id)}/published_posts?fields=id,message,created_time,permalink_url&limit=10&access_token=${encodeURIComponent(page.access_token)}`;
        const r2 = await fetch(fbUrl, { signal: AbortSignal.timeout(15000) });
        const json2 = await r2.json();
        if (r2.ok && !json2.error) {
          r = r2;
          json = json2;
        }
      }
      if (!r.ok || json.error) {
        const permList = (sess.permissions || []).map(x => `${x.permission}:${x.status}`).join(', ');
        const taskList = (page.tasks || []).join(', ');
        const msg = `${json?.error?.message || 'Failed to read page posts'} | [Perms: ${permList || 'none'}] | [PageTasks: ${taskList || 'none'}]`;
        return sendJson(res, 400, { ok: false, error: msg });
      }
      const posts = (json.data || []).map(item => ({
        id: item.id,
        message: item.message || '(No text caption)',
        createdTime: item.created_time || '',
        permalinkUrl: item.permalink_url || `https://www.facebook.com/${item.id}`,
        likes: item?.likes?.summary?.total_count || 0,
        comments: item?.comments?.summary?.total_count || 0,
        shares: item?.shares?.count || 0
      }));
      return sendJson(res, 200, { ok: true, posts });
    }

    // API: Publish Post to Page (demonstrates pages_manage_posts)
    if (req.method === 'POST' && p === '/api/fb/publish') {
      const sess = getSession(req);
      if (!sess) return sendJson(res, 401, { ok: false, error: 'Not authenticated' });
      const body = JSON.parse(await readBody(req) || '{}');
      const pageId = String(body.pageId || '').trim();
      const message = String(body.message || '').trim();
      const link = String(body.link || '').trim();
      const imageUrl = String(body.imageUrl || '').trim();

      const page = sess.pages.find(x => String(x.id) === pageId);
      if (!page) return sendJson(res, 404, { ok: false, error: 'Page not found in your authorized list' });
      if (!message && !imageUrl) return sendJson(res, 400, { ok: false, error: 'Please enter a post message or image URL.' });

      let endpoint = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(page.id)}/feed`;
      const form = new URLSearchParams({ access_token: page.access_token });
      if (imageUrl) {
        endpoint = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(page.id)}/photos`;
        form.set('url', imageUrl);
        if (message) form.set('caption', message);
      } else {
        form.set('message', message);
        if (link) form.set('link', link);
      }

      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(20000)
      });
      const json = await r.json();
      if (!r.ok || json.error) {
        return sendJson(res, 400, { ok: false, error: json?.error?.message || 'Facebook refused the publish request.' });
      }
      const postId = json.post_id || json.id;
      return sendJson(res, 200, {
        ok: true,
        postId,
        permalinkUrl: `https://www.facebook.com/${postId}`
      });
    }

    // Static assets in /public
    const safePath = path.normalize(path.join(PUBLIC_DIR, p));
    if (safePath.startsWith(PUBLIC_DIR) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return res.end(await fsp.readFile(safePath));
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`HEALER Social Studio Web running at ${BASE_URL} (port ${PORT})`);
});
