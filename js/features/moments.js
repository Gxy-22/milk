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

    // 若启用了自定义人设，则按人设语气改写文本
    function toneText(s) {
        try {
            if (typeof global.cxApplyPersonaTone === 'function') return global.cxApplyPersonaTone(s);
        } catch (e) {}
        return s;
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
                    text: toneText(genReplyToComment(text, postText)), createdAt: Date.now()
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
                        text: toneText(genPostComment(p)), createdAt: Date.now()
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

/* ================================================================
 *  智能回复引擎 · 进场主动消息
 * ---------------------------------------------------------------
 *  1) 接管 window.simulateReply：回复依据你发出的消息生成。
 *     优先级：自定义回复库中语义相近的条目 → 按内容匹配的规则模板 →
 *     兜底模板（会引用你的原话），避免答非所问。
 *  2) 每次进入页面（入场声明/欢迎动画结束后）2 秒，梦角主动发一条消息，
 *     按时段问候，且不会连续重复同一句。
 * ================================================================ */
(function (global) {
    'use strict';

    var FALLBACKS = [
        '嗯，「{q}」——我在听着呢，接着说。',
        '「{q}」……我记下了，然后呢？',
        '原来是这样，{q}。你现在感觉怎么样？',
        '你说「{q}」的时候，我在想你的表情。'
    ];

    var CHAT_RULES = [
        { re: /(在吗|在不在|在么|你好|嗨|hello|hi\b|哈喽)/i, replies: [
            '在的，我一直在呀。', '嗯，我在呢，怎么啦？', '在呀，刚好在想你。'
        ] },
        { re: /(晚安|好梦|睡了|去睡|睡觉)/, replies: [
            '晚安，做个好梦 ✦', '晚安啦，明天见。', '去睡吧，我守着你。'
        ] },
        { re: /(早安|早上好|起床|早呀)/, replies: [
            '早安，今天也要好好的 ✦', '早呀，昨晚睡得好吗？'
        ] },
        { re: /(累|困|疲惫|辛苦|加班|熬夜)/, replies: [
            '辛苦了……{q}，先歇一会儿吧。', '听得出来你累了，别硬撑，我陪着你。', '累了就靠一靠我，别自己扛着。', '今天辛苦了，早点休息好吗？'
        ] },
        { re: /(难过|伤心|想哭|哭|委屈|失落|崩溃|焦虑|郁闷|难受)/, replies: [
            '怎么了，{q}……愿意跟我说说吗？', '抱抱你，我在这儿呢。', '别一个人憋着，跟我讲讲好不好？', '我听着呢，你慢慢说。'
        ] },
        { re: /(生气|气死|可恶|讨厌|过分|火大|烦死)/, replies: [
            '谁惹你生气了？我站你这边。', '别气坏了身体，先深呼吸一下。', '嗯，{q}——换我我也会生气。'
        ] },
        { re: /(开心|高兴|快乐|哈哈|嘻嘻|好耶|太棒|舒服|爽)/, replies: [
            '看你这么开心，我也跟着高兴起来了。', '哈哈，{q}，真好。', '发生什么好事啦？快跟我讲讲。'
        ] },
        { re: /(想你|想我|喜欢|爱你)/, replies: [
            '我也想你，一直都在。', '被你这么一说，心里暖暖的。', '嗯，我也一样的想你。'
        ] },
        { re: /(吃|饭|饿|奶茶|火锅|咖啡|烧烤|外卖|好吃|馋)/, replies: [
            '{q}——听着就馋了，吃的什么呀？', '别饿着自己，记得按时吃饭。', '好好吃一顿，吃饱了心情也会好。'
        ] },
        { re: /(天气|下雨|雨|下雪|好冷|好热|冷|热|刮风)/, replies: [
            '外面是这样呀，出门记得照顾好自己。', '{q}……记得添衣，别着凉了。'
        ] },
        { re: /(上班|工作|老板|同事|开会|考试|学习|作业|论文|上课)/, replies: [
            '{q}——辛苦啦，忙完记得歇一歇。', '慢慢来，别给自己太大压力，我相信你。'
        ] },
        { re: /(生病|头疼|感冒|发烧|肚子疼|不舒服|咳嗽|疼)/, replies: [
            '不舒服就先休息，多喝点热水，别硬撑。', '要不要去看看医生？我有点担心你。'
        ] },
        { re: /(为什么|怎么|什么|哪|谁|几点|多少|是不是|能不能|可不可以|\?|？)/, replies: [
            '嗯……你说{q}呀，我想想——你先说说你的想法？', '{q}……这个问题我想认真回答你，你心里是怎么想的？'
        ] },
        { re: /(今天|刚刚|刚才|去了|买了|看了|玩了|遇到|做了)/, replies: [
            '{q}——听起来很有意思，然后呢？', '嗯嗯，{q}，后来怎么样了？'
        ] }
    ];

    /* ---------------- 文本工具 ---------------- */
    function stripPunct(s) {
        return String(s == null ? '' : s).replace(/[\s\u3000，。！？、；：""''「」『』（）()【】\[\]{}.,!?;:'"~～…·\-—_*#@]/g, '');
    }

    function excerpt(text) {
        var t = String(text || '').replace(/\s+/g, ' ').trim();
        if (t.length > 14) t = t.slice(0, 14) + '…';
        return t;
    }

    function fill(tpl, userText) {
        return String(tpl).replace(/\{q\}/g, excerpt(userText));
    }

    function bigrams(s) {
        var m = {};
        for (var i = 0; i < s.length - 1; i++) {
            var g = s.substr(i, 2);
            m[g] = (m[g] || 0) + 1;
        }
        return m;
    }

    /* 自定义回复库过滤（沿用原逻辑：分组禁用 / 单项屏蔽） */
    function getReplyPool() {
        try {
            var disabled = new Set();
            try {
                var raw = localStorage.getItem('disabledReplyItems');
                if (raw) JSON.parse(raw).forEach(function (x) { disabled.add(x); });
            } catch (e) {}
            var disabledGroupItems = new Set();
            (window.customReplyGroups || []).forEach(function (g) {
                if (g && g.disabled && Array.isArray(g.items)) {
                    g.items.forEach(function (it) { disabledGroupItems.add(it); });
                }
            });
            var list = (typeof customReplies !== 'undefined' && customReplies) ? customReplies : [];
            return list.filter(function (r) {
                return r && !disabled.has(r) && !disabledGroupItems.has(r);
            }).map(function (r) { return String(r).trim(); }).filter(Boolean);
        } catch (e) {
            try { return (customReplies || []).slice(); } catch (e2) { return []; }
        }
    }

    /* 从自定义库里找语义相近的一条（相似度不够就不硬用） */
    function bestMatch(userText, pool, minScore) {
        if (!pool || !pool.length) return null;
        var u = stripPunct(userText);
        if (!u) return null;
        var ub = bigrams(u);
        var bestScore = 0, best = [];
        var limit = Math.min(pool.length, 800);
        for (var i = 0; i < limit; i++) {
            var it = pool[i];
            var st = stripPunct(it);
            if (!st) continue;
            var ib = bigrams(st), sc = 0;
            for (var g in ib) { if (ub[g]) sc += Math.min(ub[g], ib[g]); }
            if (st.length >= 2 && u.indexOf(st) >= 0) sc += 2;
            if (u.length >= 2 && st.indexOf(u) >= 0) sc += 2;
            if (sc > bestScore) { bestScore = sc; best = [it]; }
            else if (sc === bestScore && sc > 0) best.push(it);
        }
        if (bestScore >= minScore && best.length) return best[Math.floor(Math.random() * best.length)];
        return null;
    }

    function matchedRule(userText) {
        if (!userText) return null;
        for (var i = 0; i < CHAT_RULES.length; i++) {
            if (CHAT_RULES[i].re.test(userText)) return CHAT_RULES[i];
        }
        return null;
    }

    /* 去掉虚词后按“实词重合度”做中等强度匹配（规则没命中时才用） */
    var STOP_CHARS = /[的了啊呀吗呢吧哦嗯我你他她它是在有就也都很太不和跟这那个要去来想又还会能只把被给让]/g;

    function contentChars(s) {
        var m = {};
        String(s).replace(STOP_CHARS, '').split('').forEach(function (c) {
            if (/[\u4e00-\u9fa5A-Za-z0-9]/.test(c)) m[c] = 1;
        });
        return m;
    }

    function moderateMatch(userText, pool) {
        if (!pool || !pool.length) return null;
        var u = String(userText || '');
        if (!u) return null;
        var uc = contentChars(u);
        var bestScore = 0, best = [];
        var limit = Math.min(pool.length, 800);
        for (var i = 0; i < limit; i++) {
            var it = pool[i];
            var ic = contentChars(it), sc = 0;
            for (var k in uc) if (ic[k]) sc++;
            if (sc > bestScore) { bestScore = sc; best = [it]; }
            else if (sc === bestScore && sc > 0) best.push(it);
        }
        if (bestScore >= 3 && best.length) return best[Math.floor(Math.random() * best.length)];
        return null;
    }

    var recentSent = [];

    function oneReply(userText, used) {
        var pool = getReplyPool();
        var text = '';
        if (userText) {
            var strong = bestMatch(userText, pool, 2);
            if (strong && used.indexOf(strong) < 0) text = strong;
            if (!text) {
                var rule = matchedRule(userText);
                if (rule) {
                    var all = rule.replies.map(function (t) { return fill(t, userText); });
                    var cands = all.filter(function (t) { return used.indexOf(t) < 0; });
                    if (!cands.length) cands = all;
                    if (cands.length) text = cands[Math.floor(Math.random() * cands.length)];
                }
            }
            if (!text) {
                var moderate = moderateMatch(userText, pool);
                if (moderate && used.indexOf(moderate) < 0) text = moderate;
            }
            if (!text) {
                var fbAll = FALLBACKS.map(function (t) { return fill(t, userText); });
                var fb = fbAll.filter(function (t) { return used.indexOf(t) < 0; });
                if (!fb.length) fb = fbAll;
                text = fb[Math.floor(Math.random() * fb.length)];
            }
        }
        if (!text) {
            var rest = pool.filter(function (t) { return used.indexOf(t) < 0; });
            if (rest.length) text = rest[Math.floor(Math.random() * rest.length)];
        }
        if (!text) text = '我在听呢，你接着说。';
        recentSent.push(text);
        if (recentSent.length > 12) recentSent.shift();
        return text;
    }

    /* ---------------- 接管回复逻辑 ---------------- */
    function smartSimulateReply() {
        if (typeof settings === 'undefined' || !settings) return;
        if (typeof messages === 'undefined' || !messages) return;
        if (typeof addMessage !== 'function') return;

        function showTyping() {
            try {
                if (!settings.typingIndicatorEnabled) return;
                var tiWrapper = document.getElementById('typing-indicator-wrapper');
                var tiLabel = document.getElementById('typing-indicator-label');
                var tiAvatar = document.getElementById('typing-indicator-avatar');
                if (tiLabel) tiLabel.textContent = (settings.partnerName || '对方') + ' 正在输入';
                if (tiWrapper) {
                    if (typeof positionTypingIndicator === 'function') positionTypingIndicator();
                    tiWrapper.style.display = 'block';
                }
                if (tiAvatar && DOMElements && DOMElements.partner && DOMElements.partner.avatar) {
                    var partnerImg = DOMElements.partner.avatar.querySelector('img');
                    tiAvatar.innerHTML = partnerImg ? '<img src="' + partnerImg.src + '">' : '<i class="fas fa-user"></i>';
                }
                if (DOMElements && DOMElements.chatContainer) {
                    DOMElements.chatContainer.scrollTop = DOMElements.chatContainer.scrollHeight;
                }
            } catch (e) {}
        }

        function hideTyping() {
            try {
                if (window._typingIndicatorAutoHideTimer) {
                    clearTimeout(window._typingIndicatorAutoHideTimer);
                    window._typingIndicatorAutoHideTimer = null;
                }
            } catch (e) {}
            var _tiW = document.getElementById('typing-indicator-wrapper');
            if (_tiW) {
                var _tiInner = _tiW.querySelector('.typing-indicator');
                if (_tiInner) {
                    _tiInner.classList.add('hiding');
                    setTimeout(function () {
                        _tiW.style.display = 'none';
                        if (_tiInner) _tiInner.classList.remove('hiding');
                    }, 240);
                } else {
                    _tiW.style.display = 'none';
                }
            }
        }

        /* 已读回执 */
        var changed = false;
        messages.forEach(function (msg) {
            if (msg.sender === 'user' && msg.status !== 'read') { msg.status = 'read'; changed = true; }
        });
        if (changed) {
            try {
                if (typeof _updateReadReceiptsDOM === 'function') _updateReadReceiptsDOM();
                if (typeof throttledSaveData === 'function') throttledSaveData();
            } catch (e) {}
        }

        /* 人格切换（沿用原逻辑） */
        try {
            if (typeof partnerPersonas !== 'undefined' && partnerPersonas && partnerPersonas.length > 0 && Math.random() < 0.3) {
                var nextPersona = partnerPersonas[Math.floor(Math.random() * partnerPersonas.length)];
                settings.partnerName = nextPersona.name;
                if (DOMElements.partner && DOMElements.partner.name) DOMElements.partner.name.textContent = nextPersona.name;
                if (nextPersona.avatar) {
                    if (typeof updateAvatar === 'function') updateAvatar(DOMElements.partner.avatar, nextPersona.avatar);
                    try { localforage.setItem(getStorageKey('partnerAvatar'), nextPersona.avatar); } catch (e) {}
                }
                if (typeof throttledSaveData === 'function') throttledSaveData();
            }
        } catch (e) {}

        /* 低概率拍一拍（沿用原逻辑） */
        if (Math.random() < 0.03 && typeof window._triggerPartnerPoke === 'function') {
            window._triggerPartnerPoke();
            return;
        }

        /* 最近一条用户消息作为语境 */
        var lastUser = null;
        var userMsgs = messages.filter(function (m) { return m.sender === 'user' && m.text; });
        if (userMsgs.length) lastUser = userMsgs[userMsgs.length - 1];
        var userText = lastUser ? lastUser.text : '';

        var replyCount = Math.random() < 0.75 ? 1 : (Math.random() < 0.95 ? 2 : 3);
        var roundUsed = [];
        var texts = [];
        for (var i = 0; i < replyCount; i++) {
            var t = oneReply(userText, recentSent.concat(roundUsed));
            roundUsed.push(t);
            texts.push(t);
        }

        showTyping();

        var dmin = Number(settings.replyDelayMin) || 3000;
        var dmax = Number(settings.replyDelayMax) || 7000;
        if (dmax < dmin) dmax = dmin;
        var delay = 0;

        texts.forEach(function (replyText, idx) {
            var delayRange = dmax - dmin;
            delay += dmin + Math.random() * delayRange;
            setTimeout(function () {
                try {
                    // 按自定义人设调整语气
                    var baseText = (typeof window.cxApplyPersonaTone === 'function')
                        ? window.cxApplyPersonaTone(replyText) : replyText;
                    var finalText = baseText;
                    var separateEmoji = null;
                    var customEmojisList = (typeof customEmojis !== 'undefined' && customEmojis) ? customEmojis : [];
                    if (customEmojisList.length && Math.random() < 0.2) {
                        var emoji = customEmojisList[Math.floor(Math.random() * customEmojisList.length)];
                        if (settings.emojiMixEnabled !== false) {
                            finalText = Math.random() < 0.5 ? emoji + ' ' + baseText : baseText + ' ' + emoji;
                        } else separateEmoji = emoji;
                    }
                    addMessage({
                        id: Date.now() + idx,
                        sender: settings.partnerName || '对方',
                        text: finalText,
                        timestamp: new Date(),
                        status: 'received',
                        favorited: false,
                        note: null,
                        replyTo: (idx === 0 && lastUser && Math.random() < 0.75)
                            ? { id: lastUser.id, text: lastUser.text, sender: lastUser.sender } : null,
                        type: 'normal'
                    });
                    if (typeof window._sendPartnerNotification === 'function') {
                        window._sendPartnerNotification(settings.partnerName || '对方', finalText);
                    }
                    if (typeof playSound === 'function') playSound('message');

                    /* 表情包（沿用原逻辑） */
                    var stickerPool = [];
                    if (typeof stickerLibrary !== 'undefined' && stickerLibrary) {
                        try {
                            var dis = new Set();
                            var rawSt = localStorage.getItem('disabledStickerItems');
                            if (rawSt) JSON.parse(rawSt).forEach(function (x) { dis.add(x); });
                            stickerPool = stickerLibrary.filter(function (s) { return !dis.has(s); });
                        } catch (e) {}
                    }
                    if (stickerPool.length && Math.random() < 0.15 && idx === texts.length - 1) {
                        setTimeout(function () {
                            var randomSticker = stickerPool[Math.floor(Math.random() * stickerPool.length)];
                            addMessage({
                                id: Date.now() + idx + 2000, sender: settings.partnerName || '对方',
                                text: '', timestamp: new Date(), image: randomSticker,
                                status: 'received', favorited: false, note: null, type: 'normal'
                            });
                            if (typeof playSound === 'function') playSound('message');
                            if (typeof window._sendPartnerNotification === 'function') {
                                window._sendPartnerNotification(settings.partnerName || '对方', '[表情]');
                            }
                        }, 400 + Math.random() * 600);
                    }

                    if (separateEmoji) {
                        setTimeout(function () {
                            addMessage({
                                id: Date.now() + idx + 1000,
                                sender: settings.partnerName || '对方',
                                text: separateEmoji,
                                timestamp: new Date(),
                                status: 'received',
                                favorited: false,
                                note: null,
                                type: 'normal'
                            });
                            if (typeof playSound === 'function') playSound('message');
                        }, 300 + Math.random() * 400);
                    }

                    if (idx === texts.length - 1) hideTyping();
                } catch (e) {
                    console.error('[smartReply] 出错:', e);
                    try { hideTyping(); } catch (e2) {}
                }
            }, delay);
        });
    }

    /* 暴露出来（同时供调试/测试） */
    window.simulateReply = smartSimulateReply;
    window.CXSmartReply = { simulateReply: smartSimulateReply, oneReply: oneReply, bestMatch: bestMatch };

    /* ---------------- 进场 2 秒后的主动消息 ---------------- */
    var PROACTIVE = {
        morning: ['早呀，今天也要顺顺利利的。', '醒来啦？昨晚睡得好吗？', '早，新的一天也要好好照顾自己。'],
        noon: ['中午啦，吃饭了吗？', '到午饭时间了，别饿着。', '记得好好吃午饭呀。'],
        afternoon: ['下午好呀，今天过得怎么样？', '下午了，要不要歇一会儿？', '在忙吗？记得喝口水。'],
        evening: ['你回来啦，今天累不累？', '晚上好呀，今天有发生什么好玩的事吗？', '忙完啦？来跟我说说话。'],
        night: ['还没睡呀？我陪你待一会儿。', '这么晚还没睡，别熬太久了。', '夜深了，我在这儿陪你。']
    };

    function pickProactiveText() {
        var h = new Date().getHours();
        var pool;
        if (h >= 5 && h < 11) pool = PROACTIVE.morning;
        else if (h >= 11 && h < 14) pool = PROACTIVE.noon;
        else if (h >= 14 && h < 18) pool = PROACTIVE.afternoon;
        else if (h >= 18 && h < 23) pool = PROACTIVE.evening;
        else pool = PROACTIVE.night;

        var last = '';
        try { last = localStorage.getItem('cx_proactive_last') || ''; } catch (e) {}
        var rest = pool.filter(function (t) { return t !== last; });
        if (!rest.length) rest = pool;
        var text = rest[Math.floor(Math.random() * rest.length)];
        try { localStorage.setItem('cx_proactive_last', text); } catch (e) {}
        return text;
    }

    var proactiveDone = false;

    function sendProactiveMessage() {
        try {
            if (typeof settings === 'undefined' || !settings) return;
            if (typeof addMessage !== 'function') return;
            var text = pickProactiveText();
            if (typeof window.cxApplyPersonaTone === 'function') {
                text = window.cxApplyPersonaTone(text);
            }
            addMessage({
                id: Date.now(),
                sender: settings.partnerName || '对方',
                text: text,
                timestamp: new Date(),
                status: 'received',
                favorited: false,
                note: null,
                type: 'normal'
            });
            if (typeof window._sendPartnerNotification === 'function') {
                window._sendPartnerNotification(settings.partnerName || '对方', text);
            }
            if (typeof playSound === 'function') playSound('message');
        } catch (e) { console.warn('[cx-proactive]', e); }
    }

    function scheduleProactive() {
        if (proactiveDone) return;
        var startedAt = Date.now();
        (function check() {
            if (proactiveDone) return;
            if (Date.now() - startedAt > 120000) return;
            var splash = document.getElementById('splash-declaration');
            var splashBlocking = !!(splash && splash.style.display !== 'none' && !splash.classList.contains('splash-fade-out'));
            var welcome = document.getElementById('welcome-animation');
            var welcomeBlocking = !!(welcome && welcome.style.display !== 'none' && !welcome.classList.contains('hidden'));
            var hasChat = document.getElementById('chat-container') && typeof messages !== 'undefined';
            if (splashBlocking || welcomeBlocking || !hasChat) {
                setTimeout(check, 350);
                return;
            }
            setTimeout(function () {
                if (proactiveDone) return;
                proactiveDone = true;
                sendProactiveMessage();
            }, 2000);
        })();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', scheduleProactive);
    } else {
        scheduleProactive();
    }
})(window);

/* ================================================================
 *  自定义人设（语气 / 称呼）
 * ---------------------------------------------------------------
 *  入口：设置页「人设」卡片 + 高级功能「自定义人设」
 *  预设：年上 / 年下 / 温柔 / 高冷 / 傲娇 / 阳光，也可写自定义描述
 *  生效：聊天回复、进场主动消息、朋友圈自动评论
 *  存储：settings.cxPersona（随设置一起保存，也会被全量备份带走）
 * ================================================================ */
(function (global) {
    'use strict';

    var PRESETS = [
        { id: 'none',      label: '默认', desc: '保持原本的语气' },
        { id: 'nianshang', label: '年上', desc: '成熟稳重，会照顾你、叫你小朋友' },
        { id: 'nianxia',   label: '年下', desc: '年轻粘人，爱叫你姐姐，语气活泼' },
        { id: 'wenrou',    label: '温柔', desc: '轻声细语，语气软软的' },
        { id: 'gaoleng',   label: '高冷', desc: '话少简短，不轻易表露情绪' },
        { id: 'aojiao',    label: '傲娇', desc: '嘴上不承认，其实很在意你' },
        { id: 'yangguang', label: '阳光', desc: '开朗积极，语气明亮' }
    ];

    function getSetting() {
        try {
            if (typeof settings !== 'undefined' && settings) {
                if (!settings.cxPersona) {
                    settings.cxPersona = { enabled: true, preset: 'none', custom: '' };
                }
                return settings.cxPersona;
            }
        } catch (e) {}
        return { enabled: true, preset: 'none', custom: '' };
    }

    function inferPreset(text) {
        if (/高冷|冷淡|寡言|少言|沉默/.test(text)) return 'gaoleng';
        if (/傲娇/.test(text)) return 'aojiao';
        if (/温柔|体贴|轻声/.test(text)) return 'wenrou';
        if (/年下|弟弟|奶狗|粘人|年轻/.test(text)) return 'nianxia';
        if (/年上|哥哥|成熟|稳重|大叔|宠/.test(text)) return 'nianshang';
        if (/阳光|开朗|活泼|元气/.test(text)) return 'yangguang';
        return 'none';
    }

    function current() {
        var p = getSetting();
        if (!p || p.enabled === false) return null;
        var preset = p.preset || 'none';
        var custom = String(p.custom || '').trim();
        if (preset === 'none' && custom) preset = inferPreset(custom);
        if (preset === 'none') return null;
        return { preset: preset, custom: custom };
    }

    function applyTone(text) {
        var p = current();
        var s = String(text == null ? '' : text);
        if (!p || !s) return s;
        try {
            if (p.preset === 'gaoleng') {
                s = s.replace(/[♡✦❤💗💕]/g, '').replace(/[～~]/g, '').replace(/！+/g, '。');
                // 只保留第一小句，话少
                var parts = s.split(/[，,。！？!?；;]/).map(function (x) { return x.trim(); }).filter(Boolean);
                if (parts.length) s = parts[0];
                s = s.replace(/(呀|呢|啦|哦|嘛)(?=[。！？!?]|$)/g, '');
                if (!/^嗯/.test(s) && Math.random() < 0.5) s = '嗯，' + s;
                if (!/[。！？!?]$/.test(s)) s += '。';
                return s;
            }
            if (p.preset === 'aojiao') {
                if (Math.random() < 0.45 && !/^哼/.test(s)) s = '哼，' + s;
                if (Math.random() < 0.3) s = s.replace(/[。]$/, '') + '……才不是特意关心你呢。';
                return s;
            }
            if (p.preset === 'wenrou') {
                s = s.replace(/！+/g, '～');
                if (Math.random() < 0.35) s = s.replace(/。$/, '呀。');
                if (Math.random() < 0.3) s = s.replace(/[。]$/, '') + ' ♡';
                return s;
            }
            if (p.preset === 'nianshang') {
                if (Math.random() < 0.55 && !/^(小朋友|乖)/.test(s)) s = '小朋友，' + s;
                else if (Math.random() < 0.35) s = s.replace(/[。]$/, '') + '，乖。';
                return s;
            }
            if (p.preset === 'nianxia') {
                if (Math.random() < 0.5 && !/^姐姐/.test(s)) s = '姐姐，' + s;
                s = s.replace(/。$/, '！');
                if (Math.random() < 0.25) s = s.replace(/[！!]$/, '～');
                return s;
            }
            if (p.preset === 'yangguang') {
                s = s.replace(/。$/, '！');
                if (Math.random() < 0.3) s += ' ☀️';
                return s;
            }
        } catch (e) {}
        return s;
    }

    /* ---------------- 界面 ---------------- */
    var initialized = false;
    var selected = 'none';

    function injectStyle() {
        if (document.getElementById('cx-persona-style')) return;
        var style = document.createElement('style');
        style.id = 'cx-persona-style';
        style.textContent = '' +
            '.cx-persona-wrap{padding:4px 2px 8px}' +
            '.cx-persona-tip{font-size:12px;color:var(--text-secondary);line-height:1.6;margin:0 0 10px}' +
            '.cx-persona-chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}' +
            '.cx-persona-chip{padding:8px 14px;border-radius:18px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12.5px;cursor:pointer;transition:.2s}' +
            '.cx-persona-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-persona-desc-line{font-size:11.5px;color:var(--text-secondary);margin:0 0 10px;min-height:16px}' +
            '.cx-persona-custom-label{font-size:12px;color:var(--text-secondary);margin-bottom:6px}' +
            '.cx-persona-custom{width:100%;box-sizing:border-box;border:1px solid var(--border-color);border-radius:12px;padding:10px;font-size:13px;background:var(--primary-bg);color:var(--text-primary);resize:vertical;font-family:var(--font-family);min-height:66px}' +
            '.cx-persona-enable{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-primary);margin-top:10px;cursor:pointer}' +
            '.cx-persona-enable input{width:16px;height:16px;accent-color:var(--accent-color)}';
        document.head.appendChild(style);
    }

    function renderChips() {
        var wrap = document.getElementById('cx-persona-chips');
        if (!wrap) return;
        wrap.innerHTML = '';
        PRESETS.forEach(function (p) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'cx-persona-chip' + (selected === p.id ? ' active' : '');
            b.textContent = p.label;
            b.setAttribute('data-id', p.id);
            b.addEventListener('click', function () {
                selected = p.id;
                renderChips();
            });
            wrap.appendChild(b);
        });
        var hit = PRESETS.filter(function (x) { return x.id === selected; })[0];
        var dl = document.getElementById('cx-persona-desc-line');
        if (dl && hit) dl.textContent = hit.desc;
    }

    function buildModal() {
        if (document.getElementById('cx-persona-modal')) return;
        var modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-persona-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-user-tag"></i><span>自定义人设</span></div>' +
            '  <div class="cx-persona-wrap">' +
            '    <p class="cx-persona-tip">选一种人设后，梦角的说话语气会跟着变；也可以自己描述。</p>' +
            '    <div class="cx-persona-chips" id="cx-persona-chips"></div>' +
            '    <div class="cx-persona-desc-line" id="cx-persona-desc-line"></div>' +
            '    <div class="cx-persona-custom-label">自定义描述（可选）</div>' +
            '    <textarea id="cx-persona-custom" class="cx-persona-custom" rows="3" maxlength="120" placeholder="例如：三十岁的哥哥，沉稳温柔，话不多，会叫我小朋友"></textarea>' +
            '    <label class="cx-persona-enable"><input type="checkbox" id="cx-persona-enabled"> 启用自定义人设</label>' +
            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-persona-cancel">关闭</button>' +
            '    <button class="modal-btn modal-btn-primary" id="cx-persona-save">保存</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        modal.querySelector('#cx-persona-cancel').addEventListener('click', close);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
        modal.querySelector('#cx-persona-save').addEventListener('click', savePersona);
    }

    function open() {
        if (!initialized) initPersona();
        var p = getSetting();
        selected = p.preset || 'none';
        var customEl = document.getElementById('cx-persona-custom');
        var enabledEl = document.getElementById('cx-persona-enabled');
        if (customEl) customEl.value = p.custom || '';
        if (enabledEl) enabledEl.checked = p.enabled !== false;
        renderChips();
        var modal = document.getElementById('cx-persona-modal');
        if (typeof showModal === 'function') showModal(modal);
        else modal.style.display = 'flex';
    }

    function close() {
        var modal = document.getElementById('cx-persona-modal');
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    function savePersona() {
        var customEl = document.getElementById('cx-persona-custom');
        var enabledEl = document.getElementById('cx-persona-enabled');
        var p = getSetting();
        p.preset = selected || 'none';
        p.custom = customEl ? customEl.value.trim() : '';
        p.enabled = enabledEl ? !!enabledEl.checked : true;
        if (p.preset === 'none' && !p.custom) p.enabled = false;
        try {
            if (typeof throttledSaveData === 'function') throttledSaveData();
            else if (typeof saveData === 'function') saveData();
        } catch (e) {}
        close();
        if (typeof showNotification === 'function') showNotification('人设已保存 ✦', 'success');
    }

    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('persona-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'persona-function';
            item.innerHTML = '<i class="fas fa-user-tag"></i><span>自定义人设</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('persona-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'persona-settings';
            card.innerHTML = '<i class="fas fa-user-tag"></i><span>人设</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
    }

    function initPersona() {
        if (initialized) return;
        injectStyle();
        buildModal();
        addMenuEntry();
        initialized = true;
    }

    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            if (document.getElementById('advanced-modal')) { clearInterval(timer); initPersona(); }
            else if (++tries > 60) clearInterval(timer);
        }, 100);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }

    /* 供其它模块调用 */
    global.cxApplyPersonaTone = applyTone;
    global.CXPersona = { open: open, close: close, tone: applyTone, current: current, presets: PRESETS };
})(window);

/* ================================================================
 *  自定义声线（梦角消息提示音 · 可调音色 / 音调 / 时长）
 * ---------------------------------------------------------------
 *  入口：设置页「声线」卡片 + 高级功能「自定义声线」
 *  原理：按滑杆参数现场合成一段 WAV（data URL），写入
 *        settings.partnerMessageCustomSoundUrl；站点原有 playSound
 *        检测到自定义 URL 后会直接用这个声音。
 *  存储：settings.cxVoice（参数）+ partnerMessageCustomSoundUrl（音频）
 * ================================================================ */
(function (global) {
    'use strict';

    var WAVES = {
        sine: function (p) { return Math.sin(p); },
        triangle: function (p) { return (2 / Math.PI) * Math.asin(Math.sin(p)); },
        sawtooth: function (p) { return ((p / Math.PI) % 2 + 2) % 2 - 1; },
        square: function (p) { return Math.sin(p) >= 0 ? 1 : -1; }
    };

    var TONES = [
        { id: 'soft',     label: '柔和', wave1: 'sine',     wave2: 'triangle', freq: 480, dur: 0.20, up: 1.04, down: 0.80 },
        { id: 'clear',    label: '清脆', wave1: 'triangle', wave2: 'sine',     freq: 640, dur: 0.15, up: 1.08, down: 0.86 },
        { id: 'warm',     label: '温暖', wave1: 'triangle', wave2: 'triangle', freq: 420, dur: 0.22, up: 1.02, down: 0.84 },
        { id: 'low',      label: '低沉', wave1: 'sawtooth', wave2: 'triangle', freq: 320, dur: 0.24, up: 0.98, down: 0.72 },
        { id: 'ethereal', label: '空灵', wave1: 'sine',     wave2: 'sine',     freq: 700, dur: 0.28, up: 1.12, down: 0.90 },
        { id: 'playful',  label: '俏皮', wave1: 'square',   wave2: 'triangle', freq: 560, dur: 0.13, up: 1.15, down: 0.95 }
    ];

    function presetById(id) {
        for (var i = 0; i < TONES.length; i++) if (TONES[i].id === id) return TONES[i];
        return TONES[0];
    }

    /* 合成 WAV 并转 data URL */
    function synthWav(opts) {
        var sr = 11025;
        var dur = Math.max(0.08, Math.min(0.6, Number(opts.dur) || 0.2));
        var f = Math.max(150, Math.min(1100, Number(opts.freq) || 460));
        var up = opts.up || 1.04, down = opts.down || 0.8;
        var w1 = WAVES[opts.wave1] || WAVES.sine;
        var w2 = WAVES[opts.wave2] || WAVES.triangle;
        var n = Math.max(1, Math.floor(sr * dur));
        var buf = new ArrayBuffer(44 + n * 2);
        var view = new DataView(buf);
        function ws(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); }
        ws(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); ws(8, 'WAVE');
        ws(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
        view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true);
        view.setUint16(32, 2, true); view.setUint16(34, 16, true);
        ws(36, 'data'); view.setUint32(40, n * 2, true);
        var p1 = 0, p2 = 0, attack = 0.012;
        for (var i = 0; i < n; i++) {
            var t = i / sr;
            var ratio = t < 0.04
                ? 1 + (up - 1) * (t / 0.04)
                : up * Math.pow(down / up, Math.max(0, Math.min(1, (t - 0.04) / Math.max(0.001, dur - 0.04))));
            var fr = f * ratio;
            p1 += 2 * Math.PI * fr / sr;
            p2 += 2 * Math.PI * fr * 2 / sr;
            var s = 0.62 * w1(p1) + 0.38 * w2(p2);
            var env = t < attack ? (t / attack) : Math.pow(0.0001, (t - attack) / Math.max(0.001, dur - attack));
            s *= env * 0.85;
            var v = Math.max(-1, Math.min(1, s));
            view.setInt16(44 + i * 2, Math.round(v * 32767), true);
        }
        var bytes = new Uint8Array(buf), bin = '';
        for (var j = 0; j < bytes.length; j++) bin += String.fromCharCode(bytes[j]);
        return 'data:audio/wav;base64,' + btoa(bin);
    }

    function ensureVoice() {
        try {
            if (typeof settings !== 'undefined' && settings) {
                if (!settings.cxVoice) settings.cxVoice = { enabled: false, tone: 'soft', freq: 480, dur: 0.2 };
                return settings.cxVoice;
            }
        } catch (e) {}
        return { enabled: false, tone: 'soft', freq: 480, dur: 0.2 };
    }

    var state = { tone: 'soft', freq: 480, dur: 0.2 };
    var initialized = false;

    function injectStyle() {
        if (document.getElementById('cx-voice-style')) return;
        var style = document.createElement('style');
        style.id = 'cx-voice-style';
        style.textContent = '' +
            '.cx-voice-wrap{padding:4px 2px 8px}' +
            '.cx-voice-tip{font-size:12px;color:var(--text-secondary);line-height:1.6;margin:0 0 10px}' +
            '.cx-voice-chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}' +
            '.cx-voice-chip{padding:8px 14px;border-radius:18px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12.5px;cursor:pointer;transition:.2s}' +
            '.cx-voice-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
            '.cx-voice-row{display:flex;align-items:center;gap:10px;margin-bottom:10px}' +
            '.cx-voice-row label{font-size:12.5px;color:var(--text-primary);width:44px;flex-shrink:0}' +
            '.cx-voice-row input[type=range]{flex:1;accent-color:var(--accent-color)}' +
            '.cx-voice-val{font-size:11.5px;color:var(--text-secondary);width:56px;text-align:right;flex-shrink:0}' +
            '.cx-voice-actions{display:flex;gap:8px;margin-top:6px}' +
            '.cx-voice-note{font-size:11.5px;color:var(--text-secondary);line-height:1.5;margin:8px 0 0}' +
            '.cx-voice-try{flex:1;padding:9px 12px;border-radius:12px;border:1px solid var(--accent-color);background:transparent;color:var(--accent-color);font-size:12.5px;cursor:pointer}' +
            '.cx-voice-reset{flex:1;padding:9px 12px;border-radius:12px;border:1px solid var(--border-color);background:transparent;color:var(--text-secondary);font-size:12.5px;cursor:pointer}';
        document.head.appendChild(style);
    }

    function renderChips() {
        var wrap = document.getElementById('cx-voice-chips');
        if (!wrap) return;
        wrap.innerHTML = '';
        TONES.forEach(function (t) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'cx-voice-chip' + (state.tone === t.id ? ' active' : '');
            b.textContent = t.label;
            b.addEventListener('click', function () {
                state.tone = t.id;
                state.freq = t.freq;
                state.dur = t.dur;
                renderChips();
                syncSliders();
            });
            wrap.appendChild(b);
        });
    }

    function syncSliders() {
        var fEl = document.getElementById('cx-voice-freq');
        var dEl = document.getElementById('cx-voice-dur');
        var fVal = document.getElementById('cx-voice-freq-val');
        var dVal = document.getElementById('cx-voice-dur-val');
        if (fEl) fEl.value = state.freq;
        if (dEl) dEl.value = state.dur;
        if (fVal) fVal.textContent = Math.round(state.freq) + ' Hz';
        if (dVal) dVal.textContent = Number(state.dur).toFixed(2) + ' s';
    }

    function buildModal() {
        if (document.getElementById('cx-voice-modal')) return;
        var modal = document.createElement('div');
        modal.className = 'modal';
        modal.id = 'cx-voice-modal';
        modal.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-music"></i><span>自定义声线</span></div>' +
            '  <div class="cx-voice-wrap">' +
            '    <p class="cx-voice-tip">调一调梦角发消息时的提示音，让它更符合你喜欢的音色。</p>' +
            '    <div class="cx-voice-chips" id="cx-voice-chips"></div>' +
            '    <div class="cx-voice-row"><label>音调</label><input type="range" id="cx-voice-freq" min="220" max="900" step="10"><span class="cx-voice-val" id="cx-voice-freq-val"></span></div>' +
            '    <div class="cx-voice-row"><label>时长</label><input type="range" id="cx-voice-dur" min="0.1" max="0.45" step="0.01"><span class="cx-voice-val" id="cx-voice-dur-val"></span></div>' +
            '    <div class="cx-voice-actions">' +
            '      <button type="button" class="cx-voice-try" id="cx-voice-preview"><i class="fas fa-play"></i> 试听</button>' +
            '      <button type="button" class="cx-voice-reset" id="cx-voice-reset">恢复默认音效</button>' +
            '    </div>' +
            '    <p class="cx-voice-note">保存后，梦角发消息的提示音就换成这个声音；总音量在「设置 → 音效」里调。</p>' +
            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button class="modal-btn modal-btn-secondary" id="cx-voice-cancel">关闭</button>' +
            '    <button class="modal-btn modal-btn-primary" id="cx-voice-save">保存</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(modal);

        var fEl = modal.querySelector('#cx-voice-freq');
        var dEl = modal.querySelector('#cx-voice-dur');
        fEl.addEventListener('input', function () {
            state.freq = Number(fEl.value) || 460;
            syncSliders();
        });
        dEl.addEventListener('input', function () {
            state.dur = Number(dEl.value) || 0.2;
            syncSliders();
        });
        modal.querySelector('#cx-voice-preview').addEventListener('click', preview);
        modal.querySelector('#cx-voice-reset').addEventListener('click', resetVoice);
        modal.querySelector('#cx-voice-cancel').addEventListener('click', close);
        modal.querySelector('#cx-voice-save').addEventListener('click', saveVoice);
        modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    }

    function currentOpts() {
        var t = presetById(state.tone);
        return { wave1: t.wave1, wave2: t.wave2, freq: state.freq, dur: state.dur, up: t.up, down: t.down };
    }

    function preview() {
        try {
            var url = synthWav(currentOpts());
            var a = new Audio(url);
            var vol = (typeof settings !== 'undefined' && settings && settings.soundVolume) ? settings.soundVolume : 0.4;
            a.volume = Math.min(1, Math.max(0.1, vol * 2.5));
            a.play().catch(function () {});
        } catch (e) { console.warn('[cx-voice] 试听失败:', e); }
    }

    function open() {
        if (!initialized) initVoice();
        var p = ensureVoice();
        state.tone = p.tone || 'soft';
        state.freq = Number(p.freq) || presetById(state.tone).freq;
        state.dur = Number(p.dur) || presetById(state.tone).dur;
        renderChips();
        syncSliders();
        var modal = document.getElementById('cx-voice-modal');
        if (typeof showModal === 'function') showModal(modal);
        else modal.style.display = 'flex';
    }

    function close() {
        var modal = document.getElementById('cx-voice-modal');
        if (typeof hideModal === 'function') hideModal(modal);
        else modal.style.display = 'none';
    }

    function saveVoice() {
        try {
            var p = ensureVoice();
            var url = synthWav(currentOpts());
            p.enabled = true;
            p.tone = state.tone;
            p.freq = state.freq;
            p.dur = state.dur;
            if (typeof settings !== 'undefined' && settings) {
                settings.partnerMessageCustomSoundUrl = url;
                if (settings.partnerMessageSoundPreset === 'mute' || settings.partnerMessageSoundPreset === 'kakaotalk') {
                    settings.partnerMessageSoundPreset = 'tone_default';
                }
                settings.cxVoice = p;
                if (settings.soundEnabled === false) {
                    if (typeof showNotification === 'function') showNotification('声线已保存；不过声音总开关目前是关的，记得去「设置 → 音效」打开', 'warning', 4000);
                } else if (typeof showNotification === 'function') {
                    showNotification('声线已保存 ✦ 让梦角发条消息听听看', 'success');
                }
            }
            if (typeof throttledSaveData === 'function') throttledSaveData();
        } catch (e) { console.warn('[cx-voice] 保存失败:', e); }
        close();
    }

    function resetVoice() {
        try {
            if (typeof settings !== 'undefined' && settings) {
                settings.partnerMessageCustomSoundUrl = '';
                if (settings.cxVoice) settings.cxVoice.enabled = false;
            }
            if (typeof throttledSaveData === 'function') throttledSaveData();
            if (typeof showNotification === 'function') showNotification('已恢复默认提示音', 'info');
        } catch (e) {}
        close();
    }

    function addMenuEntry() {
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('voice-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'voice-function';
            item.innerHTML = '<i class="fas fa-music"></i><span>自定义声线</span>';
            item.addEventListener('click', function () { open(); });
            list.appendChild(item);
        }
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('voice-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'voice-settings';
            card.innerHTML = '<i class="fas fa-music"></i><span>声线</span>';
            card.addEventListener('click', function () { open(); });
            grid.appendChild(card);
        }
    }

    function initVoice() {
        if (initialized) return;
        injectStyle();
        buildModal();
        addMenuEntry();
        initialized = true;
    }

    function bootstrap() {
        var tries = 0;
        var timer = setInterval(function () {
            if (document.getElementById('advanced-modal')) { clearInterval(timer); initVoice(); }
            else if (++tries > 60) clearInterval(timer);
        }, 100);
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }

    global.cxSynthVoiceWav = synthWav;
    global.CXVoice = { open: open, close: close, synth: synthWav, tones: TONES };

    /* ================= 语音朗读（把梦角的话念出来） ================= */
    (function () {
        var SP_PRESETS = [
            { id: 'default', label: '默认', rate: 1.0, pitch: 1.0 },
            { id: 'gentle', label: '温柔', rate: 0.86, pitch: 1.12 },
            { id: 'calm', label: '沉稳', rate: 0.82, pitch: 0.82 },
            { id: 'lively', label: '活泼', rate: 1.12, pitch: 1.26 }
        ];
        var SP_DEFAULT = { enabled: false, voiceURI: '', rate: 1.0, pitch: 1.0, volume: 0.9 };
        var spState = { enabled: false, voiceURI: '', rate: 1.0, pitch: 1.0, volume: 0.9 };
        var spVoices = [];
        var spInited = false;
        var spSeen = {};
        var spQueue = [];
        var spBusy = false;
        var spObsTimer = null;
        var spFinTimer = null;
        var spObserver = null;
        var spVoiceHooked = false;

        function spSupported() {
            return typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';
        }

        function spCfg() {
            try {
                if (typeof settings !== 'undefined' && settings) {
                    if (!settings.cxSpeech) settings.cxSpeech = Object.assign({}, SP_DEFAULT);
                    return settings.cxSpeech;
                }
            } catch (e) {}
            return SP_DEFAULT;
        }

        function spClamp(v, min, max, def) {
            v = Number(v);
            if (!isFinite(v)) v = def;
            return Math.max(min, Math.min(max, v));
        }

        function spNotify(msg, type) {
            if (typeof showNotification === 'function') showNotification(msg, type || 'info');
        }

        function spLoadVoices() {
            if (!spSupported()) { spVoices = []; return; }
            try { spVoices = (window.speechSynthesis.getVoices() || []).slice(); } catch (e) { spVoices = []; }
            spVoices.sort(function (a, b) {
                var az = /^zh/i.test(a.lang || '') ? 0 : 1;
                var bz = /^zh/i.test(b.lang || '') ? 0 : 1;
                if (az !== bz) return az - bz;
                return String(a.name || '').localeCompare(String(b.name || ''));
            });
        }

        function spPickVoice(uri) {
            if (!spVoices.length) return null;
            if (uri) {
                for (var i = 0; i < spVoices.length; i++) {
                    if ((spVoices[i].voiceURI || spVoices[i].name) === uri) return spVoices[i];
                }
            }
            // 未指定时，优先挑一个中文语音
            for (var j = 0; j < spVoices.length; j++) {
                if (/^zh/i.test(spVoices[j].lang || '')) return spVoices[j];
            }
            return null;
        }

        function spMakeUtterance(text, cfg) {
            var u = new window.SpeechSynthesisUtterance(text);
            u.lang = 'zh-CN';
            u.rate = spClamp(cfg.rate, 0.5, 2, 1);
            u.pitch = spClamp(cfg.pitch, 0.5, 2, 1);
            u.volume = spClamp(cfg.volume, 0, 1, 0.9);
            var v = spPickVoice(cfg.voiceURI || '');
            if (v) {
                u.voice = v;
                if (v.lang) u.lang = v.lang;
            }
            return u;
        }

        function spCleanText(t) {
            t = String(t || '');
            t = t.replace(/<br\s*\/?>/gi, '\n');
            t = t.replace(/\[(图片|表情|语音|动画表情)\]/g, '');
            t = t.replace(/https?:\/\/\S+/g, '链接');
            t = t.replace(/[*_`#>~]/g, '');
            t = t.replace(/\s+/g, ' ').trim();
            if (t.length > 300) t = t.slice(0, 300) + '……';
            return t;
        }

        /* --------- 朗读队列 --------- */
        function spPump() {
            if (!spSupported() || spBusy || !spQueue.length) return;
            var cfg = spCfg();
            if (!cfg.enabled) { spQueue = []; return; }
            var text = spQueue.shift();
            if (!text) { spPump(); return; }
            spBusy = true;
            try {
                var u = spMakeUtterance(text, cfg);
                var finish = function () {
                    if (spFinTimer) { clearTimeout(spFinTimer); spFinTimer = null; }
                    if (!spBusy) return;
                    spBusy = false;
                    setTimeout(spPump, 80);
                };
                u.onend = finish;
                u.onerror = finish;
                if (spFinTimer) clearTimeout(spFinTimer);
                spFinTimer = setTimeout(finish, Math.max(5000, text.length * 320) + 3000);
                window.speechSynthesis.speak(u);
            } catch (e) {
                spBusy = false;
            }
        }

        function spStopAll() {
            spQueue = [];
            spBusy = false;
            if (spFinTimer) { clearTimeout(spFinTimer); spFinTimer = null; }
            try { if (spSupported()) window.speechSynthesis.cancel(); } catch (e) {}
        }

        /* --------- 监听新消息 --------- */
        function spMarkAllSeen() {
            try {
                if (typeof messages !== 'undefined' && messages) {
                    for (var i = 0; i < messages.length; i++) {
                        if (messages[i] && messages[i].id != null) spSeen[String(messages[i].id)] = 1;
                    }
                }
            } catch (e) {}
            var container = document.getElementById('chat-container');
            if (container) {
                var nodes = container.querySelectorAll('.message-wrapper[data-id]');
                for (var j = 0; j < nodes.length; j++) spSeen[String(nodes[j].getAttribute('data-id'))] = 1;
            }
        }

        function spEnqueueNew() {
            var cfg = spCfg();
            if (!cfg.enabled) return;
            var container = document.getElementById('chat-container');
            if (!container) return;
            var nodes = container.querySelectorAll('.message-wrapper.received[data-id]');
            if (!nodes.length) return;
            var arr = (typeof messages !== 'undefined' && messages) ? messages : [];
            var fresh = [];
            for (var i = 0; i < nodes.length; i++) {
                var id = nodes[i].getAttribute('data-id') || '';
                if (!id || spSeen[id]) continue;
                spSeen[id] = 1;
                fresh.push(id);
            }
            if (!fresh.length) return;
            var now = Date.now();
            for (var j = 0; j < fresh.length; j++) {
                var mid = fresh[j], text = '', ts = 0;
                for (var k = arr.length - 1; k >= 0; k--) {
                    if (String(arr[k].id) === String(mid)) {
                        var m = arr[k];
                        if (m.sender === 'user' || m.type === 'system' || m.type === 'call') { text = ''; break; }
                        text = m.text || '';
                        ts = m.timestamp ? new Date(m.timestamp).getTime() : 0;
                        break;
                    }
                }
                if (!text) {
                    try {
                        var el = container.querySelector('.message-wrapper.received[data-id="' + String(mid).replace(/"/g, '\\"') + '"] .message-received');
                        if (el) text = el.textContent || '';
                    } catch (e) {}
                }
                if (!text) continue;
                // 太旧的历史消息不念，避免刷新页面把历史全读一遍
                if (ts && (now - ts) > 120000) continue;
                var clean = spCleanText(text);
                if (clean) spQueue.push(clean);
            }
            spPump();
        }

        function spStartObserver() {
            if (spObserver) return true;
            var container = document.getElementById('chat-container');
            if (!container) return false;
            spMarkAllSeen();
            spObserver = new MutationObserver(function () {
                if (spObsTimer) clearTimeout(spObsTimer);
                spObsTimer = setTimeout(spEnqueueNew, 260);
            });
            spObserver.observe(container, { childList: true, subtree: true });
            return true;
        }

        /* --------- 界面 --------- */
        function spInjectStyle() {
            if (document.getElementById('cx-sp-style')) return;
            var style = document.createElement('style');
            style.id = 'cx-sp-style';
            style.textContent = '' +
                '.cx-sp-wrap{padding:4px 2px 8px}' +
                '.cx-sp-tip{font-size:12px;color:var(--text-secondary);line-height:1.6;margin:0 0 10px}' +
                '.cx-sp-toggle{display:flex;align-items:center;justify-content:space-between;width:100%;padding:11px 14px;border-radius:12px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-primary);font-size:13px;cursor:pointer;margin-bottom:12px;font-family:inherit}' +
                '.cx-sp-switch{width:42px;height:23px;border-radius:23px;background:var(--border-color);position:relative;transition:background .25s;flex-shrink:0}' +
                '.cx-sp-switch i{position:absolute;width:17px;height:17px;border-radius:50%;background:#fff;top:3px;left:3px;transition:left .25s;box-shadow:0 1px 2px rgba(0,0,0,.25)}' +
                '.cx-sp-toggle.on .cx-sp-switch{background:var(--accent-color)}' +
                '.cx-sp-toggle.on .cx-sp-switch i{left:22px}' +
                '.cx-sp-row{display:flex;align-items:center;gap:10px;margin-bottom:10px}' +
                '.cx-sp-row label{font-size:12.5px;color:var(--text-primary);width:44px;flex-shrink:0}' +
                '.cx-sp-row input[type=range]{flex:1;accent-color:var(--accent-color)}' +
                '.cx-sp-row select{flex:1;min-width:0;padding:7px 10px;border:1px solid var(--border-color);border-radius:8px;font-size:12px;background:var(--primary-bg);color:var(--text-primary);outline:none;font-family:var(--font-family)}' +
                '.cx-sp-val{font-size:11.5px;color:var(--text-secondary);width:46px;text-align:right;flex-shrink:0}' +
                '.cx-sp-chips{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0 12px}' +
                '.cx-sp-chip{padding:7px 13px;border-radius:16px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer;transition:.2s;font-family:inherit}' +
                '.cx-sp-chip.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
                '.cx-sp-actions{display:flex;gap:8px;margin-top:4px}' +
                '.cx-sp-try{flex:1;padding:9px 12px;border-radius:12px;border:1px solid var(--accent-color);background:transparent;color:var(--accent-color);font-size:12.5px;cursor:pointer}' +
                '.cx-sp-stop{flex:1;padding:9px 12px;border-radius:12px;border:1px solid var(--border-color);background:transparent;color:var(--text-secondary);font-size:12.5px;cursor:pointer}' +
                '.cx-sp-note{font-size:11.5px;color:var(--text-secondary);line-height:1.55;margin:9px 0 0}';
            document.head.appendChild(style);
        }

        function spFillVoiceSelect() {
            var sel = document.getElementById('cx-sp-voice');
            if (!sel) return;
            var cur = spState.voiceURI || '';
            sel.innerHTML = '';
            var auto = document.createElement('option');
            auto.value = '';
            auto.textContent = '自动（系统默认中文语音）';
            sel.appendChild(auto);
            var hasCur = false;
            for (var i = 0; i < spVoices.length; i++) {
                var v = spVoices[i];
                var o = document.createElement('option');
                o.value = v.voiceURI || v.name;
                var tag = /^zh/i.test(v.lang || '') ? '中文 · ' : '';
                o.textContent = tag + (v.name || v.voiceURI) + ' (' + (v.lang || '?') + ')';
                if (o.value === cur) hasCur = true;
                sel.appendChild(o);
            }
            sel.value = hasCur ? cur : '';
        }

        function spSyncUI() {
            var tgl = document.getElementById('cx-sp-toggle');
            if (tgl) tgl.classList.toggle('on', !!spState.enabled);
            var rEl = document.getElementById('cx-sp-rate');
            var pEl = document.getElementById('cx-sp-pitch');
            var vEl = document.getElementById('cx-sp-vol');
            var rVal = document.getElementById('cx-sp-rate-val');
            var pVal = document.getElementById('cx-sp-pitch-val');
            var vVal = document.getElementById('cx-sp-vol-val');
            if (rEl) rEl.value = spState.rate;
            if (pEl) pEl.value = spState.pitch;
            if (vEl) vEl.value = spState.volume;
            if (rVal) rVal.textContent = Number(spState.rate).toFixed(2) + 'x';
            if (pVal) pVal.textContent = Number(spState.pitch).toFixed(2);
            if (vVal) vVal.textContent = Math.round(Number(spState.volume) * 100) + '%';
            var chips = document.querySelectorAll('#cx-sp-chips .cx-sp-chip');
            for (var i = 0; i < chips.length; i++) {
                var pid = chips[i].getAttribute('data-pid');
                var pre = null;
                for (var j = 0; j < SP_PRESETS.length; j++) if (SP_PRESETS[j].id === pid) pre = SP_PRESETS[j];
                var on = pre && Math.abs(Number(spState.rate) - pre.rate) < 0.001 && Math.abs(Number(spState.pitch) - pre.pitch) < 0.001;
                chips[i].classList.toggle('active', !!on);
            }
        }

        function spBuildModal() {
            if (document.getElementById('cx-sp-modal')) return;
            var modal = document.createElement('div');
            modal.className = 'modal';
            modal.id = 'cx-sp-modal';
            modal.innerHTML = '' +
                '<div class="modal-content">' +
                '  <div class="modal-title"><i class="fas fa-volume-up"></i><span>语音朗读</span></div>' +
                '  <div class="cx-sp-wrap">' +
                '    <p class="cx-sp-tip">开启后，梦角在聊天里发来的消息会用语音念出来。挑一个喜欢的声音，再调调语速和音调。</p>' +
                '    <button type="button" class="cx-sp-toggle" id="cx-sp-toggle"><span>自动朗读梦角的消息</span><span class="cx-sp-switch"><i></i></span></button>' +
                '    <div class="cx-sp-row"><label>声音</label><select id="cx-sp-voice"></select></div>' +
                '    <div class="cx-sp-row"><label>语速</label><input type="range" id="cx-sp-rate" min="0.6" max="1.6" step="0.05"><span class="cx-sp-val" id="cx-sp-rate-val"></span></div>' +
                '    <div class="cx-sp-row"><label>音调</label><input type="range" id="cx-sp-pitch" min="0.6" max="1.6" step="0.05"><span class="cx-sp-val" id="cx-sp-pitch-val"></span></div>' +
                '    <div class="cx-sp-row"><label>音量</label><input type="range" id="cx-sp-vol" min="0.1" max="1" step="0.05"><span class="cx-sp-val" id="cx-sp-vol-val"></span></div>' +
                '    <div class="cx-sp-chips" id="cx-sp-chips"></div>' +
                '    <div class="cx-sp-actions">' +
                '      <button type="button" class="cx-sp-try" id="cx-sp-preview"><i class="fas fa-play"></i> 试听</button>' +
                '      <button type="button" class="cx-sp-stop" id="cx-sp-stop">停止</button>' +
                '    </div>' +
                '    <p class="cx-sp-note" id="cx-sp-note"></p>' +
                '  </div>' +
                '  <div class="modal-buttons">' +
                '    <button class="modal-btn modal-btn-secondary" id="cx-sp-cancel">关闭</button>' +
                '    <button class="modal-btn modal-btn-primary" id="cx-sp-save">保存</button>' +
                '  </div>' +
                '</div>';
            document.body.appendChild(modal);

            var chipWrap = modal.querySelector('#cx-sp-chips');
            SP_PRESETS.forEach(function (p) {
                var b = document.createElement('button');
                b.type = 'button';
                b.className = 'cx-sp-chip';
                b.setAttribute('data-pid', p.id);
                b.textContent = p.label;
                b.addEventListener('click', function () {
                    spState.rate = p.rate;
                    spState.pitch = p.pitch;
                    spSyncUI();
                });
                chipWrap.appendChild(b);
            });

            modal.querySelector('#cx-sp-toggle').addEventListener('click', function () {
                spState.enabled = !spState.enabled;
                spSyncUI();
            });
            modal.querySelector('#cx-sp-voice').addEventListener('change', function (e) {
                spState.voiceURI = e.target.value || '';
            });
            modal.querySelector('#cx-sp-rate').addEventListener('input', function (e) {
                spState.rate = spClamp(e.target.value, 0.6, 1.6, 1);
                spSyncUI();
            });
            modal.querySelector('#cx-sp-pitch').addEventListener('input', function (e) {
                spState.pitch = spClamp(e.target.value, 0.6, 1.6, 1);
                spSyncUI();
            });
            modal.querySelector('#cx-sp-vol').addEventListener('input', function (e) {
                spState.volume = spClamp(e.target.value, 0.1, 1, 0.9);
                spSyncUI();
            });
            modal.querySelector('#cx-sp-preview').addEventListener('click', spPreview);
            modal.querySelector('#cx-sp-stop').addEventListener('click', spStopAll);
            modal.querySelector('#cx-sp-cancel').addEventListener('click', function () {
                spStopAll();
                spClose();
            });
            modal.querySelector('#cx-sp-save').addEventListener('click', spSave);
            modal.addEventListener('click', function (e) { if (e.target === modal) { spStopAll(); spClose(); } });
        }

        function spPreview() {
            if (!spSupported()) { spNotify('当前浏览器不支持语音朗读', 'warning'); return; }
            spStopAll();
            try {
                var u = spMakeUtterance('今天辛苦了，早点休息吧。我一直都在。', spState);
                window.speechSynthesis.speak(u);
            } catch (e) { console.warn('[cx-speech] 试听失败:', e); }
        }

        function spOpen() {
            spInit();
            var cfg = spCfg();
            spState.enabled = !!cfg.enabled;
            spState.voiceURI = cfg.voiceURI || '';
            spState.rate = spClamp(cfg.rate, 0.6, 1.6, 1);
            spState.pitch = spClamp(cfg.pitch, 0.6, 1.6, 1);
            spState.volume = spClamp(cfg.volume, 0.1, 1, 0.9);
            spLoadVoices();
            spFillVoiceSelect();
            spSyncUI();
            var note = document.getElementById('cx-sp-note');
            if (note) {
                if (!spSupported()) note.textContent = '当前浏览器不支持语音合成（iOS 的 Safari、安卓的 Chrome 支持），可以换个浏览器再试。';
                else note.textContent = '小提示：iPhone 第一次用，请先点一下「试听」解锁声音；之后梦角发来新消息就会自动念出来。';
            }
            var modal = document.getElementById('cx-sp-modal');
            if (typeof showModal === 'function') showModal(modal);
            else modal.style.display = 'flex';
        }

        function spClose() {
            var modal = document.getElementById('cx-sp-modal');
            if (!modal) return;
            if (typeof hideModal === 'function') hideModal(modal);
            else modal.style.display = 'none';
        }

        function spSave() {
            try {
                var cfg = spCfg();
                cfg.enabled = !!spState.enabled;
                cfg.voiceURI = spState.voiceURI || '';
                cfg.rate = spClamp(spState.rate, 0.6, 1.6, 1);
                cfg.pitch = spClamp(spState.pitch, 0.6, 1.6, 1);
                cfg.volume = spClamp(spState.volume, 0.1, 1, 0.9);
                if (typeof throttledSaveData === 'function') throttledSaveData();
                if (cfg.enabled) {
                    if (!spSupported()) {
                        spNotify('当前浏览器不支持语音朗读', 'warning');
                    } else {
                        spStopAll();
                        try {
                            // 点击保存本身就是一次用户手势，正好用来解锁 iOS 的语音通道
                            var u = spMakeUtterance('朗读已开启，以后梦角的话我会念给你听。', cfg);
                            window.speechSynthesis.speak(u);
                        } catch (e) {}
                        spNotify('语音朗读已开启 ✦', 'success');
                    }
                } else {
                    spStopAll();
                    spNotify('语音朗读已关闭', 'info');
                }
            } catch (e) { console.warn('[cx-speech] 保存失败:', e); }
            spClose();
        }

        function spAddMenuEntry() {
            var list = document.querySelector('#advanced-modal .settings-item-list');
            if (list && !document.getElementById('speech-function')) {
                var item = document.createElement('div');
                item.className = 'settings-item';
                item.id = 'speech-function';
                item.innerHTML = '<i class="fas fa-volume-up"></i><span>语音朗读</span>';
                item.addEventListener('click', spOpen);
                list.appendChild(item);
            }
            var grid = document.querySelector('#settings-modal .settings-grid');
            if (grid && !document.getElementById('speech-settings')) {
                var card = document.createElement('div');
                card.className = 'settings-card';
                card.id = 'speech-settings';
                card.innerHTML = '<i class="fas fa-volume-up"></i><span>朗读</span>';
                card.addEventListener('click', spOpen);
                grid.appendChild(card);
            }
        }

        function spInit() {
            if (spInited) return;
            spInited = true;
            spInjectStyle();
            spBuildModal();
            spAddMenuEntry();
            spLoadVoices();
            if (!spVoiceHooked && spSupported()) {
                spVoiceHooked = true;
                try {
                    window.speechSynthesis.onvoiceschanged = function () {
                        spLoadVoices();
                        if (document.getElementById('cx-sp-modal') && document.getElementById('cx-sp-modal').style.display !== 'none') {
                            spFillVoiceSelect();
                        }
                    };
                } catch (e) {}
            }
            // 等聊天容器出现后开始监听新消息
            if (!spStartObserver()) {
                var tries = 0;
                var t = setInterval(function () {
                    if (spStartObserver() || ++tries > 100) clearInterval(t);
                }, 300);
            }
        }

        function spBootstrap() {
            var tries = 0;
            var timer = setInterval(function () {
                if (document.getElementById('advanced-modal')) { clearInterval(timer); spInit(); }
                else if (++tries > 100) clearInterval(timer);
            }, 100);
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', spBootstrap);
        } else {
            spBootstrap();
        }

        global.CXSpeech = {
            open: spOpen, close: spClose, supported: spSupported,
            stop: spStopAll, _enqueueCheck: spEnqueueNew, _pump: spPump
        };
    })();
})(window);
