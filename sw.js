/* 传讯 · 手机通知栏 Service Worker
 * 用途：安卓 Chrome 必须通过 Service Worker 的 showNotification()
 * 才能把消息真正显示在手机通知栏（头像 + 名字 + 消息）。
 * 请把本文件放在站点根目录（与 index.html 同级），即 /milk/sw.js。
 */
var CACHE = 'chuanxun-v1';

self.addEventListener('install', function (event) {
    self.skipWaiting();
    // 只预缓存入口页；JS/CSS 不缓存，避免更新后拿到旧版本
    event.waitUntil(
        caches.open(CACHE).then(function (c) {
            return c.add('./').catch(function () {});
        }).catch(function () {})
    );
});

self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (k) {
                if (k !== CACHE) return caches.delete(k);
            }));
        }).then(function () { return self.clients.claim(); })
    );
});

// 导航请求：网络优先，失败时回退到缓存的入口页（离线也能打开）
self.addEventListener('fetch', function (event) {
    var req = event.request;
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req).then(function (res) {
                var copy = res.clone();
                caches.open(CACHE).then(function (c) { c.put('./', copy); }).catch(function () {});
                return res;
            }).catch(function () {
                return caches.match('./').then(function (r) { return r || Response.error(); });
            })
        );
    }
});

self.addEventListener('notificationclick', function (event) {
    event.notification.close();
    var target = (event.notification.data && event.notification.data.url) || self.registration.scope;
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
            for (var i = 0; i < list.length; i++) {
                var c = list[i];
                try {
                    if ('focus' in c) {
                        var p = c.focus();
                        return p && p.then ? p : p;
                    }
                } catch (e) {}
            }
            if (self.clients.openWindow) return self.clients.openWindow(target);
        })
    );
});
