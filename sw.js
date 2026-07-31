// Service Worker - 义乌房产创作工作台 PWA
const CACHE_NAME = 'ywfc-v1.0.0';
const STATIC_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

// 安装：预缓存静态资源
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      console.log('[SW] 预缓存静态资源');
      return cache.addAll(STATIC_ASSETS).catch(err => console.log('[SW] 部分资源预缓存失败:', err));
    })
  );
  self.skipWaiting();
});

// 激活：清理旧缓存
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      );
    })
  );
  self.clients.claim();
});

// 请求策略
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);

  // API 请求：网络优先，失败回退缓存
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req).then(res => {
        // 缓存最新 API 响应
        const clone = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
        return res;
      }).catch(() => {
        return caches.match(req).then(cached => cached || new Response(
          JSON.stringify({code:-1, msg:'离线状态，数据不可用'}),
          {headers:{'Content-Type':'application/json'}}
        ));
      })
    );
    return;
  }

  // 静态资源：缓存优先，失败回退网络
  if (req.method === 'GET') {
    event.respondWith(
      caches.match(req).then(cached => {
        return cached || fetch(req).then(res => {
          // 缓存新资源
          if (res.ok && url.origin === self.location.origin) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(req, clone));
          }
          return res;
        }).catch(() => cached);
      })
    );
  }
});

// 接收消息：手动更新
self.addEventListener('message', event => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});
