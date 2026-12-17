/* 传讯 · 手机通知栏 Service Worker
 * 用途：安卓 Chrome 必须通过 Service Worker 的 showNotification()
 * 才能把消息真正显示在手机通知栏（头像 + 名字 + 消息）。
 * 请把本文件放在站点根目录（与 index.html 同级），即 /milk/sw.js。
 */
self.addEventListener('install', function () {
    self.skipWaiting();
});

self.addEventListener('activate', function (event) {
    event.waitUntil(self.clients.claim());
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
