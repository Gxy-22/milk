/**
 * moments.js —— 私密朋友圈 / 梦角动态墙
 * ---------------------------------------------------------------
 * 功能：发布图文动态、表情/表情包、点赞、评论、修改内容、删除、导出。
 *       梦角会根据动态内容自动点赞+评论；你评论后，梦角会依据你评论的内容回复。
 * 存储：localforage，键名走 getStorageKey('moments')，即
 *       APP_PREFIX + SESSION_ID + '_moments'
 *       => 自动被本站全量备份（backup-engine.js）打包，导入时随会话 ID 重映射。
 * 隔离：所有样式前缀 cx-moments，避免与用户自定义全局 CSS 冲突。
 * 依赖：config.js(APP_PREFIX)、state.js(SESSION_ID/settings)、core.js(getStorageKey)、
 *       utils.js(showNotification)、localforage、Font Awesome。
 */
(function (global) {
    'use strict';

    var STORE_KEY = 'moments';
    var MAX_IMAGES = 9;
    var MAX_IMG_BYTES = 5 * 1024 * 1024;

    var posts = [];          // 当前动态列表
    var filter = 'all';      // all | me | partner
    var initialized = false;

    /* ---------------- 工具 ---------------- */
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function key() {
        if (typeof getStorageKey === 'function') return getStorageKey(STORE_KEY);
        return (global.APP_PREFIX || 'CHAT_APP_V3_') +
            (global.SESSION_ID || '') + '_' + STORE_KEY;
    }

    function nameOf(author) {
        try {
            if (author === 'me') return (global.settings && settings.myName) || '我';
            return (global.settings && settings.partnerName) || '梦角';
        } catch (e) { return author === 'me' ? '我' : '梦角'; }
    }

    function avatarOf(author) {
        // 头像在本站存于 localforage，且 DOM 上实时渲染，直接读 DOM 最可靠
        try {
            var sel = author === 'me' ? '#my-avatar img' : '#partner-avatar img';
            var el = document.querySelector(sel);
            if (el && el.getAttribute('src')) return el.getAttribute('src');
        } catch (e) { /* ignore */ }
        return '';
    }

    function avatarHtml(author) {
        var src = avatarOf(author);
        var name = nameOf(author);
        if (src) {
            return '<img class="cx-moments-avatar" src="' + esc(src) + '" alt="' + esc(name) + '">';
        }
        return '<div class="cx-moments-avatar cx-moments-avatar-ph">' + esc(name.slice(0, 1)) + '</div>';
    }

    function uid() {
        return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    }

    function pick(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    function fmtTime(ts) {
        var d = new Date(ts);
        var now = new Date();
        var diff = (now - d) / 1000;
        if (diff < 60) return '刚刚';
        if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
        if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
        if (diff < 172800) return '昨天';
        return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }

    function notify(msg, type) {
        if (typeof showNotification === 'function') showNotification(msg, type || 'info');
    }

    /* ---------------- 梦角回复引擎（依据内容匹配） ---------------- */
    var EMOJIS = ['😊', '😍', '🥰', '😘', '🤗', '🥺', '😭', '😂', '😆', '🤔',
        '😴', '😌', '😋', '🍰', '🍓', '☕', '🌸', '🌙', '✨', '❤️',
        '💗', '👍', '🎀', '🫧', '🌈', '☀️'];

    var REPLY_RULES = [
        { re: /(累|困|疲惫|辛苦|加班|熬夜|难受|烦)/, replies: [
            '辛苦啦，快去休息一下 ♡', '别太累了，我有点心疼你', '今天也辛苦了，早点睡好吗', '累了就靠一靠我，我一直在'
        ] },
        { re: /(难过|伤心|想哭|哭|委屈|失落|崩溃)/, replies: [
            '抱抱你，有我在呢', '别难过，我陪着你', '想哭就哭吧，我不会走开', '我在这里，慢慢说给我听'
        ] },
        { re: /(开心|快乐|高兴|哈哈|笑|幸福)/, replies: [
            '看到你开心，我也跟着开心起来了 ✦', '你的快乐我也收到啦', '哈哈，我也笑了', '这份好心情要好好收藏呀'
        ] },
        { re: /(吃|饭|饿|奶茶|美食|蛋糕|火锅|零食|好吃)/, replies: [
            '吃的什么呀，看起来好好吃', '要好好吃饭哦，别饿着', '给我也留一口 ♡', '看得我都馋了'
        ] },
        { re: /(想你|喜欢|爱|想念)/, replies: [
            '我也想你', '我也是 ♡', '被你这句话暖到了', '我一直在想你呀'
        ] },
        { re: /(天气|下雨|雨|晴|风|冷|热|雪)/, replies: [
            '天气变了要照顾好自己呀', '不管什么天气，我都在你这边', '记得添衣，别着凉了'
        ] },
        { re: /(晚安|睡|好梦)/, replies: [
            '晚安，好梦 ✦', '晚安啦，做个好梦', '早点睡，明天见'
        ] },
        { re: /(早安|早上好|起床|早)/, replies: [
            '早安呀，今天也要元气满满 ✦', '早上好，今天也一起加油吧'
        ] },
        { re: /(考试|学习|作业|工作|论文|开会|上班)/, replies: [
            '加油，我相信你', '慢慢来，你可以的', '辛苦啦，别给自己太大压力'
        ] },
        { re: /(漂亮|好看|可爱|美|帅)/, replies: [
            '确实好好看', '你发的都好看', '这个我要多看一眼'
        ] },
        { re: /(谢谢|感谢)/, replies: ['不用谢，我们之间不用客气', '和我还客气什么呀'] }
    ];

    var GENERIC_POST = [
        '我在这里陪着你 ✦', '嗯嗯，我听到啦', '今天也要开心呀', '有你在，真好',
        '我一直在哦 ♡', '你的每句话我都想认真回应'
    ];
    var IMAGE_COMMENTS = [
        '这张图我看了好久，好喜欢 ✦', '画面好可爱，我收下了', '这个我要保存起来，慢慢看'
    ];

    function matchReply(text) {
        if (!text) return null;
        for (var i = 0; i < REPLY_RULES.length; i++) {
            if (REPLY_RULES[i].re.test(text)) return pick(REPLY_RULES[i].replies);
        }
        return null;
    }

    // 梦角对"动态"的自动评论：优先匹配正文关键词，其次心情/图片/兜底
    function genPostComment(p) {
        var text = (p.text || '').trim();
        var hit = matchReply(text);
        if (hit) return hit;
        if (!text && p.images && p.images.length) return pick(IMAGE_COMMENTS);
        if (p.mood) { hit = matchReply(p.mood); if (hit) return hit; }
        if (text) {
            var snip = text.length > 12 ? text.slice(0, 12) + '…' : text;
            return pick([
                '「' + snip + '」——我记住啦 ✦',
                '嗯嗯，「' + snip + '」我都看到了',
                '看到你这条，我忍不住笑了一下'
            ]);
        }
        return pick(GENERIC_POST);
    }

    // 梦角对"我的评论"的回复：依据我评论的内容
    function genReplyToComment(commentText, postText) {
        var hit = matchReply(commentText);
        if (hit) return hit;
        var snip = commentText.length > 12 ? commentText.slice(0, 12) + '…' : commentText;
        return pick([
            '「' + snip + '」…我也是这么想的',
            '嗯嗯，你说得对',
            '「' + snip + '」我听到了 ♡',
            '和我想的一样呢'
        ]);
    }

    /* ---------------- 存储 ---------------- */
    async function load() {
        try {
            var data = await localforage.getItem(key());
            posts = Array.isArray(data) ? data : [];
        } catch (e) {
            posts = [];
        }
        posts.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    }

    async function save() {
        try {
            await localforage.setItem(key(), posts);
        } catch (e) {
            notify('动态保存失败，可能存储空间已满', 'error');
        }
    }

    /* ---------------- 样式（注入一次） ---------------- */
    function injectStyle() {
        if (document.getElementById('cx-moments-style')) return;
        var css = '' +
            '.cx-moments-avatar{width:40px;height:40px;border-radius:12px;object-fit:cover;flex-shrink:0;background:var(--border-color)}' +
            '.cx-moments-avatar-ph{display:flex;align-items:center;justify-content:center;color:#fff;font-weight:600;background:linear-gradient(135deg,var(--accent-color),#c9a7ff)}' +
            '.cx-moments-wrap{padding:4px 2px 8px}' +
            '.cx-moments-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px}' +
            '.cx-moments-filter{display:flex;gap:6px;flex:1}' +
            '.cx-moments-chip{padding:7px 13px;border-radius:18px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer;transition:.2s;white-space:nowrap}' +
            '.cx-moments-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-moments-new{display:flex;align-items:center;gap:6px;padding:8px 14px;border:none;border-radius:18px;background:var(--accent-color);color:#fff;font-size:12px;cursor:pointer;font-weight:600}' +
            '.cx-moments-list{display:flex;flex-direction:column;gap:12px;max-height:60vh;overflow-y:auto;padding-right:2px}' +
            '.cx-moments-post{border:1px solid var(--border-color);background:var(--primary-bg);border-radius:16px;padding:14px;box-shadow:0 2px 10px rgba(0,0,0,.04)}' +
            '.cx-moments-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}' +
            '.cx-moments-meta{display:flex;flex-direction:column;gap:2px;min-width:0}' +
            '.cx-moments-name{font-size:14px;font-weight:600;color:var(--text-primary)}' +
            '.cx-moments-time{font-size:11px;color:var(--text-secondary)}' +
            '.cx-moments-post-tools{margin-left:auto;display:flex;gap:2px}' +
            '.cx-moments-del{border:none;background:transparent;color:var(--text-secondary);cursor:pointer;font-size:13px;padding:5px 8px;border-radius:8px}' +
            '.cx-moments-del:hover{background:rgba(0,0,0,.06);color:var(--text-primary)}' +
            '.cx-moments-del.edit:hover{background:rgba(var(--accent-color-rgb,180,140,255),.15);color:var(--accent-color)}' +
            '.cx-moments-del.danger:hover{background:rgba(255,0,0,.08);color:#e74c3c}' +
            '.cx-moments-text{font-size:14px;line-height:1.7;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;margin-bottom:8px}' +
            '.cx-moments-tags{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}' +
            '.cx-moments-tag{font-size:11px;padding:3px 9px;border-radius:12px;background:rgba(var(--accent-color-rgb,180,140,255),.12);color:var(--accent-color)}' +
            '.cx-moments-imgs{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-bottom:10px}' +
            '.cx-moments-imgs img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;cursor:zoom-in}' +
            '.cx-moments-actions{display:flex;gap:16px;border-top:1px solid var(--border-color);padding-top:10px}' +
            '.cx-moments-act{border:none;background:transparent;color:var(--text-secondary);font-size:12px;cursor:pointer;display:flex;align-items:center;gap:5px;padding:2px 0}' +
            '.cx-moments-act.liked{color:#ff5a8a}' +
            '.cx-moments-comments{margin-top:10px;display:flex;flex-direction:column;gap:6px}' +
            '.cx-moments-comment{font-size:12.5px;line-height:1.5;color:var(--text-primary);background:var(--secondary-bg);padding:7px 10px;border-radius:10px;display:flex;align-items:flex-start;gap:4px}' +
            '.cx-moments-comment .cx-moments-ctext{flex:1;word-break:break-word}' +
            '.cx-moments-comment b{color:var(--accent-color);margin-right:5px}' +
            '.cx-moments-cedit{border:none;background:transparent;color:var(--text-secondary);font-size:11px;cursor:pointer;padding:2px 4px;flex-shrink:0;opacity:.55}' +
            '.cx-moments-cedit:hover{opacity:1;color:var(--accent-color)}' +
            '.cx-moments-cform{display:flex;gap:6px;margin-top:9px;align-items:center}' +
            '.cx-moments-cform input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:12.5px;font-family:var(--font-family)}' +
            '.cx-moments-cform button{border:none;border-radius:10px;background:var(--accent-color);color:#fff;padding:0 14px;font-size:12px;cursor:pointer;flex-shrink:0}' +
            '.cx-moments-cform button.cx-moments-emoji-btn{background:transparent;border:1px solid var(--border-color);color:var(--accent-color);padding:0 9px;height:32px;font-size:15px}' +
            '.cx-moments-emoji-bar{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;padding:8px;border:1px solid var(--border-color);border-radius:12px;background:var(--secondary-bg)}' +
            '.cx-moments-emoji-bar button{border:none;background:transparent;font-size:19px;line-height:1;padding:3px 5px;border-radius:8px;cursor:pointer}' +
            '.cx-moments-emoji-bar button:hover{background:rgba(var(--accent-color-rgb,180,140,255),.15)}' +
            '.cx-moments-empty{text-align:center;color:var(--text-secondary);padding:40px 20px;font-size:13px;line-height:1.8}' +
            '.cx-moments-editor{display:flex;flex-direction:column;gap:12px}' +
            '.cx-moments-editor textarea{width:100%;min-height:96px;resize:vertical;padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg);color:var(--text-primary);font-size:14px;font-family:var(--font-family);box-sizing:border-box}' +
            '.cx-moments-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}' +
            '.cx-moments-row label{font-size:12px;color:var(--text-secondary)}' +
            '.cx-moments-row input[type=text]{flex:1;min-width:90px;padding:8px 10px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:12.5px;font-family:var(--font-family);box-sizing:border-box}' +
            '.cx-moments-previews{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}' +
            '.cx-moments-previews .cx-prev{position:relative}' +
            '.cx-moments-previews img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px}' +
            '.cx-moments-previews .cx-prev i{position:absolute;top:2px;right:5px;color:#fff;text-shadow:0 1px 3px #000;cursor:pointer;font-size:15px}' +
            '.cx-moments-actions-row{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}' +
            '.cx-moments-btn{padding:9px 18px;border-radius:12px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-primary);font-size:13px;cursor:pointer}' +
            '.cx-moments-btn.primary{border:none;background:var(--accent-color);color:#fff;font-weight:600}' +
            '.cx-lightbox{position:fixed;inset:0;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px}' +
            '.cx-lightbox img{max-width:100%;max-height:100%;border-radius:8px}' +
            '@keyframes cxMomFade{from{opacity:0}to{opacity:1}}';
        var style = document.createElement('style');
        style.id = 'cx-moments-style';
        style.textContent = css;
        document.head.appendChild(style);
    }

    /* ---------------- 渲染 ---------------- */
    function visiblePosts() {
        if (filter === 'all') return posts;
        return posts.filter(function (p) { return p.author === filter; });
    }

    function insertAtCursor(el, str) {
        try {
            var start = el.selectionStart != null ? el.selectionStart : el.value.length;
            var end = el.selectionEnd != null ? el.selectionEnd : el.value.length;
            el.value = el.value.slice(0, start) + str + el.value.slice(end);
            var pos = start + str.length;
            el.selectionStart = el.selectionEnd = pos;
            el.focus();
        } catch (e) {
            el.value += str;
        }
    }

    function buildEmojiBar(onPick) {
        var bar = document.createElement('div');
        bar.className = 'cx-moments-emoji-bar';
        EMOJIS.forEach(function (e) {
            var b = document.createElement('button');
            b.type = 'button';
            b.textContent = e;
            b.addEventListener('click', function () { onPick(e); });
            bar.appendChild(b);
        });
        return bar;
    }

    function renderList(container) {
        var list = visiblePosts();
        var box = container.querySelector('.cx-moments-list');
        if (!box) return;
        if (!list.length) {
            box.innerHTML = '<div class="cx-moments-empty">还没有动态<br>点右上角「写动态」，留下此刻的心情吧 ✦</div>';
            return;
        }
        var html = list.map(function (p) {
            var imgs = (p.images && p.images.length)
                ? '<div class="cx-moments-imgs">' + p.images.map(function (src) {
                    return '<img src="' + esc(src) + '" data-cx-lightbox="1" alt="动态图片">';
                }).join('') + '</div>' : '';
            var tags = '';
            if (p.mood) tags += '<span class="cx-moments-tag">☺ ' + esc(p.mood) + '</span>';
            if (p.weather) tags += '<span class="cx-moments-tag">☁ ' + esc(p.weather) + '</span>';
            tags = tags ? '<div class="cx-moments-tags">' + tags + '</div>' : '';
            var liked = !!p.liked;
            var comments = (p.comments || []).map(function (c) {
                var editBtn = c.author === 'me'
                    ? '<button class="cx-moments-cedit" data-act="edit-comment" data-cid="' + esc(c.id) + '" title="修改评论"><i class="fas fa-pen"></i></button>'
                    : '';
                return '<div class="cx-moments-comment"><span class="cx-moments-ctext"><b>' +
                    esc(nameOf(c.author)) + '：</b>' + esc(c.text) + '</span>' + editBtn + '</div>';
            }).join('');
            var commentBox = comments
                ? '<div class="cx-moments-comments">' + comments + '</div>' : '';
            var tools = '<div class="cx-moments-post-tools">' +
                (p.author === 'me'
                    ? '<button class="cx-moments-del edit" data-act="edit" title="修改动态"><i class="fas fa-pen"></i></button>'
                    : '') +
                '<button class="cx-moments-del danger" data-act="del" title="删除"><i class="fas fa-xmark"></i></button>' +
                '</div>';
            return '' +
                '<div class="cx-moments-post" data-id="' + esc(p.id) + '">' +
                '  <div class="cx-moments-head">' +
                '    ' + avatarHtml(p.author) +
                '    <div class="cx-moments-meta">' +
                '      <span class="cx-moments-name">' + esc(nameOf(p.author)) + '</span>' +
                '      <span class="cx-moments-time">' + fmtTime(p.createdAt) + (p.editedAt ? ' · 已编辑' : '') + '</span>' +
                '    </div>' +
                tools +
                '  </div>' +
                (p.text ? '<div class="cx-moments-text">' + esc(p.text) + '</div>' : '') +
                tags + imgs +
                '  <div class="cx-moments-actions">' +
                '    <button class="cx-moments-act ' + (liked ? 'liked' : '') + '" data-act="like">' +
                '      <i class="fas fa-heart"></i> ' + (liked ? '已赞' : '赞') + (p.likes ? ' ' + p.likes : '') +
                '    </button>' +
                '    <button class="cx-moments-act" data-act="focus-comment"><i class="fas fa-comment"></i> 评论 ' + ((p.comments || []).length || '') + '</button>' +
                '  </div>' +
                commentBox +
                '  <div class="cx-moments-cform">' +
                '    <button class="cx-moments-emoji-btn" data-act="emoji" title="表情">☺</button>' +
                '    <input type="text" maxlength="200" placeholder="写下你的评论…">' +
                '    <button data-act="comment">发送</button>' +
                '  </div>' +
                '</div>';
        }).join('');
        box.innerHTML = html;

        // 绑定事件
        box.querySelectorAll('[data-act="del"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                removePost(id);
            });
        });
        box.querySelectorAll('[data-act="edit"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                var p = posts.find(function (x) { return x.id === id; });
                if (p) openEditor(p);
            });
        });
        box.querySelectorAll('[data-act="like"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.closest('.cx-moments-post').getAttribute('data-id');
                toggleLike(id);
            });
        });
        box.querySelectorAll('[data-act="focus-comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var inp = btn.closest('.cx-moments-post').querySelector('.cx-moments-cform input');
                if (inp) inp.focus();
            });
        });
        box.querySelectorAll('[data-act="comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var post = btn.closest('.cx-moments-post');
                var inp = post.querySelector('.cx-moments-cform input');
                if (inp && inp.value.trim()) addComment(post.getAttribute('data-id'), inp.value.trim(), 'me');
            });
        });
        box.querySelectorAll('.cx-moments-cform input').forEach(function (inp) {
            inp.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' && inp.value.trim()) {
                    addComment(inp.closest('.cx-moments-post').getAttribute('data-id'), inp.value.trim(), 'me');
                }
            });
        });
        // 评论表情按钮
        box.querySelectorAll('[data-act="emoji"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var form = btn.closest('.cx-moments-cform');
                var old = form.parentNode.querySelector('.cx-moments-emoji-bar');
                if (old) { old.remove(); return; }
                var inp = form.querySelector('input');
                var bar = buildEmojiBar(function (e) { insertAtCursor(inp, e); });
                form.parentNode.insertBefore(bar, form.nextSibling);
            });
        });
        // 修改评论
        box.querySelectorAll('[data-act="edit-comment"]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var postEl = btn.closest('.cx-moments-post');
                var pid = postEl.getAttribute('data-id');
                var cid = btn.getAttribute('data-cid');
                var p = posts.find(function (x) { return x.id === pid; });
                if (!p) return;
                var c = (p.comments || []).find(function (x) { return x.id === cid; });
                if (!c) return;
                var nv = prompt('修改评论', c.text);
                if (nv == null) return;
                nv = nv.trim();
                if (!nv) return;
                c.text = nv;
                c.editedAt = Date.now();
                save().then(function () { notify('评论已修改 ✦', 'success'); rerender(); });
            });
        });
        box.querySelectorAll('[data-cx-lightbox]').forEach(function (im) {
            im.addEventListener('click', function () { openLightbox(im.src); });
        });
    }

    function openLightbox(src) {
        var lb = document.createElement('div');
        lb.className = 'cx-lightbox';
        lb.innerHTML = '<img src="' + esc(src) + '">';
        lb.addEventListener('click', function () { lb.remove(); });
        document.body.appendChild(lb);
    }

    function refreshFilters(container) {
        container.querySelectorAll('.cx-moments-chip').forEach(function (c) {
            c.classList.toggle('active', c.getAttribute('data-filter') === filter);
        });
    }

    /* ---------------- 交互 ---------------- */
    function toggleLike(id) {
        var p = posts.find(function (x) { return x.id === id; });
        if (!p) return;
        p.liked = !p.liked;
        p.likes = Math.max(0, (p.likes || 0) + (p.liked ? 1 : -1));
        save().then(function () { rerender(); });
    }

    function addComment(id, text, author) {
        var p = posts.find(function (x) { return x.id === id; });
        if (!p) return;
        p.comments = p.comments || [];
        p.comments.push({ id: uid(), author: author, text: text, createdAt: Date.now() });
        save().then(function () { rerender(); });
        // 梦角回复：依据我评论的内容生成回复
        if (author === 'me') {
            var postText = p.text || '';
            setTimeout(function () {
                var cur = posts.find(function (x) { return x.id === id; });
                if (!cur) return;
                cur.comments = cur.comments || [];
                cur.comments.push({
                    id: uid(), author: 'partner',
                    text: genReplyToComment(text, postText), createdAt: Date.now()
                });
                save().then(rerender);
            }, 1200 + Math.random() * 1400);
        }
    }

    function removePost(id) {
        if (!confirm('确定删除这条动态吗？')) return;
        posts = posts.filter(function (x) { return x.id !== id; });
        save().then(function () { rerender(); });
    }

    function rerender() {
        var modal = document.getElementById('cx-moments-modal');
        if (modal && modal.style.display === 'flex') renderList(modal);
    }

    /* ---------------- 发布 / 修改编辑器 ---------------- */
    function openEditor(editPost) {
        var modal = document.getElementById('cx-moments-modal');
        var editingId = editPost ? editPost.id : null;
        var pending = editPost && editPost.images ? editPost.images.slice() : [];
        var wrap = document.createElement('div');
        wrap.className = 'cx-moments-editor';
        wrap.innerHTML = '' +
            '<textarea id="cx-m-text" maxlength="1000" placeholder="此刻想说点什么…"></textarea>' +
            '<div class="cx-moments-row">' +
            '  <label>心情</label><input type="text" id="cx-m-mood" maxlength="12" placeholder="例如：开心 / 平静">' +
            '  <label>天气</label><input type="text" id="cx-m-weather" maxlength="12" placeholder="例如：晴朗">' +
            '</div>' +
            '<div class="cx-moments-row">' +
            '  <label style="cursor:pointer;color:var(--accent-color)"><i class="fas fa-image"></i> 添加图片 / 表情包' +
            '    <input type="file" id="cx-m-file" accept="image/*" multiple style="display:none">' +
            '  </label>' +
            '  <label style="cursor:pointer;color:var(--accent-color)" id="cx-m-emoji-toggle"><i class="fas fa-face-smile"></i> 插入表情</label>' +
            '  <span style="font-size:11px;color:var(--text-secondary)">图片最多 9 张</span>' +
            '</div>' +
            '<div class="cx-moments-previews" id="cx-m-previews"></div>' +
            '<div class="cx-moments-actions-row">' +
            '  <button class="cx-moments-btn" id="cx-m-cancel">取消</button>' +
            '  <button class="cx-moments-btn primary" id="cx-m-publish">' + (editingId ? '保存修改' : '发布') + '</button>' +
            '</div>';

        var content = modal.querySelector('.modal-content');
        var title = content.querySelector('.modal-title span');
        var oldTitle = title.textContent;
        title.textContent = editingId ? '修改动态' : '写动态';
        var body = document.createElement('div');
        body.id = 'cx-m-editor-host';
        body.appendChild(wrap);
        var existing = content.querySelector('.cx-moments-wrap');
        if (existing) existing.style.display = 'none';
        content.insertBefore(body, content.querySelector('.modal-buttons'));

        // 预填（修改模式）
        if (editPost) {
            wrap.querySelector('#cx-m-text').value = editPost.text || '';
            wrap.querySelector('#cx-m-mood').value = editPost.mood || '';
            wrap.querySelector('#cx-m-weather').value = editPost.weather || '';
        }

        var textarea = wrap.querySelector('#cx-m-text');

        function refreshPreviews() {
            var host = wrap.querySelector('#cx-m-previews');
            host.innerHTML = pending.map(function (src, i) {
                return '<div class="cx-prev"><img src="' + esc(src) + '"><i class="fas fa-times-circle" data-i="' + i + '"></i></div>';
            }).join('');
            host.querySelectorAll('i[data-i]').forEach(function (ic) {
                ic.addEventListener('click', function () {
                    pending.splice(parseInt(ic.getAttribute('data-i'), 10), 1);
                    refreshPreviews();
                });
            });
        }
        refreshPreviews();

        wrap.querySelector('#cx-m-file').addEventListener('change', function (e) {
            var files = Array.prototype.slice.call(e.target.files || []);
            files.forEach(function (f) {
                if (pending.length >= MAX_IMAGES) return;
                if (f.size > MAX_IMG_BYTES) { notify('图片过大（>5MB）已跳过', 'warning'); return; }
                var reader = new FileReader();
                reader.onload = function (ev) { if (pending.length < MAX_IMAGES) { pending.push(ev.target.result); refreshPreviews(); } };
                reader.readAsDataURL(f);
            });
            e.target.value = '';
        });

        // 插入表情
        var emojiHost = wrap.querySelector('#cx-m-emoji-toggle');
        var emojiBar = null;
        emojiHost.addEventListener('click', function () {
            if (emojiBar) { emojiBar.remove(); emojiBar = null; return; }
            emojiBar = buildEmojiBar(function (em) { insertAtCursor(textarea, em); });
            wrap.insertBefore(emojiBar, wrap.querySelector('.cx-moments-previews'));
        });

        wrap.querySelector('#cx-m-cancel').addEventListener('click', closeEditor);
        wrap.querySelector('#cx-m-publish').addEventListener('click', function () {
            var text = textarea.value.trim();
            var mood = wrap.querySelector('#cx-m-mood').value.trim();
            var weather = wrap.querySelector('#cx-m-weather').value.trim();
            if (!text && !pending.length) { notify('写点内容或添加图片再发布', 'warning'); return; }
            if (editingId) {
                var ep = posts.find(function (x) { return x.id === editingId; });
                if (ep) {
                    ep.text = text;
                    ep.mood = mood;
                    ep.weather = weather;
                    ep.images = pending.slice();
                    ep.editedAt = Date.now();
                }
                save().then(function () {
                    closeEditor();
                    notify('动态已修改 ✦', 'success');
                    rerender();
                });
                return;
            }
            var newId = uid();
            posts.push({
                id: newId, author: 'me', text: text, images: pending.slice(),
                mood: mood, weather: weather, likes: 0, liked: false,
                comments: [], createdAt: Date.now()
            });
            save().then(function () {
                closeEditor();
                notify('动态已发布 ✦', 'success');
                rerender();
                // 梦角自动点赞 + 依据内容自动评论
                setTimeout(function () {
                    var p = posts.find(function (x) { return x.id === newId; });
                    if (!p) return;
                    if (!p.partnerLiked) {
                        p.partnerLiked = true;
                        p.likes = (p.likes || 0) + 1;
                    }
                    p.comments = p.comments || [];
                    p.comments.push({
                        id: uid(), author: 'partner',
                        text: genPostComment(p), createdAt: Date.now()
                    });
                    save().then(rerender);
                }, 1600 + Math.random() * 1000);
            });
        });

        function closeEditor() {
            if (body.parentNode) body.parentNode.removeChild(body);
            var ex = content.querySelector('.cx-moments-wrap');
            if (ex) ex.style.display = '';
            title.textContent = oldTitle;
        }
    }

    /* ---------------- 主面板 ---------------- */
    function buildModal() {
        var modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-moments-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-images"></i><span>朋友圈 · 动态</span></div>' +
            '  <div class="cx-moments-wrap">' +
            '    <div class="cx-moments-toolbar">' +
            '      <div class="cx-moments-filter">' +
            '        <button class="cx-moments-chip active" data-filter="all">全部</button>' +
            '        <button class="cx-moments-chip" data-filter="me">我</button>' +
            '        <button class="cx-moments-chip" data-filter="partner">' + esc(nameOf('partner')) + '</button>' +
            '      </div>' +
            '      <button class="cx-moments-new"><i class="fas fa-plus"></i> 写动态</button>' +
            '    </div>' +
            '    <div class="cx-moments-list"></div>' +
            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-m-export"><i class="fas fa-download"></i> 导出动态</button>' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-m-close">关闭</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        modal.querySelectorAll('.cx-moments-chip').forEach(function (c) {
            c.addEventListener('click', function () {
                filter = c.getAttribute('data-filter');
                refreshFilters(modal);
                renderList(modal);
            });
        });
        modal.querySelector('.cx-moments-new').addEventListener('click', function () { openEditor(); });
        modal.querySelector('#cx-m-close').addEventListener('click', function () { close(); });
        modal.querySelector('#cx-m-export').addEventListener('click', exportPosts);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    }

    function open() {
        if (!initialized) init();
        load().then(function () {
            var modal = document.getElementById('cx-moments-modal');
            refreshFilters(modal);
            renderList(modal);
            if (typeof showModal === 'function') showModal(modal);
            else modal.style.display = 'flex';
        });
    }

    function close() {
        var modal = document.getElementById('cx-moments-modal');
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    function exportPosts() {
        if (!posts.length) { notify('还没有动态可导出', 'warning'); return; }
        var blob = new Blob([JSON.stringify(posts, null, 2)], { type: 'application/json;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'moments-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        notify('动态已导出', 'success');
    }

    /* ---------------- 菜单入口 ---------------- */
    function addMenuEntry() {
        // 高级功能面板里加一条
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('moments-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'moments-function';
            item.innerHTML = '<i class="fas fa-images"></i><span>朋友圈 · 动态</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        // 设置页加一张卡片
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('moments-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'moments-settings';
            card.innerHTML = '<i class="fas fa-images"></i><span>朋友圈</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
    }

    function init() {
        if (initialized) return;
        injectStyle();
        buildModal();
        addMenuEntry();
        initialized = true;
    }

    // DOM 就绪后注入入口（不依赖修改 index.html 结构）
    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            var hasModal = !!document.getElementById('advanced-modal');
            if (hasModal) { clearInterval(timer); init(); }
            else if (++tries > 60) clearInterval(timer);
        }, 100);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }

    // 全局接口
    global.Moments = {
        open: open,
        close: close,
        init: init,
        exportPosts: exportPosts,
        _genPostComment: genPostComment,
        _genReplyToComment: genReplyToComment
    };
})(window);
