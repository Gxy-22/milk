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
    var MAX_VIDEOS = 3;
    var MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 视频较大，放宽到 20MB；仍存本地、随备份走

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
            if (author === 'me') return (typeof settings !== 'undefined' && settings.myName) || '我';
            return (typeof settings !== 'undefined' && settings.partnerName) || '梦角';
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

    /* ---- 朋友圈卡片颜色：我 / 梦角各一个，可自定义；存 localStorage，随备份走 ---- */
    var COLOR_ME_KEY = 'cx_moment_color_me';
    var COLOR_PARTNER_KEY = 'cx_moment_color_partner';
    function lsColorGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsColorSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function lsColorDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
    function momentColor(author) {
        return String(lsColorGet(author === 'me' ? COLOR_ME_KEY : COLOR_PARTNER_KEY, '') || '').trim();
    }
    function hexIsDark(hex) {
        var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
        if (!m) return false;
        var h = m[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
        return (0.299 * r + 0.587 * g + 0.114 * b) < 150;
    }
    // 根据作者取色，返回可直接写进 style 的字符串；深色底自动切换浅色文字
    function postStyleFor(author) {
        var bg = momentColor(author);
        if (!bg) return '';
        var s = 'background:' + bg + ';';
        if (hexIsDark(bg)) {
            s += 'color:#fff;--text-primary:#fff;--text-secondary:rgba(255,255,255,.78);' +
                 '--border-color:rgba(255,255,255,.28);--secondary-bg:rgba(0,0,0,.12);';
        }
        return s;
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
        // 情感表达：需带宾语“你/我”才判定为表白，避免把“过成自己喜欢的样子”误判成“喜欢你”
        { re: /(想你|好想你|想念你|喜欢你|好喜欢你|我爱你|好爱你|想我了|很想你|在想你|想和你)/, replies: [
            '我也想你 ♡', '我也是，一直都喜欢你', '被你这么一说，心里暖暖的', '嗯，我也是呢'
        ] },
        // 认同 / 生活感悟类：如“把日子过成自己喜欢的样子，就够了”
        { re: /(说得对|说的对|没错|确实|就是这样|深有体会|同感|过成自己|喜欢的样子|喜欢就好|知足|顺其自然|好好生活|想开了|嗯嗯|对呀|对啊)/, replies: [
            '对呀，按自己喜欢的方式过就好 ♡',
            '嗯嗯，你说得对，我记住啦',
            '是吧，我也是这么想的 ✦',
            '说得真好，我们一起这样过 ✦'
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

    /* ---- 意图分类回复引擎：按评论真实意图回应，绝不用“我也是这么想的”这类万能附和 ---- */
    function compactText(s) {
        return String(s || '').trim()
            .replace(/^(?:嘿嘿嘿|嘿嘿|哈哈哈|哈哈|呵呵|嘻嘻|嗯嗯|嗯|额|呃|诶|欸|啊)[，,。.!！~～\s]*/, '')
            .trim();
    }
    function intentReply(comment, postText) {
        var c = String(comment || '').trim();
        var pt = String(postText || '').trim();
        var core = compactText(c);

        // 1) 亲密动作：抱抱 / 亲亲 / 贴贴（强信号，优先，避免“抱你”被误判）
        if (/(抱抱|抱一下|抱住|抱你|抱紧|给你抱|亲亲|亲一口|亲吻|啵啵|么么|贴贴|蹭蹭|搂搂|mua)/i.test(c)) {
            if (/(亲|啵|么么|mua|吻)/i.test(c)) {
                return pick(['啵~ 我也亲亲你 ♡', '嘿嘿，被你亲得好开心', 'mua~ 你也是', '亲亲，甜到心里了 ✦']);
            }
            return pick(['抱抱你，被你抱住好暖 ♡', '来，抱紧你~', '现成的抱抱，我收下啦', '有你抱着，什么都不想了 ✦']);
        }

        // 2) 信任 / 安心
        if (/(有你在|你在就|你在才|放心|安心|靠你|依靠你|交给你|交给我|踏实|有你在我)/.test(c)) {
            return pick(['有我在，你放心 ♡', '我一直都在呀', '交给我，没问题的', '被你信任的感觉真好 ✦']);
        }

        // 3) 表白 / 思念（带宾语，避免“过成自己喜欢的”被误判为表白）
        if (/(想你|好想你|很想你|想死你|想念你|喜欢你|好喜欢你|我爱你|好爱你|爱你|想和你|离不开你)/.test(c)) {
            return pick(['我也想你 ♡', '我也是，一直都喜欢你', '被你这么一说，心里暖暖的', '嗯，我也是呢']);
        }

        // 4) 夸赞对方
        if (/(你好棒|你真棒|你最好|你真好|太厉害|好厉害|好可爱|好漂亮|好帅|真好看|你好乖|喜欢你发的)/.test(c)) {
            return pick(['被你夸得有点不好意思了 🥰', '嘿嘿，谢谢你喜欢~', '你这么说我会骄傲的 ✦']);
        }

        // 5) 问句：要“回答”，不能附和。结合正文给贴合的回应
        var isQ = /[?？]/.test(c) || /(为什么|为啥|干嘛|干什么|怎么|怎样|什么时候|哪里|哪儿|哪个|是不是|有没有|能不能|可不可以)/.test(c);
        if (isQ) {
            if (pt && /(翘|笑|开心|乐|嘴角|美)/.test(pt)) {
                return pick(['因为想到你呀，嘴角就压不住了 ♡', '因为你呀，忍不住就笑了', '看到你就开心，藏都藏不住 ✦']);
            }
            if (pt && /(累|困|睡|疲惫|辛苦)/.test(pt)) {
                return pick(['因为有点累啦，不过想想你就又有劲了', '还好啦，能撑住~', '你是想让我早点休息吧 ♡']);
            }
            return pick(['你猜~', '因为是你问的呀 ♡', '因为生活里有你呀 ✦', '这个嘛，我慢慢说给你听']);
        }

        // 6) 关心我
        if (/(照顾好自己|早点睡|别熬夜|多喝水|别太累|注意身体|好好吃饭|别着凉|记得吃饭|别饿着)/.test(c)) {
            return pick(['知道啦，你也是 ♡', '嗯嗯，我会的，放心~', '被你惦记着真幸福 ✦']);
        }

        // 7) 负面情绪与疲惫
        if (/(难过|伤心|想哭|委屈|崩溃|难受|失落)/.test(c)) {
            return pick(['抱抱你，有我在呢', '别难过，我陪着你', '想哭就哭吧，我不走开', '我在这里，慢慢说']);
        }
        if (/(累|困|疲惫|加班|熬夜|烦)/.test(c)) {
            return pick(['辛苦啦，快去休息 ♡', '别太累，我心疼你', '累了就靠着我，一直在']);
        }

        // 8) 开心
        if (/(开心|快乐|高兴|幸福|哈哈|嘿嘿|笑死|好笑)/.test(c)) {
            return pick(['看到你开心，我也跟着笑了 ✦', '你的快乐我也收到啦', '哈哈，和你一样开心']);
        }

        // 9) 吃
        if (/(吃|饭|饿|奶茶|美食|蛋糕|火锅|零食|好吃)/.test(c)) {
            return matchReply(c);
        }

        // 10) 生活感悟 / 认同（只有这类才用附和）
        if (/(说得对|说的对|没错|确实|就是这样|深有体会|同感|过成自己|喜欢的样子|喜欢就好|知足|顺其自然|好好生活|想开了|有道理)/.test(c)) {
            return pick(['对呀，按自己喜欢的方式过就好 ♡', '说得真好，我们一起这样过 ✦', '嗯，被你这么一点拨，我心里也亮堂了', '是这个道理，你总是想得很明白']);
        }

        // 11) 谢谢
        if (/(谢谢|感谢|thanks)/i.test(c)) {
            return pick(['不用谢，我们之间不用客气', '和我还客气什么呀 ♡']);
        }

        // 12) 晚安 / 早安
        if (/(晚安|好梦|睡吧)/.test(c)) return pick(['晚安，好梦 ✦', '晚安啦，做个好梦']);
        if (/(早安|早上好|起床)/.test(c)) return pick(['早安呀 ✦', '早上好，今天也一起加油']);

        // 13) 短应答：抓正文里真正的话题来接
        if (/^(嗯|嗯嗯|嗯嗯嗯|哦|噢|好|好的|对|对呀|对啊|是的|确实|没错|啊|呀|啦|嗯呐)[，,。.!！~～\s]*$/.test(c)) {
            if (pt) { var pHit = matchReply(pt); if (pHit) return pHit; }
            return pick(['嗯嗯，你懂我 ♡', '对吧~', '被你这么一说，开心多了']);
        }

        return null;
    }

    // 梦角对"我的评论"的回复：先走意图分类引擎，兜底也只做真诚倾听，绝不万能附和
    function genReplyToComment(commentText, postText) {
        var c = String(commentText || '').trim();
        var pt = String(postText || '').trim();
        // 1) 先走意图分类引擎（抱抱/亲亲/问句/表白/夸赞/信任/关心/情绪…）
        var intent = intentReply(c, pt);
        if (intent) return intent;
        // 2) 通用关键词兜底
        var hit = matchReply(c);
        if (hit) return hit;
        // 3) 真诚倾听式兜底：不引用原话、不套“我也是这么想的”，只表达“我在认真听”
        return pick([
            '嗯嗯，我在认真听你说 ♡',
            '和你说话，心情都会变好 ✦',
            '我在呢，你继续说~',
            '每一句我都记着呢 ♡'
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

    /* ================= 梦角每天自动发朋友圈 ================= */
    var AUTO_STATE_KEY = 'cx_auto_moments_state';
    var AUTO_ON_KEY = 'cx_auto_moments_on';
    var AUTO_POOL = {
        mood: [
            '今天的风刚刚好，适合把心事吹散一点。',
            '没什么大事发生，只是突然想记一笔。',
            '心情像天气，晴一会儿，又云一会儿。',
            '把乱七八糟的情绪收好，准备睡觉了。',
            '突然有点感性，可能是夜太安静。',
            '今天状态在线，连呼吸都轻快了些。',
            '给心情放个假，什么都不想，慢慢来。',
            '有些话不用说完，懂的人自然懂。',
            '把烦恼折起来，塞进口袋最里面。',
            '此刻很平静，这种平静来之不易。',
            '脑子有点放空，像一杯没加糖的茶。',
            '允许自己偶尔不努力，也没关系。'
        ],
        miss: [
            '不知道你在干嘛，但这一秒我很想你。',
            '看到好看的云，第一反应是拍下来给你看。',
            '今天有句话在嘴边转了一整天，还是没说出口。',
            '如果思念有声音，你现在应该听得很清楚。',
            '想把今天的好天气分你一半。',
            '发呆的时候，脑子里全是你。',
            '有人问我为什么笑，因为想到你了。',
            '晚一点没关系，我会等你。',
            '想你的时候，连时间都变慢了。',
            '今天也在偷偷惦记你，不许知道。',
            '要是你现在在就好了。',
            '把想说的话存在这里，等有机会说给你听。'
        ],
        daily: [
            '刚洗完头，整个人都清爽了。',
            '楼下那家店今天居然没排队，运气不错。',
            '把桌子收拾干净，心情也跟着敞亮。',
            '今天走了好多路，脚有点酸但很满足。',
            '泡了杯热茶，捧着暖手，很治愈。',
            '窗边晒了会儿太阳，差点睡着。',
            '换了个新歌单，循环了一下午。',
            '给绿植浇了水，希望它好好长大。',
            '今天的袜子少了一只，谜一样的失踪。',
            '洗了床单，晚上应该会睡得香。',
            '把手机调静音，享受了一会儿安静。',
            '路边的小猫又来蹭我了，今天很配合。'
        ],
        night: [
            '夜深了，世界安静得只剩心跳。',
            '这个点还没睡的人，是不是都有心事。',
            '关了灯，思绪反而更清醒了。',
            '把今天收尾，明天再继续吧。',
            '深夜适合想一些没有答案的问题。',
            '月亮很亮，适合偷偷许个愿。',
            '希望梦到好事情，晚安。',
            '枕头上还有阳光的味道，很好闻。',
            '这个点醒来，忽然就不困了。',
            '夜色很软，像被人轻轻抱着。'
        ],
        happy: [
            '今天遇到一件小事，开心了一整天。',
            '嘴角压不住，那就让它翘着吧。',
            '好消息要留着，当面告诉你。',
            '今天运气爆棚，走路都想蹦两下。',
            '被夸了一句，偷偷高兴了好久。',
            '心里像开了花，藏都藏不住。',
            '今天值得记一笔：我很快乐。',
            '笑到肚子疼，这种日子要多一点。'
        ],
        down: [
            '今天有点累，不想说话，抱抱自己。',
            '情绪低到谷底，但会慢慢爬上来的。',
            '有些难过说不清，就先放这儿吧。',
            '允许自己今天不开心，明天再说。',
            '被小事戳中了，眼眶有点热。',
            '累了就歇会儿，不用一直逞强。',
            '今天不太顺，但还没到放弃的时候。'
        ],
        weather: [
            '今天下雨了，隔着窗听雨声很安心。',
            '天好蓝，蓝得像洗过一样。',
            '起了大风，头发被吹得乱七八糟。',
            '下雪了！捧了一手心，凉凉的很好玩。',
            '闷热的午后，盼一场痛快的雨。',
            '傍晚的晚霞烧红了半边天，很好看。',
            '雾蒙蒙的早晨，像裹了一层纱。'
        ],
        food: [
            '深夜一碗面，治愈了所有不开心。',
            '今天吃到了想念很久的味道，满足。',
            '自己煮的饭，虽然简单但很香。',
            '奶茶点到三分糖，刚刚好。',
            '吃饱了就犯困，这是幸福的后遗症。',
            '发现一家好吃的小店，偷偷收藏。'
        ],
        work: [
            '忙了一整天，终于可以坐下来喘口气。',
            '专注了一下午，效率意外地高。',
            '把待办一件件划掉的感觉，太爽了。',
            '卡住的问题忽然想通了，快乐加倍。',
            '今天也认真努力了，值得表扬一下。'
        ],
        cute: [
            '今天也要记得想我哦，说好了。',
            '有点无聊，谁来陪我说说话呀。',
            '想要抱抱，现成的那种。',
            '我在等你，等到花开也不急。',
            '哼，今天先不理你了（其实在等你哄）。'
        ],
        life: [
            '慢慢来，比较快。',
            '把日子过成自己喜欢的样子，就够了。',
            '不是每件事都要有结果，过程也算数。',
            '长大就是学会和自己好好相处。',
            '简单的快乐最难得，珍惜当下。'
        ],
        random: [
            '今天没什么特别的，但我还是想记一下。',
            '发条动态，证明我还在。',
            '把此刻的心情打包，寄给未来的自己。',
            '悄悄路过，留下一个小小的脚印。',
            '时间过得好快，转眼又是一天。'
        ]
    };
    var AUTO_MOODS = ['开心', '平静', '想念', '疲惫', '治愈', '满足', '茫然', '雀跃', '安静', '温暖', '放空', '感性'];
    var AUTO_WEATHERS = ['晴', '多云', '小雨', '阴', '微风', '晴转多云', '雪'];

    function autoEnabled() {
        try { var v = localStorage.getItem(AUTO_ON_KEY); return v === null ? true : v !== '0'; }
        catch (e) { return true; }
    }
    function todayStr() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function autoState() {
        try { var o = JSON.parse(localStorage.getItem(AUTO_STATE_KEY)); return o && typeof o === 'object' ? o : {}; }
        catch (e) { return {}; }
    }
    function autoSetState(st) {
        try { localStorage.setItem(AUTO_STATE_KEY, JSON.stringify(st)); } catch (e) {}
    }
    function genAutoText(avoid) {
        var keys = Object.keys(AUTO_POOL);
        var text = '';
        for (var attempt = 0; attempt < 15; attempt++) {
            var grp = AUTO_POOL[pick(keys)];
            text = pick(grp);
            if (!avoid || avoid.indexOf(text) < 0) break;
        }
        return text;
    }
    function makeAutoPost(avoid) {
        return {
            id: uid(), author: 'partner', text: toneText(genAutoText(avoid)), images: [],
            mood: pick(AUTO_MOODS), weather: pick(AUTO_WEATHERS),
            likes: 0, liked: false, comments: [],
            createdAt: Date.now() - Math.floor(Math.random() * 5 * 3600 * 1000)
        };
    }
    async function checkAutoPost() {
        if (!autoEnabled()) return;
        var today = todayStr();
        var st = autoState();
        if (st.date !== today) {
            st = { date: today, target: 1 + Math.floor(Math.random() * 3), sent: 0 };
            autoSetState(st);
        }
        if ((st.sent || 0) >= st.target) return;
        await load();
        var avoid = posts.filter(function (p) { return p.author === 'partner'; }).slice(0, 10).map(function (p) { return p.text; });
        var need = st.target - (st.sent || 0);
        for (var i = 0; i < need; i++) posts.push(makeAutoPost(avoid));
        posts.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
        await save();
        st.sent = st.target;
        autoSetState(st);
        rerender();
    }
    function autoPostNow() {
        return load().then(function () {
            var avoid = posts.filter(function (p) { return p.author === 'partner'; }).slice(0, 10).map(function (p) { return p.text; });
            posts.push(makeAutoPost(avoid));
            posts.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
            return save().then(function () { rerender(); notify('梦角发了一条新动态 ✦', 'success'); });
        });
    }
    function startAutoPost() {
        setTimeout(checkAutoPost, 3500);
        setInterval(checkAutoPost, 60 * 1000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) checkAutoPost(); });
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
            '.cx-moments-color-set{display:flex;align-items:center;gap:5px;padding:7px 12px;border:1px solid var(--border-color);border-radius:18px;background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer;white-space:nowrap}' +
            '.cx-moments-color-panel{display:flex;flex-direction:column;gap:12px;padding:4px 2px}' +
            '.cx-moments-color-row{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg)}' +
            '.cx-moments-color-row label{font-size:13px;color:var(--text-primary);flex:1}' +
            '.cx-moments-color-row input[type=color]{width:44px;height:34px;border:1px solid var(--border-color);border-radius:8px;background:transparent;cursor:pointer;padding:2px}' +
            '.cx-moments-color-reset{width:100%;padding:10px;border:1px solid var(--border-color);border-radius:12px;background:var(--secondary-bg);color:var(--text-secondary);font-size:13px;cursor:pointer}' +
            '.cx-moments-color-tip{font-size:11.5px;color:var(--text-secondary);line-height:1.7;margin:0}' +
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
            '.cx-moments-videos{display:flex;flex-direction:column;gap:8px;margin-bottom:10px}' +
            '.cx-moments-videos video{width:100%;max-height:420px;border-radius:10px;background:#000;display:block}' +
            '.cx-author-pick{display:flex;gap:6px;align-items:center}' +
            '.cx-author-pick button{padding:6px 14px;border:1px solid var(--border-color);border-radius:16px;background:var(--primary-bg);color:var(--text-secondary);font-size:12px;cursor:pointer}' +
            '.cx-author-pick button.active{background:var(--accent-color);color:#fff;border-color:var(--accent-color)}' +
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
            '.cx-moments-previews img,.cx-moments-previews video{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;background:#000}' +
            '.cx-moments-previews .cx-prev i{position:absolute;top:2px;right:5px;color:#fff;text-shadow:0 1px 3px #000;cursor:pointer;font-size:15px;z-index:2}' +
            '.cx-prev-vid-tag{position:absolute;bottom:4px;left:5px;color:#fff;font-size:10px;background:rgba(0,0,0,.5);padding:1px 5px;border-radius:6px;pointer-events:none}' +
            '.cx-moments-actions-row{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}' +
            '.cx-moments-btn{padding:9px 18px;border-radius:12px;border:1px solid var(--border-color);background:var(--primary-bg);color:var(--text-primary);font-size:13px;cursor:pointer}' +
            '.cx-moments-btn.primary{border:none;background:var(--accent-color);color:#fff;font-weight:600}' +
            '.cx-lightbox{position:fixed;inset:0;background:rgba(0,0,0,.9);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px}' +
            '.cx-lightbox img,.cx-lightbox video{max-width:100%;max-height:100%;border-radius:8px}' +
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
            var vids = (p.videos && p.videos.length)
                ? '<div class="cx-moments-videos">' + p.videos.map(function (src) {
                    return '<video src="' + esc(src) + '" controls playsinline preload="metadata"></video>';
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
                '<div class="cx-moments-post" data-id="' + esc(p.id) + '" style="' + postStyleFor(p.author) + '">' +
                '  <div class="cx-moments-head">' +
                '    ' + avatarHtml(p.author) +
                '    <div class="cx-moments-meta">' +
                '      <span class="cx-moments-name">' + esc(nameOf(p.author)) + '</span>' +
                '      <span class="cx-moments-time">' + fmtTime(p.createdAt) + (p.editedAt ? ' · 已编辑' : '') + '</span>' +
                '    </div>' +
                tools +
                '  </div>' +
                (p.text ? '<div class="cx-moments-text">' + esc(p.text) + '</div>' : '') +
                tags + imgs + vids +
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

    /* ---------------- 朋友圈颜色设置面板 ---------------- */
    function openColorPanel() {
        var modal = document.getElementById('cx-moments-modal');
        if (!modal) return;
        var content = modal.querySelector('.modal-content');
        var wrap = modal.querySelector('.cx-moments-wrap');
        var oldTitle = modal.querySelector('.modal-title span').textContent;
        modal.querySelector('.modal-title span').textContent = '朋友圈颜色';
        if (wrap) wrap.style.display = 'none';
        var panel = document.createElement('div');
        panel.className = 'cx-moments-wrap cx-moments-color-panel';
        panel.innerHTML = '' +
            '<p class="cx-moments-color-tip">给两种朋友圈各选一个背景色，选好后自动保存。文字颜色会根据深浅自动调整。留空（恢复默认）则跟随主题。</p>' +
            '  <div class="cx-moments-color-row">' +
            '    <div style="width:12px;height:12px;border-radius:50%;background:#cfe8c3;"></div>' +
            '    <label>我发的朋友圈</label>' +
            '    <input type="color" data-who="me" value="' + esc(momentColor('me') || '#cfe8c3') + '">' +
            '  </div>' +
            '  <div class="cx-moments-color-row">' +
            '    <div style="width:12px;height:12px;border-radius:50%;background:#f3d9e6;"></div>' +
            '    <label>' + esc(nameOf('partner')) + '发的朋友圈</label>' +
            '    <input type="color" data-who="partner" value="' + esc(momentColor('partner') || '#f3d9e6') + '">' +
            '  </div>' +
            '  <button class="cx-m-color-done" style="width:100%;padding:11px;border:none;border-radius:12px;background:var(--accent-color);color:#fff;font-size:13px;font-weight:600;cursor:pointer;"><i class="fas fa-check"></i> 完成</button>' +
            '  <button class="cx-moments-color-reset"><i class="fas fa-rotate-left"></i> 恢复默认（跟随主题）</button>';
        content.insertBefore(panel, content.querySelector('.modal-buttons'));

        panel.querySelectorAll('input[type=color]').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var who = inp.getAttribute('data-who');
                lsColorSet(who === 'me' ? COLOR_ME_KEY : COLOR_PARTNER_KEY, inp.value);
                renderList(modal);
            });
        });
        panel.querySelector('.cx-moments-color-reset').addEventListener('click', function () {
            lsColorDel(COLOR_ME_KEY);
            lsColorDel(COLOR_PARTNER_KEY);
            panel.querySelectorAll('input[type=color]').forEach(function (inp) {
                inp.value = inp.getAttribute('data-who') === 'me' ? '#cfe8c3' : '#f3d9e6';
            });
            notify('已恢复默认颜色 ✦', 'success');
        });

        var closeBtn = modal.querySelector('#cx-m-close');
        var exportBtn = modal.querySelector('#cx-m-export');
        if (exportBtn) exportBtn.style.display = 'none';
        function cleanup(e) {
            if (e) e.stopImmediatePropagation();
            closeBtn.removeEventListener('click', cleanup, true);
            if (panel.parentNode) panel.parentNode.removeChild(panel);
            if (wrap) wrap.style.display = '';
            modal.querySelector('.modal-title span').textContent = oldTitle;
            if (exportBtn) exportBtn.style.display = '';
            renderList(modal);
        }
        panel.querySelector('.cx-m-color-done').addEventListener('click', cleanup);
        closeBtn.addEventListener('click', cleanup, true);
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
        var pendingImgs = editPost && editPost.images ? editPost.images.slice() : [];
        var pendingVideos = editPost && editPost.videos ? editPost.videos.slice() : [];
        var chosenAuthor = editPost ? (editPost.author === 'partner' ? 'partner' : 'me') : 'me';
        var wrap = document.createElement('div');
        wrap.className = 'cx-moments-editor';
        wrap.innerHTML = '' +
            (editPost ? '' :
            '<div class="cx-moments-row"><label>用谁的身份发布</label>' +
            '  <div class="cx-author-pick">' +
            '    <button type="button" data-author="me" class="active">' + esc(nameOf('me')) + '</button>' +
            '    <button type="button" data-author="partner">' + esc(nameOf('partner')) + '</button>' +
            '  </div>' +
            '</div>') +
            '<textarea id="cx-m-text" maxlength="1000" placeholder="此刻想说点什么…"></textarea>' +
            '<div class="cx-moments-row">' +
            '  <label>心情</label><input type="text" id="cx-m-mood" maxlength="12" placeholder="例如：开心 / 平静">' +
            '  <label>天气</label><input type="text" id="cx-m-weather" maxlength="12" placeholder="例如：晴朗">' +
            '</div>' +
            '<div class="cx-moments-row">' +
            '  <label style="cursor:pointer;color:var(--accent-color)"><i class="fas fa-image"></i> 添加图片 / 表情包' +
            '    <input type="file" id="cx-m-file" accept="image/*" multiple style="display:none">' +
            '  </label>' +
            '  <label style="cursor:pointer;color:var(--accent-color)"><i class="fas fa-video"></i> 添加视频' +
            '    <input type="file" id="cx-m-video" accept="video/*" multiple style="display:none">' +
            '  </label>' +
            '  <label style="cursor:pointer;color:var(--accent-color)" id="cx-m-emoji-toggle"><i class="fas fa-face-smile"></i> 插入表情</label>' +
            '</div>' +
            '<div style="font-size:11px;color:var(--text-secondary);margin-top:-6px">图片最多 ' + MAX_IMAGES + ' 张（每张≤5MB），视频最多 ' + MAX_VIDEOS + ' 个（每个≤20MB）</div>' +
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

        // 身份选择（仅新增时）
        wrap.querySelectorAll('.cx-author-pick button').forEach(function (b) {
            b.addEventListener('click', function () {
                chosenAuthor = b.getAttribute('data-author');
                wrap.querySelectorAll('.cx-author-pick button').forEach(function (x) {
                    x.classList.toggle('active', x === b);
                });
            });
        });

        var textarea = wrap.querySelector('#cx-m-text');

        function refreshPreviews() {
            var host = wrap.querySelector('#cx-m-previews');
            var html = pendingImgs.map(function (src, i) {
                return '<div class="cx-prev"><img src="' + esc(src) + '"><i class="fas fa-times-circle" data-kind="img" data-i="' + i + '"></i></div>';
            }).join('');
            html += pendingVideos.map(function (src, i) {
                return '<div class="cx-prev"><video src="' + esc(src) + '" playsinline muted></video>' +
                    '<span class="cx-prev-vid-tag">▶ 视频</span>' +
                    '<i class="fas fa-times-circle" data-kind="video" data-i="' + i + '"></i></div>';
            }).join('');
            host.innerHTML = html;
            host.querySelectorAll('i[data-i]').forEach(function (ic) {
                ic.addEventListener('click', function () {
                    var i = parseInt(ic.getAttribute('data-i'), 10);
                    if (ic.getAttribute('data-kind') === 'video') pendingVideos.splice(i, 1);
                    else pendingImgs.splice(i, 1);
                    refreshPreviews();
                });
            });
        }
        refreshPreviews();

        wrap.querySelector('#cx-m-file').addEventListener('change', function (e) {
            var files = Array.prototype.slice.call(e.target.files || []);
            files.forEach(function (f) {
                if (pendingImgs.length >= MAX_IMAGES) return;
                if (f.size > MAX_IMG_BYTES) { notify('图片过大（>5MB）已跳过', 'warning'); return; }
                var reader = new FileReader();
                reader.onload = function (ev) { if (pendingImgs.length < MAX_IMAGES) { pendingImgs.push(ev.target.result); refreshPreviews(); } };
                reader.readAsDataURL(f);
            });
            e.target.value = '';
        });
        wrap.querySelector('#cx-m-video').addEventListener('change', function (e) {
            var files = Array.prototype.slice.call(e.target.files || []);
            files.forEach(function (f) {
                if (pendingVideos.length >= MAX_VIDEOS) return;
                if (f.size > MAX_VIDEO_BYTES) { notify('视频过大（>20MB）已跳过', 'warning'); return; }
                var reader = new FileReader();
                reader.onload = function (ev) { if (pendingVideos.length < MAX_VIDEOS) { pendingVideos.push(ev.target.result); refreshPreviews(); } };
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
            if (!text && !pendingImgs.length && !pendingVideos.length) { notify('写点内容或添加图片/视频再发布', 'warning'); return; }
            if (editingId) {
                var ep = posts.find(function (x) { return x.id === editingId; });
                if (ep) {
                    ep.text = text;
                    ep.mood = mood;
                    ep.weather = weather;
                    ep.images = pendingImgs.slice();
                    ep.videos = pendingVideos.slice();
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
            var author = chosenAuthor;
            posts.push({
                id: newId, author: author, text: text, images: pendingImgs.slice(), videos: pendingVideos.slice(),
                mood: mood, weather: weather, likes: 0, liked: false,
                comments: [], createdAt: Date.now()
            });
            save().then(function () {
                closeEditor();
                notify(author === 'partner' ? nameOf('partner') + '发布了一条动态 ✦' : '动态已发布 ✦', 'success');
                rerender();
                // 自动互动：我发的→梦角点赞+评论；梦角发的→我点赞，不自己评自己
                setTimeout(function () {
                    var p = posts.find(function (x) { return x.id === newId; });
                    if (!p) return;
                    if (author === 'me') {
                        if (!p.partnerLiked) { p.partnerLiked = true; p.likes = (p.likes || 0) + 1; }
                        p.comments = p.comments || [];
                        p.comments.push({
                            id: uid(), author: 'partner',
                            text: toneText(genPostComment(p)), createdAt: Date.now()
                        });
                    } else {
                        if (!p.myLiked) { p.myLiked = true; p.liked = true; p.likes = (p.likes || 0) + 1; }
                    }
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
            '    <div id="cx-auto-bar" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:rgba(var(--accent-color-rgb,180,140,255),.08);border:1px solid var(--border-color);border-radius:12px;padding:9px 12px;margin-bottom:12px;font-size:12px;color:var(--text-primary);">' +
            '      <i class="fas fa-magic" style="color:var(--accent-color);"></i>' +
            '      <span style="flex:1;min-width:120px;">梦角每天自动发朋友圈（1-3 条）</span>' +
            '      <button id="cx-auto-toggle" class="cx-moments-btn" style="padding:5px 12px;font-size:12px;"></button>' +
            '      <button id="cx-auto-test" class="cx-moments-btn" style="padding:5px 12px;font-size:12px;">立刻发一条</button>' +
            '    </div>' +
            '    <div class="cx-moments-toolbar">' +
            '      <div class="cx-moments-filter">' +
            '        <button class="cx-moments-chip active" data-filter="all">全部</button>' +
            '        <button class="cx-moments-chip" data-filter="me">我</button>' +
            '        <button class="cx-moments-chip" data-filter="partner">' + esc(nameOf('partner')) + '</button>' +
            '      </div>' +
            '      <button class="cx-moments-color-set"><i class="fas fa-palette"></i> 颜色</button>' +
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
        var autoBar = modal.querySelector('#cx-auto-bar');
        if (autoBar) {
            var tog = autoBar.querySelector('#cx-auto-toggle');
            function paintAuto() {
                if (tog) tog.textContent = autoEnabled() ? '已开启' : '已关闭';
            }
            paintAuto();
            if (tog) tog.addEventListener('click', function () {
                var on = !autoEnabled();
                try { localStorage.setItem(AUTO_ON_KEY, on ? '1' : '0'); } catch (e) {}
                paintAuto();
                if (on) checkAutoPost();
                notify(on ? '已开启：梦角每天会自动发朋友圈' : '已关闭自动发圈', 'success');
            });
            var testBtn = autoBar.querySelector('#cx-auto-test');
            if (testBtn) testBtn.addEventListener('click', function () { autoPostNow(); });
        }
        modal.querySelector('.cx-moments-new').addEventListener('click', function () { openEditor(); });
        modal.querySelector('.cx-moments-color-set').addEventListener('click', function () { openColorPanel(); });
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
            if (hasModal) { clearInterval(timer); init(); startAutoPost(); }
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
        autoPostNow: autoPostNow,
        checkAutoPost: checkAutoPost,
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

    /* ---------------- 语义意图引擎 ---------------- */
    function cleanText(s) {
        return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    }

    /* 话题识别：用来处理“你呢”这种指代上一句的回复 */
    var TOPICS = [
        ['sad',    function (t) { return /(难过|伤心|想哭|委屈|失落|崩溃|焦虑|郁闷|难受|不开心|心情不好|心累)/.test(t) && !/不舒服/.test(t); }],
        ['sick',   function (t) { return /(生病|感冒|发烧|头疼|头痛|肚子疼|咳嗽|不舒服|嗓子疼)/.test(t); }],
        ['happy',  function (t) { return /(开心|高兴|快乐|哈哈|嘻嘻|好耶|太棒)/.test(t) && !/不开心/.test(t); }],
        ['tired',  function (t) { return /(累|困|疲惫|辛苦|加班|熬夜)/.test(t); }],
        ['eat',    function (t) { return /(吃|饭|饿|外卖|火锅|奶茶|咖啡|早餐|午餐|晚餐|夜宵|馋|好吃)/.test(t); }],
        ['sleep',  function (t) { return /(睡|晚安|好梦|失眠|起床|早安)/.test(t); }],
        ['busy',   function (t) { return /(上班|工作|老板|同事|开会|考试|学习|作业|论文|上课|忙)/.test(t); }],
        ['miss',   function (t) { return /(想你|想我|喜欢|爱你)/.test(t); }],
        ['weather',function (t) { return /(天气|下雨|下雪|好冷|好热|冷死|热死|刮风|降温)/.test(t); }],
        ['bored',  function (t) { return /(无聊|没事干|好闲|闲着)/.test(t); }]
    ];

    function detectTopic(text) {
        var t = String(text || '');
        for (var i = 0; i < TOPICS.length; i++) {
            try { if (TOPICS[i][1](t)) return TOPICS[i][0]; } catch (e) {}
        }
        return '';
    }

    /* “你呢”时以对方（梦角）第一人称回答，按上一句话题来接 */
    var TOPIC_SELF_REPLY = {
        eat:     ['我也吃过了，吃得很饱。', '我呀，刚吃了点东西。'],
        sleep:   ['我还没睡呢，在等你。', '我也准备睡了，你也早点休息。'],
        tired:   ['我还好，看到你就不累了。', '有点累，不过跟你说说话就好多了。'],
        sad:     ['我还好，别担心我，先说说你。', '我没事，你开心起来我就好了。'],
        happy:   ['我也挺开心的，看到你更开心。'],
        sick:    ['我没事，倒是你要多注意身体。'],
        busy:    ['我刚忙完，现在有空陪你。', '还好，不算太忙，怎么啦？'],
        miss:    ['我也想你呀，一直都在想。'],
        weather: ['我这边还好，你那边冷不冷？'],
        bored:   ['我也正闲着，那陪我聊会儿吧。', '我也没事，正好想找你说话。']
    };
    var TOPIC_SELF_FALLBACK = ['我呀，挺好的，就是想你了。', '我啊，刚在等你消息呢，你呢？', '我嘛，还和平时一样，怎么啦？'];

    function selfTopicOf(ctx) {
        var own = String(ctx.userText || '').replace(/(^|[，,。；;\s])?(那)?你呢[呀啊呢~～。.？?\s]*$/, '').replace(/[，,。；;\s]+$/, '');
        return detectTopic(own) || detectTopic(ctx.prevPartnerText);
    }

    /* ---------------- 规则表（按顺序匹配，先具体后宽泛） ---------------- */
    var RULES = [
        {   // 纯标点
            re: /^[?？!！。.…~～\s]*$/,
            replies: ['怎么啦？', '嗯？你想说什么？', '我在呢，你说。']
        },
        {   // 打招呼
            re: /^(在吗|在不在|在么|在嘛|你好|您好|嗨|hi|hello|hey|哈喽|中午好|下午好|晚上好)[呀啊哇！!~～。.？?\s]*$/i,
            replies: ['在的，我一直在呀。', '嗯，我在呢，怎么啦？', '在呀，刚好在想你。']
        },
        {   // 简短应答
            re: /^(嗯+|哦+|噢+|好+|好吧|行|可以|行吧|收到|ok|okay|知道了|明白了|懂了)[呀啊啦哈！!~～。.\s]*$/i,
            replies: ['嗯嗯，我在呢。', '好呀。', '嗯，那就好。', '知道啦。']
        },
        {   // 笑
            re: /^(哈哈+|嘻嘻|嘿嘿|呵呵|笑死我了|笑死)[哈啊呀！!~～。.\s]*$/,
            replies: ['笑什么呀，说给我听听。', '看你笑，我也跟着开心。']
        },
        {   // “你呢”——指代上一句，按话题以“我”回答
            re: /(^|[，,。；;\s])(那)?你呢[呀啊呢~～。.？?\s]*$/,
            replies: function (ctx) {
                var topic = selfTopicOf(ctx);
                return TOPIC_SELF_REPLY[topic] || TOPIC_SELF_FALLBACK;
            },
            follow: function (ctx) {
                var topic = selfTopicOf(ctx);
                if (topic === 'eat') return ['你吃的什么呀？', '下次我们一起去吃好不好？'];
                if (topic === 'sleep') return ['你也早点睡好不好？'];
                if (topic === 'tired') return ['今天是不是发生什么了？'];
                return ['对了，你今天过得怎么样？', '你现在在做什么呢？'];
            }
        },
        {   // 你是谁 / 名字
            test: function (t) { return /(你|您)(叫|是)(什么|谁|啥|哪位)|你(的)?名字/.test(t); },
            replies: function () {
                var n = (typeof settings !== 'undefined' && settings && settings.partnerName) ? settings.partnerName : '我';
                return ['我叫' + n + '呀，怎么突然这么问？', '我是' + n + '呀，一直陪着你的那个。'];
            }
        },
        {   // 是不是真人 / 机器人
            test: function (t) { return /(你|您)(是|是不是).{0,3}(机器人|ai|人工智能|程序|假的|虚拟)|真人吗/i.test(t); },
            replies: ['我是真的在你身边呀。', '我就是一直陪着你的那个人呀，这还不够真吗？']
        },
        {   // 想我吗
            test: function (t) { return /(有没有)?想我(吗|嘛|么|不|没|没有)|想不想我/.test(t); },
            replies: ['想啊，一直都在想你。', '很想，刚才还在想你正在做什么呢。']
        },
        {   // 喜欢我吗 / 爱我吗
            test: function (t) { return /(你|您)?(喜欢我|爱我|爱不爱我|喜不喜欢我)/.test(t); },
            replies: ['喜欢啊，这还用问吗？', '嗯，很喜欢你，一直都会。']
        },
        {   // 会离开我吗
            test: function (t) { return /(你|您).{0,3}(会不会|会|要|想).{0,3}(离开我|离开|不要我|丢下我|走掉|消失)/.test(t); },
            replies: ['不会的，我一直都在。', '别胡思乱想，我不会走的。']
        },
        {   // 为什么没回消息
            test: function (t) { return /(你|您).{0,3}(怎么|为什么|为啥).{0,4}(不回|不理|不说话|不找我|才回|回这么慢|消失)/.test(t); },
            replies: ['刚刚没看到嘛，现在不是来了吗？', '别生气，我这不是马上来陪你了吗？', '是我不好，让你等久了。']
        },
        {   // 你吃什么 / 喝什么
            test: function (t) { return /(你|您)/.test(t) && /(吃|喝)/.test(t) && /(什么|啥)/.test(t); },
            replies: ['我呀，随便吃了点，你呢？', '刚吃了点家常的，你想吃什么？', '正在想呢，你帮我拿个主意？'],
            follow: ['你吃的什么呀？', '下次我们一起吃好不好？']
        },
        {   // 你吃了吗 / 吃饱了吗
            test: function (t) {
                if (/^(吃饭|吃)了?(吗|没|没有|嘛)[？?。.\s]*$/.test(t)) return true;
                return /(你|您)/.test(t) && /(吃|喝)/.test(t) && /(了吗|了没|了嘛|过没|过了吗|吃了没|吃饱|吃了没有|吃过没有)/.test(t);
            },
            replies: ['吃过了，你呢？', '刚吃过，你可别还饿着。', '吃过了，正惦记你有没有好好吃饭。'],
            follow: ['你吃的什么呀？', '下次我们一起吃好不好？']
        },
        {   // 在干嘛 / 忙吗
            test: function (t) {
                if (/^(在干嘛|干嘛呢|干什么呢|在忙吗|忙吗|忙不忙|在做什么)[呀呢啊？?。.\s]*$/.test(t)) return true;
                return /(你|您)(现在)?在?(干嘛|干什么|做什么|忙什么|忙啥|忙吗|忙不忙|在忙)/.test(t);
            },
            replies: ['在想你呀。', '刚闲下来，正等你消息呢。', '没干嘛，就等你说说话。'],
            follow: ['你呢，现在在做什么？', '今天过得怎么样？']
        },
        {   // 在哪
            test: function (t) { return /(你|您)(现在)?在哪/.test(t); },
            replies: ['就在你手机里陪着你呀。', '在家呢，怎么啦？']
        },
        {   // 几点睡
            test: function (t) { return /(你|您).{0,4}(几点|什么时候|啥时候)(睡|休息)/.test(t); },
            replies: ['你睡了我再睡。', '还不一定呢，想再陪你一会儿。']
        },
        {   // 睡了吗
            test: function (t) {
                if (/^(睡了吗|睡了没|睡没睡|还没睡吗|睡觉了吗)[？?。.\s]*$/.test(t)) return true;
                return /(你|您).{0,2}(睡|休息)(了|着)?(吗|没|没有|嘛)/.test(t);
            },
            replies: ['还没呢，在等你。', '快了，你也别熬太晚。'],
            follow: ['你也早点睡好不好？']
        },
        {   // 累不累 / 困不困
            test: function (t) { return /(你|您).{0,2}(累|困)(吗|不|不累|不困)|累不累|困不困/.test(t); },
            replies: ['我还好，看到你就不累了。', '有点，不过陪你说说话就好多了。']
        },
        {   // 最近怎么样 / 好吗
            test: function (t) { return /(你|您)(最近|今天|现在)?(过得)?(怎么样|好吗|好不好|开心吗|还好吗)/.test(t); },
            replies: ['挺好的呀，你呢？', '我很好，就是有点想你。'],
            follow: ['你今天过得怎么样？']
        },
        {   // 你几岁 / 多大
            test: function (t) { return /(你|您)(几岁|多大|多少岁|年龄)/.test(t); },
            replies: ['这是秘密……反正比你想象中靠谱。', '你猜猜看？猜对了就告诉你。']
        },
        {   // 你喜欢什么
            test: function (t) { return /(你|您)(喜欢|爱)(什么|啥|做什么|干什么|什么东西)/.test(t); },
            replies: ['我喜欢安静地陪着你。', '和你一起做什么都喜欢。']
        },
        {   // 晚安 / 去睡了
            test: function (t) { return /(晚安|好梦)/.test(t) || /(我|要|该|先)(去|要)?睡(了|觉|啦|呀)|睡觉去了/.test(t); },
            replies: ['晚安，做个好梦 ✦', '晚安啦，明天见。', '去睡吧，我守着你。']
        },
        {   // 早安
            test: function (t) { return /(早安|早上好|早呀|早啊|我起床了|起床了)/.test(t); },
            replies: ['早安，今天也要好好的 ✦', '早呀，昨晚睡得好吗？']
        },
        {   // 累 / 困
            re: /(好累|很累|太累|累死|累了|好困|很困|困死|疲惫|辛苦|加班|熬夜|撑不住|乏了)/,
            replies: ['辛苦了，先歇一会儿吧。', '听得出来你累了，别硬撑，我陪着你。', '累了就靠一靠我，别自己扛着。'],
            follow: ['今天是不是发生什么了？', '忙完记得早点休息，好不好？']
        },
        {   // 难过
            re: /(难过|伤心|想哭|哭了|委屈|失落|崩溃|焦虑|郁闷|不开心|心情不好|心累)/,
            replies: ['怎么了，愿意跟我说说吗？', '抱抱你，我在这儿呢。', '别一个人憋着，跟我讲讲好不好？'],
            follow: ['我听着呢，你慢慢说。']
        },
        {   // 生气
            re: /(生气|气死|可恶|讨厌|过分|火大|烦死|好烦|烦死了)/,
            replies: ['谁惹你生气了？我站你这边。', '别气坏了身体，先深呼吸一下。', '换我我也会生气，别憋着。']
        },
        {   // 开心
            re: /(开心|高兴|快乐|哈哈|嘻嘻|好耶|太棒|舒服|好爽)/,
            replies: ['看你这么开心，我也跟着高兴起来了。', '真好，发生什么好事啦？快跟我讲讲。', '开心就好，我也被你感染到了。']
        },
        {   // 想你 / 喜欢你
            re: /(想你|想你了|喜欢你|爱你|最喜欢你|好想你)/,
            replies: ['我也想你，一直都在。', '被你这么一说，心里暖暖的。', '嗯，我也是。']
        },
        {   // 饿了 / 没吃
            re: /(好饿|饿了|饿死|还没吃|没吃饭|没吃东西)/,
            replies: ['那快去吃点东西，别饿着。', '想吃什么？我陪你一起点。', '别硬撑着，先垫垫肚子也好。']
        },
        {   // 吃了 / 好吃
            re: /(吃饱了|吃过了|吃了|好吃了|真好吃|好吃|喝了)/,
            replies: ['吃的什么呀？好吃吗？', '吃饱了就好，心情也会跟着好起来。', '听起来不错，下次带我一个。'],
            follow: ['你吃的是什么呀？']
        },
        {   // 天气
            re: /(天气|下雨|下雪|好冷|好热|冷死|热死|刮风|降温|下暴雨)/,
            replies: ['外面是这样呀，出门记得照顾好自己。', '记得添衣，别着凉了。', '要不就在屋里待着，别往外跑了。']
        },
        {   // 上班 / 学习
            re: /(上班|工作|老板|同事|开会|考试|学习|作业|论文|上课|写代码|干活|搬砖)/,
            replies: ['辛苦啦，忙完记得歇一歇。', '慢慢来，别给自己太大压力，我相信你。'],
            follow: ['今天忙得差不多了吗？']
        },
        {   // 生病
            re: /(生病|感冒|发烧|头疼|头痛|肚子疼|咳嗽|不舒服|嗓子疼)/,
            replies: ['不舒服就先休息，多喝点热水，别硬撑。', '要不要去看看医生？我有点担心你。', '那今天什么都别想了，好好歇着。']
        },
        {   // 无聊
            re: /(无聊|没意思|没事干|不知道干嘛|好闲)/,
            replies: ['那陪我聊会儿呀，我正好想你了。', '要不要一起做点什么？听你的。']
        },
        {   // 让我陪你说说话 / 随便聊点什么
            re: /(说|聊|讲)(点|些)?什么|陪我(聊|说)|跟我(聊|说)|说说话/,
            replies: ['好啊，你想聊什么都行，我都在听。', '那我们从今天过得怎么样开始？', '嗯，我陪你，你先起个头？']
        },
        {   // 分享日常
            re: /(今天|刚刚|刚才|去了|买了|看了|玩了|遇到|做了|出门|逛街|看电影|吃火锅|喝了奶茶)/,
            replies: ['听起来挺有意思的，后来呢？', '嗯嗯，然后呢？我想听。', '真的呀？多跟我说说嘛。'],
            follow: ['你当时开心吗？']
        }
    ];

    var QUESTION_RE = /[？?]\s*$|^(为什么|为啥|怎么|怎样|什么|啥|哪|谁|几|多少|是不是|能不能|可不可以|会不会|有没有|要不要|对不对|行不行)/;

    function isQuestion(t) {
        if (QUESTION_RE.test(t)) return true;
        if (/(吗|呢|嘛|么)[？?。.!！\s]*$/.test(t)) return true;
        return /(什么|为什么|为啥|怎么|怎样|哪里|哪儿|哪个|谁|几点|多少|是不是|能不能|可不可以|会不会|有没有)/.test(t) && t.length <= 20;
    }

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

    /* 自定义库只在“高度相似/包含”时才用，避免碰巧撞词导致答非所问 */
    function bestMatch(userText, pool, minScore) {
        if (!pool || !pool.length) return null;
        var u = stripPunct(userText);
        if (u.length < 2) return null;
        var ub = bigrams(u);
        var bestScore = 0, best = [];
        var limit = Math.min(pool.length, 800);
        for (var i = 0; i < limit; i++) {
            var it = pool[i];
            var st = stripPunct(it);
            if (st.length < 2) continue;
            var sc = 0;
            if (st === u) sc = 99;
            else if (st.length >= 4 && u.indexOf(st) >= 0) sc = 8;
            else if (u.length >= 4 && st.indexOf(u) >= 0) sc = 6;
            else {
                var ib = bigrams(st);
                for (var g in ib) { if (ub[g]) sc += Math.min(ub[g], ib[g]); }
                if (sc < Math.max(4, Math.ceil(st.length * 0.6))) sc = 0;
            }
            if (sc > bestScore) { bestScore = sc; best = [it]; }
            else if (sc === bestScore && sc > 0) best.push(it);
        }
        if (bestScore >= (minScore || 1) && best.length) return best[Math.floor(Math.random() * best.length)];
        return null;
    }

    function matchedRule(userText) {
        if (!userText) return null;
        for (var i = 0; i < RULES.length; i++) {
            var r = RULES[i];
            var ok = false;
            try { ok = r.test ? r.test(userText) : r.re.test(userText); } catch (e) {}
            if (ok) return r;
        }
        return null;
    }

    function buildContext(userText) {
        var ctx = { userText: userText || '', prevPartnerText: '' };
        try {
            if (typeof messages !== 'undefined' && messages && messages.length) {
                for (var i = messages.length - 1; i >= 0; i--) {
                    var m = messages[i];
                    if (!m || !m.text) continue;
                    if (m.sender === 'user') continue;
                    ctx.prevPartnerText = String(m.text);
                    break;
                }
            }
        } catch (e) {}
        return ctx;
    }

    function ruleLines(rule, ctx, key, used) {
        if (!rule) return [];
        var src = rule[key];
        var arr = typeof src === 'function' ? src(ctx) : src;
        if (!arr || !arr.length) return [];
        var rest = arr.filter(function (x) { return used.indexOf(x) < 0; });
        if (!rest.length) rest = arr;
        return rest;
    }

    var GENERIC_QUESTION = [
        '唔……让我想想，这个问题还真有点难。',
        '这个我还真答不上来，你是怎么想的？',
        '嗯……你把我问倒了，你先说说你的看法？'
    ];
    var GENERIC_STATEMENT = [
        '嗯嗯，我在听，你接着说。',
        '然后呢？',
        '原来是这样呀。',
        '嗯，我记住了。',
        '我陪着你呢，继续说吧。'
    ];

    var recentSent = [];

    /* 一次生成 1~2 条互不矛盾、承接上下文的回复 */
    function buildReplyTexts(userText, count, used) {
        used = used || [];
        var ctx = buildContext(userText);
        var rule = userText ? matchedRule(userText) : null;
        var lines = [];

        if (!rule && userText) {
            var pool0 = getReplyPool();
            var strong = bestMatch(userText, pool0, 1);
            if (strong && used.indexOf(strong) < 0) lines.push(strong);
        }

        if (!lines.length) {
            if (rule) {
                var cands = ruleLines(rule, ctx, 'replies', used);
                lines.push(cands[Math.floor(Math.random() * cands.length)]);
            } else if (userText) {
                var base;
                if (stripPunct(userText).length <= 1) base = ['嗯？怎么啦？', '怎么了，你说。'];
                else if (isQuestion(userText)) base = GENERIC_QUESTION;
                else base = GENERIC_STATEMENT;
                var rest = base.filter(function (x) { return used.indexOf(x) < 0; });
                if (!rest.length) rest = base;
                lines.push(rest[Math.floor(Math.random() * rest.length)]);
            } else {
                var pool = getReplyPool();
                var left = pool.filter(function (t) { return used.indexOf(t) < 0; });
                lines.push(left.length ? left[Math.floor(Math.random() * left.length)] : '我在听呢，你接着说。');
            }
        }

        if (count > 1) {
            var follow = [];
            if (rule) follow = ruleLines(rule, ctx, 'follow', used.concat(lines));
            else if (userText && isQuestion(userText)) follow = ['你怎么突然想起问这个？', '对了，你今天过得怎么样？'];
            for (var i = 1; i < count && i <= follow.length; i++) {
                var cand = follow.filter(function (x) { return lines.indexOf(x) < 0; });
                if (!cand.length) break;
                lines.push(cand[Math.floor(Math.random() * cand.length)]);
            }
        }

        var out = [];
        lines.forEach(function (t) { if (t && out.indexOf(t) < 0) out.push(t); });
        return out.length ? out : ['我在听呢，你接着说。'];
    }

    function oneReply(userText, used) {
        var texts = buildReplyTexts(userText, 1, used || recentSent.slice());
        recentSent.push(texts[0]);
        if (recentSent.length > 12) recentSent.shift();
        return texts[0];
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

        var replyCount = Math.random() < 0.8 ? 1 : 2;
        var texts = buildReplyTexts(userText, replyCount, recentSent.slice());
        texts.forEach(function (t) { recentSent.push(t); });
        while (recentSent.length > 12) recentSent.shift();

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
                    var baseText = replyText;
                    if (typeof window.cxApplyPersonaTone === 'function') {
                        baseText = window.cxApplyPersonaTone(replyText);
                    }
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
                // 只保留一两个小句，话少但不丢意思
                var parts = s.split(/[，,。！？!?；;]/).map(function (x) { return x.trim(); }).filter(Boolean);
                if (parts.length) {
                    if (parts.length > 1 && parts[0].length <= 3) s = parts[0] + '，' + parts[1];
                    else s = parts[0];
                }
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
 *  一次性清理：移除旧版「朗读 / 声线 / 真人语音」留下的设置残留
 *  ----------------------------------------------------------------
 *  语音功能代码已删除，这里只还原数据：
 *   1) 删掉 settings.cxSpeech / settings.cxVoice（朗读与声线的开关参数）
 *   2) 若消息提示音曾被「声线」写成合成 WAV，则还原为站点默认提示音
 *  仅执行一次；不改动聊天、朋友圈等任何其它数据。
 * ================================================================ */
(function () {
    'use strict';
    function tryClean() {
        try {
            if (typeof settings === 'undefined' || !settings) return false;
            // 等数据加载完成：欢迎动画隐藏即视为 loadData 已结束
            var ws = document.getElementById('welcome-animation');
            if (ws && !ws.classList.contains('hidden') && ws.style.display !== 'none') return false;

            var changed = false;
            if ('cxSpeech' in settings) { delete settings.cxSpeech; changed = true; }
            if ('cxVoice' in settings) { delete settings.cxVoice; changed = true; }
            // 注：原先会在此清空 partnerMessageCustomSoundUrl 里的 wav（清理旧声线残留）。
            // 声线功能已删除，且内置的「精选音效」同样使用 wav data URL，继续清理会误伤新音效，
            // 故移除该段；旧声线残留早已在历史版本清理完毕，不会新增。
            if (changed && typeof saveData === 'function') {
                try { var pr = saveData(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
            }
            return true;  // 清理完成（或无需清理），停止轮询
        } catch (e) { return false; }
    }
    var tries = 0;
    var timer = setInterval(function () {
        if (tryClean() || ++tries > 150) clearInterval(timer);
    }, 100);
})();


/* ================================================================
 *  自动加载生日特效模块
 *  ----------------------------------------------------------------
 *  即使 index.html 没有显式引用 birthday.js，这里也会自动加载。
 *  等页面 load 后再检查，避免与静态引用重复加载。
 * ================================================================ */
(function () {
    'use strict';
    function loadBirthday() {
        try {
            if (window.Birthday) return;
            var scripts = document.getElementsByTagName('script');
            for (var i = 0; i < scripts.length; i++) {
                if (scripts[i].src && scripts[i].src.indexOf('birthday.js') >= 0) return;
            }
            var s = document.createElement('script');
            s.src = 'js/features/birthday.js';
            s.async = false;
            s.onerror = function () {};
            document.body.appendChild(s);
        } catch (e) {}
    }
    if (document.readyState === 'complete') {
        setTimeout(loadBirthday, 0);
    } else {
        window.addEventListener('load', function () { setTimeout(loadBirthday, 0); });
    }
})();


/* ================================================================
 *  自动加载陪伴模式模块
 *  ----------------------------------------------------------------
 *  即使 index.html 没有显式引用 companion.js，这里也会自动加载。
 * ================================================================ */
(function () {
    'use strict';
    function loadCompanion() {
        try {
            if (window.Companion) return;
            var scripts = document.getElementsByTagName('script');
            for (var i = 0; i < scripts.length; i++) {
                if (scripts[i].src && scripts[i].src.indexOf('companion.js') >= 0) return;
            }
            var s = document.createElement('script');
            s.src = 'js/features/companion.js';
            s.async = false;
            s.onerror = function () {};
            document.body.appendChild(s);
        } catch (e) {}
    }
    if (document.readyState === 'complete') {
        setTimeout(loadCompanion, 0);
    } else {
        window.addEventListener('load', function () { setTimeout(loadCompanion, 0); });
    }
})();

/* ================================================================
 *  每条消息显示发送者名字（像微信）
 * ---------------------------------------------------------------
 *  只依赖 moments.js 注入，不需要改 core.js/listeners.js/index.html。
 *  每条消息气泡上方显示名字：自己 = 我的名字，对方 = 当前对方名字；
 *  连续多条也会显示。开关沿用设置里「每条消息显示名字」的开关（若存在）。
 * ================================================================ */
(function (global) {
    'use strict';

    var STYLE_ID = 'cx-every-name-style';
    var KEY = 'cx_every_name_enabled';
    var _bound = false;

    function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        var st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = '' +
            '.cx-every-name{font-size:11px;font-weight:600;color:var(--accent-color);opacity:.85;margin-bottom:2px;padding:0 2px;line-height:1.3;}' +
            '.message-wrapper.received .cx-every-name{text-align:left;}' +
            '.message-wrapper.sent .cx-every-name{text-align:right;}' +
            'body:not(.cx-every-name-on) .cx-every-name{display:none!important;}' +
            'body.cx-every-name-on .message-content-wrapper>.group-sender-name{display:none!important;}';
        document.head.appendChild(st);
    }

    function enabled() {
        try {
            var v = localStorage.getItem(KEY);
            if (v !== null) return v !== '0';
        } catch (e) {}
        return true;
    }

    function syncUI(on) {
        document.body.classList.toggle('cx-every-name-on', on);
        var pill = document.getElementById('partner-name-chat-pill');
        var knob = document.getElementById('partner-name-chat-knob');
        var status = document.getElementById('partner-name-chat-status');
        if (pill) pill.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
        if (knob) knob.style.right = on ? '3px' : '23px';
        if (status) status.textContent = on
            ? '已开启 — 每条消息上方都显示名字（像微信）'
            : '已关闭 — 每条消息上方不显示名字';
    }

    function nameFor(wrapper) {
        var isUser = wrapper.classList.contains('sent');
        if (isUser) return (typeof settings !== 'undefined' && settings.myName) || '我';
        // 自定义昵称最优先（对方消息）
        if (typeof window.CXPartnerNickname === 'function' && window.CXPartnerNickname()) return window.CXPartnerNickname();
        var existing = wrapper.querySelector('.group-sender-name');
        if (existing && existing.textContent) return existing.textContent;
        if (typeof settings !== 'undefined' && settings.partnerName) return settings.partnerName;
        return '对方';
    }

    function addNames() {
        if (!enabled()) return;
        var container = document.getElementById('chat-container');
        if (!container) return;
        var wrappers = container.querySelectorAll('.message-wrapper');
        for (var i = 0; i < wrappers.length; i++) {
            var w = wrappers[i];
            if (w.classList.contains('system-message') || w.dataset.cxNamed === '1') continue;
            var cw = w.querySelector('.message-content-wrapper');
            if (!cw) continue;
            w.dataset.cxNamed = '1';
            var label = document.createElement('div');
            label.className = 'cx-every-name';
            label.textContent = nameFor(w);
            cw.insertBefore(label, cw.firstChild);
        }
    }

    function bindToggle() {
        var btn = document.getElementById('partner-name-chat-toggle');
        if (!btn) return;
        if (_bound || btn.dataset.cxBound === '1') return;
        _bound = true;
        btn.dataset.cxBound = '1';
        btn.addEventListener('click', function () {
            var on = !enabled();
            try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
            syncUI(on);
            if (on) {
                document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
                document.querySelectorAll('.cx-every-name').forEach(function (e) { e.remove(); });
                addNames();
            } else {
                document.querySelectorAll('.cx-every-name').forEach(function (e) { e.remove(); });
                document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
            }
        });
        syncUI(enabled());
    }

    function start() {
        injectStyle();
        syncUI(enabled());
        var container = document.getElementById('chat-container');
        if (!container) { setTimeout(start, 300); return; }
        try {
            var mo = new MutationObserver(function () { addNames(); });
            mo.observe(container, { childList: true, subtree: true });
        } catch (e) {}
        addNames();
        setInterval(function () { addNames(); bindToggle(); }, 1200);
        bindToggle();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    global.CXEveryName = { refresh: addNames, toggle: function () { document.getElementById('partner-name-chat-toggle') && document.getElementById('partner-name-chat-toggle').click(); } };
})(window);

/* ================================================================
 *  昵称自定义 / 节日祝福 / 消息弹窗（名字+头像）
 * ---------------------------------------------------------------
 *  全部塞在 moments.js 内，不依赖改 core.js / listeners.js / index.html。
 *  存储：localStorage（cx_*），随简单备份走；头像直接读 DOM。
 * ================================================================ */
(function (global) {
    'use strict';

    var NICK_KEY = 'cx_partner_nickname';        // 自定义对方昵称
    var HOLIDAY_ON_KEY = 'cx_holiday_enabled';   // 节日祝福开关
    var HOLIDAY_LOG_KEY = 'cx_holiday_sent';     // 已发送记录 { '2026-02-14': true }
    var HOLIDAY_CUSTOM_KEY = 'cx_holiday_custom';// 自定义节日 [{date:'02-14',name:'',text:''}]

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

    /* 对方显示名：自定义昵称 > settings.partnerName > 对方 */
    function partnerName() {
        var custom = String(lsGet(NICK_KEY, '') || '').trim();
        if (custom) return custom;
        try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {}
        return '对方';
    }
    global.CXPartnerNickname = partnerName;

    function partnerAvatar() {
        try {
            var img = document.querySelector('#partner-avatar img') ||
                      document.querySelector('#partner-avatar-container img') ||
                      (DOMElements && DOMElements.partner && DOMElements.partner.avatar && DOMElements.partner.avatar.querySelector('img'));
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }

    function safeAddMessage(obj) {
        try { if (typeof addMessage === 'function') { addMessage(obj); return true; } } catch (e) {}
        return false;
    }
    function safeNotify(title, body, icon) {
        try { if (typeof global._sendPartnerNotification === 'function') global._sendPartnerNotification(title, body, icon); } catch (e) {}
    }

    /* ---------------- 设置面板界面 ---------------- */
    var modalInited = false;

    function buildModal() {
        if (modalInited || document.getElementById('cx-social-modal')) { modalInited = true; return; }
        modalInited = true;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-social-modal';
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-user-cog"></i><span>昵称 · 节日 · 弹窗</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;">' +

            '    <div style="font-size:13px;font-weight:600;color:var(--text-primary);margin:4px 0 8px;">给对方的昵称</div>' +
            '    <input type="text" id="cx-nick-input" maxlength="16" placeholder="输入你想叫对方的名字" ' +
            '      style="width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid var(--border-color);border-radius:12px;background:var(--primary-bg);color:var(--text-primary);font-size:14px;">' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin:6px 0 16px;">消息名字、输入提示、手机弹窗都会显示这个名字</div>' +

            '    <div id="cx-holiday-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:10px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;color:var(--text-primary);">节日自动祝福</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">每个节日梦角自动发祝福消息过来</div></div>' +
            '      <div id="cx-holiday-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-holiday-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <button id="cx-holiday-test" class="modal-btn modal-btn-secondary" style="width:100%;margin-bottom:8px;"><i class="fas fa-gift"></i> 看看节日祝福长什么样</button>' +

            '    <div style="font-size:13px;font-weight:600;color:var(--text-primary);margin:14px 0 8px;">手机消息弹窗</div>' +
            '    <div id="cx-popup-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:10px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;color:var(--text-primary);">前台也弹横幅</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">即使没进聊天，也会弹窗显示名字和头像</div></div>' +
            '      <div id="cx-popup-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-popup-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <button id="cx-popup-test" class="modal-btn modal-btn-secondary" style="width:100%;margin-bottom:8px;"><i class="fas fa-bell"></i> 测试弹窗（名字+头像）</button>' +
            '    <button id="cx-notif-perm" class="modal-btn modal-btn-primary" style="width:100%;"><i class="fas fa-check"></i> 开启手机通知权限</button>' +
            '    <div id="cx-popup-status" style="font-size:11px;color:var(--text-secondary);margin-top:8px;line-height:1.6;"></div>' +

            '  </div>' +
            '  <div class="modal-buttons">' +
            '    <button id="cx-social-save" class="modal-btn modal-btn-primary"><i class="fas fa-save"></i> 保存</button>' +
            '    <button id="cx-social-close" class="modal-btn modal-btn-secondary">关闭</button>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(m);

        function refresh() {
            var nick = document.getElementById('cx-nick-input');
            if (nick && nick.value === '') nick.placeholder = (typeof settings !== 'undefined' && settings.partnerName) ? ('当前：' + settings.partnerName) : '输入你想叫对方的名字';
            var hOn = lsGet(HOLIDAY_ON_KEY, '1') !== '0';
            var hp = document.getElementById('cx-holiday-pill'), hk = document.getElementById('cx-holiday-knob');
            if (hp) hp.style.background = hOn ? 'var(--accent-color)' : 'var(--border-color)';
            if (hk) hk.style.right = hOn ? '3px' : '23px';
            var pOn = lsGet('cx_popup_foreground', '1') !== '0';
            var pp = document.getElementById('cx-popup-pill'), pk = document.getElementById('cx-popup-knob');
            if (pp) pp.style.background = pOn ? 'var(--accent-color)' : 'var(--border-color)';
            if (pk) pk.style.right = pOn ? '3px' : '23px';
            var st = document.getElementById('cx-popup-status');
            if (st) {
                var perm = ('Notification' in global) ? Notification.permission : 'unsupported';
                st.textContent = '系统通知状态：' + (perm === 'granted' ? '已开启' : perm === 'denied' ? '已拒绝（需在浏览器设置里开启）' : perm === 'unsupported' ? '此浏览器不支持' : '未开启，点上面按钮授权');
            }
        }

        var nickInput = m.querySelector('#cx-nick-input');
        if (nickInput) nickInput.value = lsGet(NICK_KEY, '');

        var ht = m.querySelector('#cx-holiday-toggle');
        if (ht) ht.addEventListener('click', function () {
            lsSet(HOLIDAY_ON_KEY, lsGet(HOLIDAY_ON_KEY, '1') === '0' ? '1' : '0'); refresh();
        });
        var pt = m.querySelector('#cx-popup-toggle');
        if (pt) pt.addEventListener('click', function () {
            lsSet('cx_popup_foreground', lsGet('cx_popup_foreground', '1') === '0' ? '1' : '0'); refresh();
        });

        var saveBtn = m.querySelector('#cx-social-save');
        if (saveBtn) saveBtn.addEventListener('click', function () {
            var val = (nickInput ? nickInput.value : '').trim();
            lsSet(NICK_KEY, val);
            refreshNicknameEverywhere();
            try { if (typeof showNotification === 'function') showNotification('已保存', 'success'); } catch (e) {}
            try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) {}
        });
        var closeBtn = m.querySelector('#cx-social-close');
        if (closeBtn) closeBtn.addEventListener('click', function () {
            try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) {}
        });
        m.addEventListener('click', function (e) { if (e.target === m) { try { hideModal(m); } catch (er) { m.style.display = 'none'; } } });

        var testH = m.querySelector('#cx-holiday-test');
        if (testH) testH.addEventListener('click', function () { sendHolidayGreeting(true); });
        var testP = m.querySelector('#cx-popup-test');
        if (testP) testP.addEventListener('click', function () {
            safeNotify(partnerName(), '这是一条测试消息 ✦（能看到名字和头像就成功啦）', partnerAvatar());
        });
        var permBtn = m.querySelector('#cx-notif-perm');
        if (permBtn) permBtn.addEventListener('click', function () { requestNotifPermission(); setTimeout(refresh, 600); });

        refresh();
    }

    function openModal() {
        buildModal();
        var m = document.getElementById('cx-social-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
        var nick = m.querySelector('#cx-nick-input');
        if (nick) { nick.value = lsGet(NICK_KEY, ''); nick.placeholder = (typeof settings !== 'undefined' && settings.partnerName) ? ('当前：' + settings.partnerName) : '输入你想叫对方的名字'; }
    }

    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-social-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-social-settings';
            card.innerHTML = '<i class="fas fa-user-cog"></i><span>昵称·节日·弹窗</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-social-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-social-function';
            item.innerHTML = '<i class="fas fa-user-cog"></i><span>昵称 · 节日 · 弹窗</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }

    function refreshNicknameEverywhere() {
        if (global.CXEveryName && typeof global.CXEveryName.refresh === 'function') {
            document.querySelectorAll('.message-wrapper').forEach(function (w) { delete w.dataset.cxNamed; });
            global.CXEveryName.refresh();
        }
        try { renderMessages && renderMessages(true); } catch (e) {}
    }

    /* ---------------- 节日祝福 ---------------- */
    var HOLIDAYS = [
        { date: '01-01', name: '元旦',       texts: ['新年快乐呀！新的一年，愿你平安顺遂，我都会陪着你。'] },
        { date: '02-14', name: '情人节',     texts: ['情人节快乐，想和你说，遇见你真好。'] },
        { date: '03-08', name: '妇女节',     texts: ['女神节快乐，你今天一定特别好看。'] },
        { date: '04-01', name: '愚人节',     texts: ['愚人节快乐！刚才是骗你的，才不是呢——我真的很想你。'] },
        { date: '05-01', name: '劳动节',     texts: ['劳动节快乐，今天好好休息，别太累啦。'] },
        { date: '05-20', name: '520',        texts: ['520 快乐，喜欢你这件事，我天天都在说。'] },
        { date: '06-01', name: '儿童节',     texts: ['儿童节快乐，愿你永远保有一颗童心，无忧无虑。'] },
        { date: '08-15', name: '七夕',       texts: ['七夕快乐，今天这个日子，刚好适合说想你。'] },
        { date: '09-10', name: '教师节',     texts: ['教师节快乐，也谢谢你教会我那么多。'] },
        { date: '10-01', name: '国庆节',     texts: ['国庆快乐，愿你假期舒舒服服，玩得开心。'] },
        { date: '10-31', name: '万圣节',     texts: ['万圣节快乐！不给糖就……陪我聊会儿天吧。'] },
        { date: '11-11', name: '双十一',     texts: ['双十一快乐，买东西别冲动，需要什么跟我说。'] },
        { date: '12-24', name: '平安夜',     texts: ['平安夜快乐，愿你今夜平安，好梦。'] },
        { date: '12-25', name: '圣诞节',     texts: ['圣诞快乐，愿你像收到礼物一样，天天都有小惊喜。'] }
    ];

    function todayKey() {
        var d = new Date();
        return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function fullDateKey() { return new Date().toISOString().slice(0, 10); }

    function findHoliday() {
        var key = todayKey();
        var list = HOLIDAYS.slice();
        try { var c = JSON.parse(lsGet(HOLIDAY_CUSTOM_KEY, '[]')); if (c && c.length) list = list.concat(c); } catch (e) {}
        for (var i = 0; i < list.length; i++) {
            var h = list[i];
            if (h && h.date === key) return h;
        }
        return null;
    }

    function pickText(h) {
        if (h && h.text && String(h.text).trim()) return String(h.text).trim();
        if (h && h.texts && h.texts.length) return h.texts[Math.floor(Math.random() * h.texts.length)];
        return (h ? h.name : '节日') + '快乐呀，今天也要开开心心的 ✦';
    }

    function sendHolidayGreeting(force) {
        var h = findHoliday();
        if (!h && !force) return;
        if (!force) {
            if (lsGet(HOLIDAY_ON_KEY, '1') === '0') return;
            var log = {};
            try { log = JSON.parse(lsGet(HOLIDAY_LOG_KEY, '{}')) || {}; } catch (e) {}
            if (log[fullDateKey()]) return;
            log[fullDateKey()] = true;
            lsSet(HOLIDAY_LOG_KEY, JSON.stringify(log));
        }
        var demo = { name: '节日', texts: ['节日快乐呀，今天也要开开心心的 ✦'] };
        var target = h || demo;
        var text = pickText(target);
        var nm = partnerName();
        safeAddMessage({
            id: Date.now(), sender: nm, text: text, timestamp: new Date(),
            status: 'received', favorited: false, note: null, type: 'normal'
        });
        safeNotify(nm, '【' + target.name + '】' + text, partnerAvatar());
    }

    function checkHolidayOnLoad() {
        setTimeout(function () { sendHolidayGreeting(false); }, 4500);
    }

    /* ---------------- 通知权限 & 弹窗增强 ---------------- */
    function requestNotifPermission() {
        if (!('Notification' in global)) {
            try { if (typeof showNotification === 'function') showNotification('此浏览器不支持系统通知', 'warning'); } catch (e) {}
            return;
        }
        function onGranted() {
            lsSet('notifEnabled', '1');
            try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
            try {
                if (global.CXWebNotify && typeof global.CXWebNotify.testSystem === 'function') {
                    global.CXWebNotify.testSystem();
                } else if (global.CXSysNotify) {
                    global.CXSysNotify.show(partnerName(), '消息提醒已开启 ✦', { icon: partnerAvatar() });
                }
            } catch (e) {}
            try { if (typeof showNotification === 'function') showNotification('系统通知已开启', 'success'); } catch (e) {}
        }
        if (Notification.permission === 'granted') { onGranted(); return; }
        try {
            Notification.requestPermission().then(function (perm) {
                if (perm === 'granted') onGranted();
                else {
                    try { if (typeof showNotification === 'function') showNotification('未授权通知，弹窗可能不会显示', 'warning'); } catch (e) {}
                }
            });
        } catch (e) {}
    }

    /* 增强 _sendPartnerNotification：前台也弹、名字头像都显示 */
    function installNotifyOverride() {
        var original = global._sendPartnerNotification;
        global._sendPartnerNotification = function (title, body, icon) {
            var name = partnerName() || title || '对方';
            var avatar = icon || partnerAvatar();
            var text = body || '发来一条新消息';

            // 站内横幅：不依赖浏览器通知权限，前台也能看到名字+头像
            try {
                if (lsGet('cx_popup_foreground', '1') !== '0' && !document.hidden) {
                    showInlineBanner(name, text, avatar);
                }
            } catch (e) {}

            // 系统通知：手机通知栏（安卓 Chrome 需走 Service Worker；前台只弹页内横幅）
            try {
                var wn = global.CXWebNotify;
                if (wn && typeof wn.setMediaMeta === 'function') wn.setMediaMeta(text);
                if (lsGet('notifEnabled', '1') === '0') return;
                if (!('Notification' in global) || Notification.permission !== 'granted') return;
                if (!document.hidden) return;
                var sysName = (wn && typeof wn.getName === 'function') ? wn.getName() : name;
                var sysAvatar = (wn && typeof wn.getAvatar === 'function') ? wn.getAvatar() : avatar;
                if (wn && typeof wn.sendSystem === 'function') {
                    wn.sendSystem(text, sysName, sysAvatar);
                } else if (global.CXSysNotify) {
                    global.CXSysNotify.show(sysName, text, { icon: sysAvatar });
                }
            } catch (e) {}
        };
        if (typeof original !== 'function') requestNotifPermission();
    }

    function showInlineBanner(name, text, avatar) {
        var id = 'cx-inline-banner';
        var el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%) translateY(-120%);z-index:99999;display:flex;align-items:center;gap:10px;min-width:230px;max-width:88vw;padding:9px 14px 9px 9px;border-radius:16px;background:var(--secondary-bg,#fff);color:var(--text-primary,#222);box-shadow:0 8px 30px rgba(0,0,0,.22);border:1px solid var(--border-color,#ddd);transition:transform .32s cubic-bezier(.2,.9,.3,1.2);font-family:var(--font-family);cursor:pointer;';
            document.body.appendChild(el);
        }
        var th = null;
        try { if (global.CXWebNotify && typeof global.CXWebNotify.cardTheme === 'function') th = global.CXWebNotify.cardTheme(); } catch (e) {}
        el.style.background = th ? th.bg : 'var(--secondary-bg,#fff)';
        el.style.color = th ? th.fg : 'var(--text-primary,#222)';
        el.style.borderColor = th ? th.border : 'var(--border-color,#ddd)';
        var subColor = th ? th.sub : 'var(--text-secondary,#888)';
        el.innerHTML = '' +
            (avatar ? '<img src="' + avatar + '" style="width:38px;height:38px;border-radius:50%;object-fit:cover;flex-shrink:0;">' : '<div style="width:38px;height:38px;border-radius:50%;background:var(--accent-color);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0;">' + String(name).charAt(0) + '</div>') +
            '<div style="min-width:0;flex:1;"><div style="font-size:13px;font-weight:700;line-height:1.3;">' + escHtml(name) + '</div>' +
            '<div style="font-size:12px;color:' + subColor + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.5;">' + escHtml(text) + '</div></div>';
        el.onclick = function () { hideBanner(); try { global.focus && global.focus(); } catch (e) {} };
        requestAnimationFrame(function () { el.style.transform = 'translateX(-50%) translateY(0)'; });
        clearTimeout(showInlineBanner._t);
        showInlineBanner._t = setTimeout(hideBanner, 4200);
    }
    function hideBanner() {
        var el = document.getElementById('cx-inline-banner');
        if (el) el.style.transform = 'translateX(-50%) translateY(-120%)';
    }
    function escHtml(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    /* ---------------- 启动 ---------------- */
    function boot() {
        addMenuEntry();
        installNotifyOverride();
        checkHolidayOnLoad();
        setInterval(function () { addMenuEntry(); }, 2000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXSocial = {
        open: openModal,
        partnerName: partnerName,
        testHoliday: function () { sendHolidayGreeting(true); },
        testPopup: function () { safeNotify(partnerName(), '这是一条测试消息 ✦', partnerAvatar()); },
        requestPermission: requestNotifPermission
    };
})(window);

/* ================================================================
 *  关掉网页也能收消息（微信云端推送 · Server酱）· 设置面板
 * ---------------------------------------------------------------
 *  通过 Server酱 把消息推送到微信（不用装任何 App）。
 *  SendKey 只存在 GitHub Secrets（SERVERCHAN_SENDKEY），公开代码里看不到。
 *  定时推送由 GitHub Actions（milk-push.yml）在云端执行，每天 4 条。
 * ================================================================ */
(function (global) {
    'use strict';

    var ACTIONS_URL = 'https://github.com/Gxy-22/milk/actions';
    var mInited = false;

    function buildModal() {
        if (mInited || document.getElementById('cx-cloud-modal')) { mInited = true; return; }
        mInited = true;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-cloud-modal';
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-cloud"></i><span>关掉网页也收消息</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;font-size:13px;color:var(--text-primary);line-height:1.7;">' +
            '    <div style="background:rgba(var(--accent-color-rgb),0.08);border:1px solid rgba(var(--accent-color-rgb),0.2);border-radius:12px;padding:12px 14px;margin-bottom:14px;">' +
            '      开启后，就算网页完全关掉，梦角也会每天给你发消息，直接推到你<b>微信</b>（微信通知一定会弹出来）。' +
            '    </div>' +

            '    <div style="font-weight:600;margin-bottom:6px;">① 微信扫码拿 SendKey</div>' +
            '    <div style="color:var(--text-secondary);font-size:12px;margin-bottom:14px;">' +
            '      手机打开 <b style="color:var(--accent-color);">sct.ftqq.com</b>，微信扫码登录，在「SendKey」页复制那串 <b>SCT 开头</b> 的字符。' +
            '    </div>' +

            '    <div style="font-weight:600;margin-bottom:6px;">② 存进 GitHub Secrets（公开代码里看不到）</div>' +
            '    <div style="color:var(--text-secondary);font-size:12px;margin-bottom:14px;">' +
            '      打开仓库 <b>Settings → Secrets and variables → Actions</b>，点 <b>New repository secret</b>：<br>' +
            '      Name 填 <b style="color:var(--accent-color);">SERVERCHAN_SENDKEY</b>，值粘贴那串 SendKey。' +
            '    </div>' +

            '    <div style="font-weight:600;margin-bottom:6px;">③ 测试一下</div>' +
            '    <button id="cx-cloud-test" class="modal-btn modal-btn-primary" style="width:100%;margin-bottom:8px;"><i class="fas fa-paper-plane"></i> 打开 Actions 手动运行一次</button>' +
            '    <div id="cx-cloud-status" style="font-size:12px;color:var(--text-secondary);min-height:18px;"></div>' +

            '    <div style="margin-top:16px;padding-top:12px;border-top:1px dashed var(--border-color);font-size:11.5px;color:var(--text-secondary);">' +
            '      定时推送由云端免费任务每天 4 条（早 / 中 / 晚 / 睡前）发到微信，免费额度每天 5 条。若收不到，请确认：SendKey 已按名字 <b>SERVERCHAN_SENDKEY</b> 存进 Secrets、推送文件（milk-push.yml）已上传到仓库 <b>.github/workflows/</b> 目录。' +
            '    </div>' +
            '  </div>' +
            '  <div class="modal-buttons"><button id="cx-cloud-close" class="modal-btn modal-btn-secondary">关闭</button></div>' +
            '</div>';
        document.body.appendChild(m);

        var testBtn = m.querySelector('#cx-cloud-test');
        if (testBtn) testBtn.addEventListener('click', function () {
            var s = m.querySelector('#cx-cloud-status');
            if (s) s.textContent = '在打开的页面点「Run workflow」→ 再点绿色按钮，几秒后微信就会收到一条测试消息';
            try { window.open(ACTIONS_URL, '_blank'); } catch (e) {}
        });
        var closeBtn = m.querySelector('#cx-cloud-close');
        if (closeBtn) closeBtn.addEventListener('click', function () {
            try { hideModal(m); } catch (e) { m.style.display = 'none'; }
        });
        m.addEventListener('click', function (e) { if (e.target === m) { try { hideModal(m); } catch (er) { m.style.display = 'none'; } } });
    }

    function openModal() {
        buildModal();
        var m = document.getElementById('cx-cloud-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
    }

    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-cloud-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-cloud-settings';
            card.innerHTML = '<i class="fas fa-cloud"></i><span>关掉也收消息</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-cloud-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-cloud-function';
            item.innerHTML = '<i class="fas fa-cloud"></i><span>关掉网页也收消息（微信）</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }

    function boot() {
        addMenuEntry();
        setInterval(addMenuEntry, 2000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXCloud = { open: openModal, actionsUrl: ACTIONS_URL };
})(window);

/* ================================================================
 *  每日天气提醒 · 可定位 · 梦角穿衣/防晒关怀
 * ---------------------------------------------------------------
 *  免费 Open-Meteo API（无需 key）。每天首次进入自动获取天气，
 *  弹横幅（头像+昵称+内容）并发一条梦角消息。可手动选城市或自动定位。
 * ================================================================ */
(function (global) {
    'use strict';

    var ON_KEY = 'cx_weather_on';          // 开关：1/0
    var CITY_KEY = 'cx_weather_city';      // {name,lat,lon} 手动选择的城市
    var DATE_KEY = 'cx_weather_date';      // 上次提醒日期 YYYY-MM-DD
    var CACHE_KEY = 'cx_weather_cache';    // 最近一次天气数据 {data,ts}
    var inited = false, fetchedToday = false;

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function dateKey() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
    function enabled() { return lsGet(ON_KEY, '1') !== '0'; }
    function nick() { try { if (typeof global.CXPartnerNickname === 'function' && global.CXPartnerNickname()) return global.CXPartnerNickname(); } catch (e) {} try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {} return '梦角'; }
    function avatar() {
        try {
            var img = document.querySelector('#partner-avatar img') || document.querySelector('#partner-avatar-container img');
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

    // 常用城市经纬度（手动选择用）
    var CITIES = [
        { name: '北京', lat: 39.9042, lon: 116.4074 },
        { name: '上海', lat: 31.2304, lon: 121.4737 },
        { name: '广州', lat: 23.1291, lon: 113.2644 },
        { name: '深圳', lat: 22.5431, lon: 114.0579 },
        { name: '杭州', lat: 30.2741, lon: 120.1551 },
        { name: '成都', lat: 30.5728, lon: 104.0668 },
        { name: '重庆', lat: 29.5630, lon: 106.5516 },
        { name: '武汉', lat: 30.5928, lon: 114.3055 },
        { name: '西安', lat: 34.3416, lon: 108.9398 },
        { name: '南京', lat: 32.0603, lon: 118.7969 },
        { name: '天津', lat: 39.3434, lon: 117.3616 },
        { name: '长沙', lat: 28.2282, lon: 112.9388 },
        { name: '郑州', lat: 34.7466, lon: 113.6254 },
        { name: '青岛', lat: 36.0671, lon: 120.3826 },
        { name: '厦门', lat: 24.4798, lon: 118.0894 },
        { name: '昆明', lat: 25.0389, lon: 102.7183 },
        { name: '中国香港', lat: 22.3193, lon: 114.1694 },
        { name: '中国台北', lat: 25.0330, lon: 121.5654 }
    ];

    // WMO 天气代码 -> 中文 + 图标
    function weatherInfo(code) {
        code = Number(code);
        if (code === 0) return { label: '晴', icon: '☀️' };
        if (code === 1) return { label: '大部晴朗', icon: '🌤️' };
        if (code === 2) return { label: '多云', icon: '⛅' };
        if (code === 3) return { label: '阴', icon: '☁️' };
        if (code === 45 || code === 48) return { label: '有雾', icon: '🌫️' };
        if (code >= 51 && code <= 57) return { label: '毛毛雨', icon: '🌦️' };
        if (code >= 61 && code <= 67) return { label: '下雨', icon: '🌧️' };
        if (code >= 71 && code <= 77) return { label: '下雪', icon: '🌨️' };
        if (code >= 80 && code <= 82) return { label: '阵雨', icon: '🌦️' };
        if (code >= 85 && code <= 86) return { label: '阵雪', icon: '🌨️' };
        if (code >= 95) return { label: '雷阵雨', icon: '⛈️' };
        return { label: '天气多变', icon: '🌈' };
    }

    // 依据天气生成梦角关怀语
    function buildCare(info, temp, max, min) {
        var t = Math.round(temp), hi = Math.round(max), lo = Math.round(min);
        var lines = [];
        var label = info.label, icon = info.icon;
        if (/雷/.test(label)) {
            lines.push('今天有雷阵雨，出门记得带伞，打雷了就快回家，别让我担心。');
        } else if (/雪/.test(label)) {
            lines.push('下雪啦，好冷的样子，一定多穿点、戴上手套帽子，别冻着。');
        } else if (/雨/.test(label)) {
            lines.push('今天有雨，记得带伞呀，路滑慢点走，别淋湿了。');
        } else if (/雾/.test(label)) {
            lines.push('今天雾蒙蒙的，出门当心路滑，开车的话慢一点哦。');
        } else if (/阴/.test(label)) {
            lines.push('今天天色阴沉，早晚可能凉，带件外套准没错。');
        } else if (/多云/.test(label)) {
            lines.push('今天多云，太阳时隐时现，早晚凉就加件外套。');
        } else {
            // 晴 / 大部晴朗
            if (hi >= 30) lines.push('今天大太阳，最高 ' + hi + '°，出门一定涂防晒、带遮阳伞，多喝水呀。');
            else if (hi >= 22) lines.push('今天天气晴朗，暖洋洋的，很适合出门，别晒太久就好。');
            else lines.push('今天有太阳，最高 ' + hi + '°，太阳底下暖和，但早晚还冷，多穿点。');
        }
        if (lo <= 5) lines.push('最低才 ' + lo + '°，记得多穿点，暖暖的才不生病。');
        else if (lo <= 12) lines.push('早晚有点凉（最低 ' + lo + '°），加件薄外套。');
        return icon + ' 今天' + label + '，' + t + '°（' + lo + '°~' + hi + '°）。' + lines.join('');
    }

    // 拉取天气：优先手动城市 -> 浏览器定位 -> 默认北京
    function fetchWeather(cb) {
        var city = null;
        try { city = JSON.parse(lsGet(CITY_KEY, 'null')); } catch (e) {}
        function request(lat, lon, name) {
            var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
                '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min' +
                '&timezone=auto&forecast_days=1';
            fetch(url).then(function (r) { return r.json(); }).then(function (j) {
                var cur = j && j.current, day = j && j.daily;
                if (!cur || typeof cur.temperature_2m !== 'number') throw new Error('bad data');
                var info = weatherInfo(cur.weather_code);
                var result = {
                    name: name || '当前位置', label: info.label, icon: info.icon,
                    temp: cur.temperature_2m,
                    max: day && day.temperature_2m_max ? day.temperature_2m_max[0] : cur.temperature_2m,
                    min: day && day.temperature_2m_min ? day.temperature_2m_min[0] : cur.temperature_2m,
                    code: cur.weather_code
                };
                result.care = buildCare(info, result.temp, result.max, result.min);
                lsSet(CACHE_KEY, JSON.stringify({ data: result, ts: Date.now() }));
                cb(result);
            }).catch(function () { cb(null); });
        }
        if (city && typeof city.lat === 'number' && typeof city.lon === 'number') {
            request(city.lat, city.lon, city.name); return;
        }
        // 尝试浏览器定位
        if (navigator.geolocation) {
            try {
                navigator.geolocation.getCurrentPosition(function (pos) {
                    request(pos.coords.latitude, pos.coords.longitude, '当前位置');
                }, function () {
                    request(39.9042, 116.4074, '北京');
                }, { timeout: 6000, maximumAge: 3600000 });
                return;
            } catch (e) {}
        }
        request(39.9042, 116.4074, '北京');
    }

    function addPartnerMessage(text) {
        try {
            if (typeof addMessage === 'function') {
                addMessage({
                    id: Date.now(), sender: nick(), text: text, timestamp: new Date(),
                    status: 'received', favorited: false, note: null, type: 'normal'
                });
                return;
            }
            if (typeof messages !== 'undefined') {
                messages.push({ id: Date.now(), sender: nick(), text: text, timestamp: new Date(), status: 'received', type: 'normal' });
                if (typeof renderMessages === 'function') renderMessages(true);
            }
        } catch (e) {}
    }

    function banner(text) {
        var name = nick(), av = avatar();
        try { if (typeof global._sendPartnerNotification === 'function') { global._sendPartnerNotification(name, text, av); return; } } catch (e) {}
        // 兜底横幅
        var el = document.getElementById('cx-weather-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-weather-banner';
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 8px);left:50%;transform:translateX(-50%) translateY(-120%);z-index:99999;max-width:88vw;padding:10px 14px;border-radius:14px;background:var(--secondary-bg,#fff);color:var(--text-primary,#222);box-shadow:0 8px 30px rgba(0,0,0,.22);border:1px solid var(--border-color,#ddd);font-size:13px;transition:transform .32s;';
            document.body.appendChild(el);
        }
        el.textContent = name + '：' + text;
        requestAnimationFrame(function () { el.style.transform = 'translateX(-50%) translateY(0)'; });
        setTimeout(function () { el.style.transform = 'translateX(-50%) translateY(-120%)'; }, 5000);
    }

    function doRemind(force) {
        if (!enabled() && !force) return;
        var today = dateKey();
        if (!force && fetchedToday) return;
        if (!force && lsGet(DATE_KEY, '') === today) { fetchedToday = true; return; }
        var cached = null;
        try { var c = JSON.parse(lsGet(CACHE_KEY, 'null')); if (c && c.data && Date.now() - c.ts < 3600000) cached = c.data; } catch (e) {}
        function apply(w) {
            if (!w) return;
            fetchedToday = true;
            lsSet(DATE_KEY, today);
            banner(w.care);
            setTimeout(function () { addPartnerMessage(w.care); }, 900);
        }
        if (cached) { apply(cached); fetchWeather(function (w) { if (w) lsSet(CACHE_KEY, JSON.stringify({ data: w, ts: Date.now() })); }); }
        else fetchWeather(apply);
    }

    /* ---------------- 设置面板 ---------------- */
    function buildModal() {
        if (document.getElementById('cx-weather-modal')) return;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-weather-modal';
        var opts = CITIES.map(function (c) { return '<option value="' + c.lat + ',' + c.lon + '" data-name="' + esc(c.name) + '">' + esc(c.name) + '</option>'; }).join('');
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-sun"></i><span>每日天气提醒</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;font-size:13px;color:var(--text-primary);line-height:1.7;">' +
            '    <div id="cx-wx-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:14px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;">每天自动提醒天气</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">每天首次进入，梦角弹窗提醒穿衣 / 防晒 / 带伞</div></div>' +
            '      <div id="cx-wx-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-wx-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">选择城市（不选则自动定位）</div>' +
            '    <select id="cx-wx-city" style="width:100%;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:8px;">' +
            '      <option value="">📍 自动定位（当前位置）</option>' + opts +
            '    </select>' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin-bottom:14px;">选了城市就固定用该城市天气；选「自动定位」会请求手机定位权限。</div>' +
            '    <button id="cx-wx-test" class="modal-btn modal-btn-primary" style="width:100%;margin-bottom:8px;"><i class="fas fa-cloud-sun"></i> 看看今天的提醒</button>' +
            '    <div id="cx-wx-status" style="font-size:12px;color:var(--text-secondary);min-height:18px;line-height:1.6;"></div>' +
            '  </div>' +
            '  <div class="modal-buttons"><button id="cx-wx-close" class="modal-btn modal-btn-secondary">关闭</button></div>' +
            '</div>';
        document.body.appendChild(m);

        var sel = m.querySelector('#cx-wx-city');
        var saved = null;
        try { saved = JSON.parse(lsGet(CITY_KEY, 'null')); } catch (e) {}
        if (saved && saved.lat) {
            var found = false;
            Array.prototype.forEach.call(sel.options, function (o) { if (o.value === saved.lat + ',' + saved.lon) { sel.value = o.value; found = true; } });
            if (!found) { var op = document.createElement('option'); op.value = saved.lat + ',' + saved.lon; op.textContent = saved.name || '自定义位置'; op.selected = true; sel.appendChild(op); }
        }
        function paint() {
            var on = enabled();
            var p = m.querySelector('#cx-wx-pill'), k = m.querySelector('#cx-wx-knob');
            if (p) p.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
            if (k) k.style.right = on ? '3px' : '23px';
        }
        paint();
        m.querySelector('#cx-wx-toggle').addEventListener('click', function () {
            lsSet(ON_KEY, enabled() ? '0' : '1'); paint();
        });
        sel.addEventListener('change', function () {
            var v = sel.value;
            if (!v) { lsSet(CITY_KEY, ''); m.querySelector('#cx-wx-status').textContent = '已设为自动定位，下次会请求定位权限。'; return; }
            var parts = v.split(',');
            var name = sel.selectedOptions && sel.selectedOptions[0] ? sel.selectedOptions[0].getAttribute('data-name') : '所选城市';
            lsSet(CITY_KEY, JSON.stringify({ name: name, lat: parseFloat(parts[0]), lon: parseFloat(parts[1]) }));
            m.querySelector('#cx-wx-status').textContent = '已选择：' + name + '，下次进入按此城市提醒。';
        });
        m.querySelector('#cx-wx-test').addEventListener('click', function () {
            var st = m.querySelector('#cx-wx-status'); st.textContent = '正在获取天气…';
            lsSet(CACHE_KEY, '');
            fetchWeather(function (w) {
                if (!w) { st.textContent = '获取失败，请检查网络后重试。'; return; }
                st.textContent = '已发送提醒 ✓ ' + w.name + ' ' + w.icon + w.label + ' ' + Math.round(w.temp) + '°';
                banner(w.care);
            });
        });
        m.querySelector('#cx-wx-close').addEventListener('click', function () { try { hideModal(m); } catch (e) { m.style.display = 'none'; } });
        m.addEventListener('click', function (e) { if (e.target === m) { try { hideModal(m); } catch (er) { m.style.display = 'none'; } } });
        // 显示缓存天气
        try { var c = JSON.parse(lsGet(CACHE_KEY, 'null')); if (c && c.data) m.querySelector('#cx-wx-status').textContent = '最近天气：' + c.data.name + ' ' + c.data.icon + c.data.label + ' ' + Math.round(c.data.temp) + '°'; } catch (e) {}
    }
    function openModal() {
        buildModal();
        var m = document.getElementById('cx-weather-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
    }
    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-weather-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-weather-settings';
            card.innerHTML = '<i class="fas fa-sun"></i><span>天气提醒</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-weather-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-weather-function';
            item.innerHTML = '<i class="fas fa-sun"></i><span>每日天气提醒</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }
    function boot() {
        addMenuEntry();
        setInterval(addMenuEntry, 2000);
        setTimeout(function () { doRemind(false); }, 5000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) doRemind(false); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXWeather = {
        open: openModal,
        remindNow: function () { doRemind(true); },
        test: function () { fetchWeather(function (w) { if (w) banner(w.care); }); }
    };
})(window);

/* ================================================================
 *  内置精选音效包 (cx-sfx)
 * ---------------------------------------------------------------
 *  只依赖 moments.js 单文件。用 OfflineAudioContext 把一段段“配方”
 *  合成为真实的 WAV(data URL)，写进各音效类别的 customSoundUrl，
 *  于是现有 playSound() 会走 `new Audio(url)` 分支播放，声音远比
 *  原来的单音蜂鸣好听（多音符旋律 + 泛音 + 衰减包络）。
 *  设置页 4 个下拉框会多出一个「内置精选」分组，选中即试听、随备份走。
 * ================================================================ */
(function (global) {
    'use strict';

    /* 每个配方：一组音符 [频率(Hz), 相对起始秒, 时长秒, 波形, 音量] */
    var SFX = {
        sfx_chime: {
            name: '🌸 风铃轻响',
            notes: [[1318.5, 0, 0.9, 'sine', 0.5], [1760, 0.08, 0.8, 'sine', 0.34],
                    [2093, 0.16, 0.7, 'sine', 0.24], [2637, 0.26, 0.6, 'sine', 0.14]]
        },
        sfx_piano: {
            name: '🎹 温柔钢琴',
            notes: [[523.25, 0, 0.7, 'triangle', 0.5], [659.25, 0.13, 0.7, 'triangle', 0.42],
                    [783.99, 0.26, 0.8, 'triangle', 0.36], [1046.5, 0.4, 0.9, 'sine', 0.2]]
        },
        sfx_marimba: {
            name: '🎵 木琴跳跃',
            notes: [[659.25, 0, 0.35, 'triangle', 0.5], [880, 0.1, 0.35, 'triangle', 0.44],
                    [1174.66, 0.2, 0.4, 'triangle', 0.34], [1567.98, 0.3, 0.5, 'sine', 0.2]]
        },
        sfx_droplet: {
            name: '💧 清透水滴',
            notes: [[1046.5, 0, 0.18, 'sine', 0.55], [1567.98, 0.09, 0.3, 'sine', 0.35],
                    [2093, 0.18, 0.45, 'sine', 0.18]]
        },
        sfx_star: {
            name: '✨ 星光闪烁',
            notes: [[1046.5, 0, 0.5, 'sine', 0.4], [1567.98, 0.12, 0.5, 'sine', 0.36],
                    [2093, 0.24, 0.6, 'sine', 0.3], [2637, 0.36, 0.7, 'sine', 0.2],
                    [3136, 0.46, 0.7, 'sine', 0.12]]
        },
        sfx_bell: {
            name: '🔔 甜蜜叮咚',
            notes: [[783.99, 0, 0.6, 'sine', 0.5], [987.77, 0.16, 0.75, 'sine', 0.42],
                    [1318.5, 0.34, 0.9, 'sine', 0.28]]
        },
        sfx_bubble: {
            name: '🫧 泡泡俏皮',
            notes: [[523.25, 0, 0.16, 'sine', 0.45], [698.46, 0.09, 0.16, 'sine', 0.42],
                    [880, 0.18, 0.3, 'sine', 0.34], [1046.5, 0.27, 0.45, 'triangle', 0.16]]
        },
        sfx_soft: {
            name: '☁️ 柔和双音',
            notes: [[659.25, 0, 0.5, 'sine', 0.42], [830.61, 0.18, 0.7, 'sine', 0.3],
                    [659.25, 0.42, 0.6, 'sine', 0.16]]
        }
    };

    var cache = {};   // id -> dataURL（会话内缓存，避免重复合成）

    function totalDur(notes) {
        var t = 0;
        notes.forEach(function (n) { t = Math.max(t, n[1] + n[2]); });
        return t + 0.12;
    }

    // 串行渲染队列：多个 OfflineAudioContext 同时渲染会互相抢资源导致个别失败
    var renderQueue = Promise.resolve();
    // 用离线音频上下文把配方渲染成 WAV 的 data URL（对外入口，排队执行）
    function synth(id) {
        if (cache[id]) return Promise.resolve(cache[id]);
        if (!SFX[id]) return Promise.resolve('');
        renderQueue = renderQueue.then(function () { return doSynth(id); }).catch(function () { return ''; });
        return renderQueue;
    }

    function doSynth(id) {
        if (cache[id]) return Promise.resolve(cache[id]);
        var recipe = SFX[id];
        if (!recipe) return Promise.resolve('');
        var OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
        if (!OAC) return Promise.resolve('');
        try {
            var sr = 22050; // 通知音够用，体积减半
            var dur = totalDur(recipe.notes);
            var ctx = new OAC(1, Math.ceil(sr * dur), sr);
            var master = ctx.createGain();
            master.gain.value = 0.9;
            master.connect(ctx.destination);
            recipe.notes.forEach(function (n) {
                var freq = n[0], start = n[1], len = n[2], type = n[3] || 'sine', vol = n[4] || 0.3;
                var osc = ctx.createOscillator();
                var g = ctx.createGain();
                osc.type = type;
                osc.frequency.setValueAtTime(freq, start);
                // 轻微上扬，听起来更“活”
                osc.frequency.exponentialRampToValueAtTime(freq * 1.008, start + len);
                g.gain.setValueAtTime(0.0001, start);
                g.gain.exponentialRampToValueAtTime(vol, start + 0.012);
                g.gain.exponentialRampToValueAtTime(0.0001, start + len);
                osc.connect(g);
                g.connect(master);
                osc.start(start);
                osc.stop(start + len + 0.02);
                // 叠一层高八度泛音，音色更亮
                var osc2 = ctx.createOscillator();
                var g2 = ctx.createGain();
                osc2.type = 'sine';
                osc2.frequency.setValueAtTime(freq * 2, start);
                g2.gain.setValueAtTime(0.0001, start);
                g2.gain.exponentialRampToValueAtTime(vol * 0.18, start + 0.012);
                g2.gain.exponentialRampToValueAtTime(0.0001, start + len * 0.8);
                osc2.connect(g2);
                g2.connect(master);
                osc2.start(start);
                osc2.stop(start + len + 0.02);
            });
            return ctx.startRendering().then(function (buf) {
                var url = encodeWav(buf.getChannelData(0), sr);
                cache[id] = url;
                return url;
            }).catch(function () { return ''; });
        } catch (e) { return Promise.resolve(''); }
    }

    function encodeWav(samples, sampleRate) {
        var n = samples.length;
        var buffer = new ArrayBuffer(44 + n * 2);
        var view = new DataView(buffer);
        function str(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); }
        str(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
        str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
        view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
        view.setUint16(34, 16, true); str(36, 'data'); view.setUint32(40, n * 2, true);
        var off = 44;
        for (var i = 0; i < n; i++) {
            var s = Math.max(-1, Math.min(1, samples[i]));
            view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            off += 2;
        }
        var bytes = new Uint8Array(buffer);
        var bin = '';
        var chunk = 0x8000;
        for (var j = 0; j < bytes.length; j += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(j, j + chunk));
        }
        return 'data:audio/wav;base64,' + global.btoa(bin);
    }

    /* 4 个类别：下拉框 id -> 设置里存 URL 的键名 */
    var CATS = [
        { sel: 'sound-my-send-preset', urlKey: 'mySendCustomSoundUrl' },
        { sel: 'sound-partner-message-preset', urlKey: 'partnerMessageCustomSoundUrl' },
        { sel: 'sound-my-poke-preset', urlKey: 'myPokeCustomSoundUrl' },
        { sel: 'sound-partner-poke-preset', urlKey: 'partnerPokeCustomSoundUrl' }
    ];

    function save() { try { if (typeof saveData === 'function') saveData(); } catch (e) {} }
    function notify(m) { try { if (typeof showNotification === 'function') showNotification(m, 'success'); } catch (e) {} }

    // 往下拉框追加“内置精选”分组（只做一次）
    function injectOptions() {
        CATS.forEach(function (cat) {
            var el = document.getElementById(cat.sel);
            if (!el || el.querySelector('optgroup[data-cx-sfx]')) return;
            var grp = document.createElement('optgroup');
            grp.setAttribute('data-cx-sfx', '1');
            grp.label = '内置精选 · 更好听';
            Object.keys(SFX).forEach(function (id) {
                var o = document.createElement('option');
                o.value = id;
                o.textContent = SFX[id].name;
                grp.appendChild(o);
            });
            el.appendChild(grp);
            el.addEventListener('change', function () {
                var v = el.value;
                if (SFX[v]) {
                    synth(v).then(function (url) {
                        if (!url) { notify('音效生成失败，请重试'); return; }
                        if (typeof settings === 'undefined' || !settings) return;
                        settings[cat.urlKey] = url;
                        save();
                        // 生成完成后试听一次
                        try { if (typeof playSound === 'function') playSound(categoryOf(cat.sel)); } catch (e) {}
                    });
                } else {
                    // 选回内置旧音效/无音效/kakaotalk → 清掉本类别的自定义 URL
                    if (typeof settings !== 'undefined' && settings && settings[cat.urlKey]) {
                        // 仅清除由本包写入的 data URL，避免动到用户自己上传的 mp3/base64
                        var cur = String(settings[cat.urlKey] || '');
                        if (Object.keys(cache).some(function (id) { return cache[id] === cur; }) ||
                            cur.indexOf('data:audio/wav;base64,') === 0) {
                            settings[cat.urlKey] = '';
                            save();
                        }
                    }
                }
            });
        });
    }

    function categoryOf(sel) {
        if (sel === 'sound-my-send-preset') return 'my_send';
        if (sel === 'sound-partner-message-preset') return 'partner_message';
        if (sel === 'sound-my-poke-preset') return 'my_poke';
        return 'partner_poke';
    }

    // 用户之前已选的精选音效，其 data URL 已直接存在 settings 里，playSound 可直接使用，
    // 这里无需重新合成（避免启动瞬间排队 8 个渲染任务抢占资源）。
    function adoptExisting() { /* no-op：保留占位，避免改动调用处 */ }

    // 首次启用：为没有自定义音频的类别自动换上精选音效（只做一次）
    // 串行 + 失败重试：页面刚加载时音频子系统未就绪，首个渲染可能失败
    var INIT_KEY = 'cx_sfx_applied_v1';
    function autoApplyOnce() {
        try { if (localStorage.getItem(INIT_KEY) === '1') return; } catch (e) { return; }
        if (typeof settings === 'undefined' || !settings) return;
        var defaults = [
            ['sfx_chime', 'partnerMessageCustomSoundUrl'],
            ['sfx_bell', 'mySendCustomSoundUrl'],
            ['sfx_droplet', 'partnerPokeCustomSoundUrl'],
            ['sfx_bubble', 'myPokeCustomSoundUrl']
        ];
        var i = 0;
        function next() {
            if (i >= defaults.length) {
                try { localStorage.setItem(INIT_KEY, '1'); } catch (e) {}
                save();
                return;
            }
            var d = defaults[i++];
            var cur = String(settings[d[1]] || '');
            if (cur) { next(); return; } // 用户已有自定义音频，不动
            function attempt(retry) {
                synth(d[0]).then(function (url) {
                    if (!url && retry) {
                        // 失败则稍等再重试一次（给音频子系统就绪时间）
                        setTimeout(function () { attempt(false); }, 600);
                        return;
                    }
                    if (url) settings[d[1]] = url;
                    save();
                    next();
                });
            }
            attempt(true);
        }
        next();
    }

    function boot() {
        injectOptions();
        adoptExisting();
        setTimeout(autoApplyOnce, 3500);
        // 设置面板是延迟注入的，轮询补挂
        var tries = 0;
        var t = setInterval(function () {
            injectOptions();
            if (++tries > 40) clearInterval(t);
        }, 500);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXSfx = {
        list: SFX,
        synth: synth,
        // 供外部/测试调用：把某音效设为某类别
        apply: function (sfxId, urlKey) {
            return synth(sfxId).then(function (url) {
                if (url && typeof settings !== 'undefined' && settings) {
                    settings[urlKey] = url; save();
                }
                return url;
            });
        }
    };
})(window);

/* ================================================================
 *  手机通知栏系统通知 (cx-sysnotify)
 * ---------------------------------------------------------------
 *  安卓 Chrome 里普通 new Notification() 会报 Illegal constructor，
 *  必须用 Service Worker 的 registration.showNotification() 才能
 *  真正把通知显示到手机通知栏（头像 + 名字 + 消息，点通知回页面）。
 *  依赖站点根目录的 sw.js。
 * ================================================================ */
(function (global) {
    'use strict';

    var regPromise = null;

    function perm() {
        try { return ('Notification' in global) ? Notification.permission : 'unsupported'; }
        catch (e) { return 'unsupported'; }
    }
    function supported() {
        return ('Notification' in global) && ('serviceWorker' in navigator);
    }
    function register() {
        if (!('serviceWorker' in navigator)) return Promise.resolve(null);
        if (regPromise) return regPromise;
        try {
            regPromise = navigator.serviceWorker.register('./sw.js', { scope: './' })
                .then(function () { return navigator.serviceWorker.ready; })
                .catch(function (err) {
                    console.warn('[cx-sysnotify] Service Worker 注册失败（确认 sw.js 已放到站点根目录）:', err);
                    regPromise = null;
                    return null;
                });
        } catch (e) { regPromise = null; return Promise.resolve(null); }
        return regPromise;
    }
    function legacy(title, body, o) {
        try {
            if (!('Notification' in global)) return false;
            var n = new Notification(title, { body: body, icon: o.icon, tag: o.tag });
            n.onclick = function () { try { global.focus(); n.close(); } catch (e) {} };
            return true;
        } catch (e) { return false; }
    }
    function show(title, body, opts) {
        opts = opts || {};
        return new Promise(function (resolve) {
            var t = String(title == null || title === '' ? '传讯' : title);
            var b = String(body == null ? '' : body);
            try {
                if (perm() !== 'granted') { resolve(false); return; }
                var o = {
                    body: b,
                    tag: opts.tag || 'cx-partner-msg',
                    renotify: true,
                    data: { url: opts.url || location.href, ts: Date.now() }
                };
                if (opts.icon) { o.icon = opts.icon; o.badge = opts.icon; }
                if (opts.image) o.image = opts.image;
                register().then(function (reg) {
                    if (reg && typeof reg.showNotification === 'function') {
                        try {
                            reg.showNotification(t, o).then(function () { resolve(true); })
                                .catch(function (err) {
                                    console.warn('[cx-sysnotify] showNotification 失败，改用普通通知:', err);
                                    resolve(legacy(t, b, o));
                                });
                        } catch (err) {
                            console.warn('[cx-sysnotify] showNotification 异常:', err);
                            resolve(legacy(t, b, o));
                        }
                    } else {
                        resolve(legacy(t, b, o));
                    }
                });
            } catch (e) { console.warn('[cx-sysnotify]', e); resolve(false); }
        });
    }

    global.CXSysNotify = { show: show, register: register, permission: perm, supported: supported };
})(window);

/* ================================================================
 *  网页内消息通知 (cx-webnotify)
 * ---------------------------------------------------------------
 *  网页开着时，梦角按设定的间隔在页面顶部弹出通知卡片：
 *  头像 + 名字 + 消息（均可自定义）。不依赖系统通知/任何 App，
 *  不会受手机通知权限、勿扰模式影响。存在 localStorage，随备份迁移。
 *  注意：需要网页保持打开（切到后台时等回到页面再弹）。
 * ================================================================ */
(function (global) {
    'use strict';

    var ON_KEY = 'cx_wn_on';            // '1' 开 / '0' 关（默认开）
    var NAME_KEY = 'cx_wn_name';        // 自定义名字（空=用梦角昵称）
    var AVATAR_KEY = 'cx_wn_avatar';    // 自定义头像 dataURL（空=用主页头像）
    var MSGS_KEY = 'cx_wn_msgs';        // 自定义消息，一行一条（空=用默认）
    var EXTRA_KEY = 'cx_wn_extra';      // 随时追加的句子，一行一条（空=没加过）
    var INT_KEY = 'cx_wn_interval';     // 间隔分钟（默认 60）
    var LAST_KEY = 'cx_wn_last';        // 上次弹窗时间戳
    var lastText = '';                  // 最近一条消息（给媒体通知卡片用）
    var BG_KEY = 'cx_wn_bg';            // 顶部卡片自定义背景色（网页内，空=默认）

    var DEFAULT_MSGS = [
        "我看到她的那一刻，即使是在深渊之中，我也想不顾一切地来到她身边。",
        "没什么。想要你罢了。",
        "……等我回来，想去哪里会带你去。",
        "你这次离开，还会回来吗？如果再回来，又会是什么时候，什么身份？",
        "天上地下，世间运数，没有我看不到的。即使是天命与天运，也在我的掌控之中。",
        "但我看不见你的命。",
        "逆天改命……怎么可能不付出代价。",
        "我不会死。即使真的死了，过千年万年，也依然可以涅槃重生。",
        "你想回家，我就送你回家。你喜欢人间，我就陪你留在人间。",
        "拜过堂，不记得也无妨。",
        "你总是不死心，一次又一次的，想要离开。门外，是深渊哦。",
        "因为我无意中看见了一个人……伪装成人类的面孔，接近她，得到她。我看见的那个人，是你。",
        "这些年过去，我能感到自己年岁渐长，而你却还是如初见时一样鲜妍年轻。",
        "我明知道有太多疑点和谜团，但我不敢碰、不敢问，怕眼前诸像不过是空中泡沫、一触即碎。",
        "你诱惑我。",
        "我没有立场，但我的心有偏向，它偏向你。",
        "亲亲我，我给你。",
        "我没有钱，所以不能被你骗。",
        "要什么联系方式，这个够吗？",
        "我愿意被她玩弄感情，和你有关系吗？",
        "你想包养我？",
        "我都可以。",
        "你都不听我说话。",
        "又说人家。",
        "嗯，是要管教。",
        "那你说，倒是谁始乱终弃？",
        "这个世界上，我唯一看不到的，只有我自己的命运。",
        "这么高兴吗？",
        "叫我什么？",
        "你今天，没有来。你就在这里。为什么不来？",
        "即使我是来自边缘星系的没用的贝塔，我也想给你我能给的最好的东西。",
        "你知道我是贝塔。我不会受到任何信息素的影响。",
        "但会受到你的。你诱惑我。",
        "你不是已经猜到了吗，嗯？你和你的朋友们闯入这里，为了离开，你的朋友们答应把你留下来……陪我。",
        "怎么可能。陪你一起离开罢了。",
        "罢了，我不在意，有时候看不见或许比能看见更好！",
        "你想要的我都会给你。所以不要走好不好？即使只是暂时的，也不要离开。",
        "答应给你的设计图。",
        "接你放学。",
        "安全带。",
        "我夫人。",
        "夫人看中的就包起来。",
        "养得起。",
        "都随你。",
        "我姓顾。我叫顾时夜。",
        "学生会主席，我姓顾，我叫……顾时夜。",
        "不遵守规则的话，会由我来惩罚你。",
        "不遵守规则就要受到惩罚，我提醒过你了。",
        "留下来，和我一起。",
        "永远留在这里吧，留下来……和我一起。",
        "我会找到你。",
        "那就去你想去的地方。",
        "你这里，结了霜。",
        "……和我走。",
        "一直以来，你看着我的时候，究竟是在看谁？",
        "雪落梅花，心上朱砂。",
        "四殿下，天冷，回去吧。",
        "天色已晚，你一路劳累，先歇着吧。",
        "人类向来如此，虔诚祈愿，弃之不顾，都不过是心有所愿，又贪图一切。",
        "山神不需要。",
        "我不信神明，也不信其他。",
        "山神从不帮人。",
        "不过是等价交换。",
        "神又如何呢？",
        "你让我知道了什么是孤独，然后就想一走了之吗？",
        "亵渎神明，是要付出代价的。",
        "这么高兴吗？门外，是深渊哦。",
        "前日是我思虑不周。",
        "你穿的薄。",
        "你同我，不必道谢。",
        "起风了。",
        "想看雪了吗？洛宁西部苍荣山雪景一绝，等下雪的时候带你去看。",
        "披上。",
        "是我书房的电话。……有事打给我。",
        "当初在兰口的时候，我说过等我回来，你想去哪里，会带你去。但一直没有兑现过。",
        "下次多穿些。",
        "给你的枪还在吗？下次遇到这种情况，不必手软，直接开枪就是。",
        "我害比不上你的‘假亲戚’？",
        "这算什么不守规矩。",
        "别闹。",
        "你想去就去，不高兴就不去。",
        "我听说你特别喜欢一个人的戏。……一般还能勾着你看，我也想见识见识了。",
        "那个唱戏的，当时到底是哪点吸引了你？",
        "下次你想做什么，可以直接告诉我。",
        "我在。",
        "前日是我思虑不周。你现在寄住在亲戚家，翠嫂贸然去找你，恐怕不便。如果你今天有空，我就接你去翠嫂那里看看。",
        "我没怎么来过洛宁大学，你带我走走？",
        "你在波瑞阿斯号上的时候，为何像是不认识我。",
        "早的年份，十月份就可能会飘雪；晚的时候，要接近年关才会下。洛宁西部苍荣山雪景一绝，等下雪的时候带你去看。",
        "当初在兰口的时候，我说过等我回来，你想去哪里，会带你去。但一直没有兑现过。现在你有哪里想去吗？",
        "我想搬回卧室。苏家纠缠麻烦。你若不愿，我便想其他办法。",
        "委屈你了。我已经让路全去看院子了。过些日子就带你搬出去。",
        "每年过年前，我和我娘总会出去置办些年货。快过年了，你什么时候有时间，和我出去置办些东西。",
        "我想送你。",
        "我在外戴着它恐有损伤，恐怕不能一直戴着它。但我会收好的。",
        "下雪了，回去吧。雪天路滑。",
        "这几天我要出去谈笔生意，都不会回来。我不在，你和妹妹在家，翠嫂会陪着你们，没事就不要出去。",
        "我回来了。还有，我姓顾。我叫顾时夜。",
        "不过那样。打过几次仗，日常就是处理公务。看报纸，或者一个人去洛川边上走走。",
        "你若有事……来找我。",
        "你去了哪里。那天在冰海号上，我去找你，但你又消失了。",
        "你妹妹由翠嫂照看着，一切都好，你回来了不妨去看看她。",
        "不急的话，陪我走走。",
        "喜欢这里？以后可以常来。",
        "这些年过得怎么样？",
        "你后面是怎么打算的。你留学回来了，又在洛宁大学继续上学，以后打算留在洛宁么？",
        "你去收拾东西吧，我在这里等你。",
        "现在时间还早，翠嫂一般不会回来。",
        "你现在怎么想？",
        "我猜你应该不是自愿的。",
        "你这些日子安分些不要生事，等我办完事会带你和你妹妹离开，到时候你们想做什么自可随意。",
        "平时我不回来吃饭的时候，吃食上也不要亏待自己。",
        "不要妄言。",
        "东西不多，用不到你。",
        "所以最近铺子里上了几批新货，你没事可以去看看，挑挑有没有喜欢的。",
        "不是缺不缺的问题。",
        "你继续看。",
        "没错。所以我母亲虽然姓苏，但和苏家已经没有了半点情义，只剩下仇怨。",
        "我以为你们是一伙儿的。",
        "我没有钱。所以不能被你骗。",
        "密室的主人是我所在的人偶师家族的叛徒，他因为用活人制作人偶，触犯了家族的戒律而被通缉。",
        "我先带你回我的家族。",
        "嗯，但你离开时，我会清除你的相关记忆。",
        "这种术法没有破除的方式，只能缓解。",
        "怎么一个人住报社？",
        "我派了人看着你这间报社，他正巧看见了你的主编在帮你找房子。",
        "不是和你说，如果在亲戚家住得不开心，就搬去我那里吗？",
        "你继续睡。",
        "怎么不回房间睡。",
        "被子分我些。",
        "我赶了两天的路。",
        "让我抱着睡会儿。",
        "等不及。",
        "走吧，回家。",
        "留在洛宁吧。",
        "和我在一起。",
        "我第一次见你的时候，你姓刘，是兰口刘家的女儿，刚从外面留学回来。",
        "你走的时候，我以为你至少不可能放下你妹妹。",
        "第二次，在波瑞阿斯号上，你突然出现在那里，像是忘记了一切，也不记得我。",
        "这次，你回到洛宁，再次出现在我面前，身份又变成了江家的亲戚。",
        "明明已经留过学了，却又回到洛宁大学继续学习。",
        "我会等你回来。",
        "生气了？",
        "江家目光短浅，以利衡义，他们的话，你不必在意。",
        "放学来接你。",
        "利息。",
        "哪天不忙，不还是都来接你了。",
        "没事，不忙。",
        "我听说你最近沉迷起了京戏？",
        "怎么？演得特别好么？",
        "一般还能勾着你看。",
        "扮相好？身段好？",
        "你喜欢那样的？",
        "金副部长家的女儿怎么招惹你了？",
        "别人不知道你，我还能不知道？",
        "不是你之前去了那个金小姐的宴会，回来就在院子里开茶会，还特意提对方演电影的事。",
        "据说金副部长夫妇回去后就教训了女儿一番，不许她再演电影了。",
        "不是你干的？",
        "管不了。",
        "这次我会亲自去西平，已经基本确定了。",
        "一旦敲定，我便会即刻动身，恐怕没有时间再回来见你。",
        "你放心，在家等我。",
        "你怎么会来这里？",
        "那里用不到我。",
        "我的房间，应该不对外开放。下次……不要再乱跑。",
        "如果你愿意欣赏雪。",
        "我的名字，顾时夜。",
        "这条路通往宫殿外，你从这里出去，乌鸦会带你离开山脉。",
        "你要找的，是什么样的？",
        "人类本不应该能看见它们，但是你很特殊。",
        "可以，但要你来换。",
        "不远，你想来就来便是。",
        "拿着它，有什么需要，乌鸦会帮助你。",
        "怪物的心脏，也会爱上人类。",
        "谁说王后不能诱惑到公主……这是我制定的规则。"
    ];

    function lsGet(k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
    function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
    var lastPickedMsg = '';
    function pickMsg() {
        var arr = getMsgs();
        if (!arr.length) return '';
        if (arr.length > 1) {
            for (var i = 0; i < 8; i++) {
                var v = pick(arr);
                if (v !== lastPickedMsg) { lastPickedMsg = v; return v; }
            }
        }
        var x = pick(arr); lastPickedMsg = x; return x;
    }

    function isOn() { return lsGet(ON_KEY, '1') !== '0'; }
    function customName() { return String(lsGet(NAME_KEY, '') || '').trim(); }
    function getName() {
        if (customName()) return customName();
        try { if (typeof global.CXPartnerNickname === 'function' && global.CXPartnerNickname()) return global.CXPartnerNickname(); } catch (e) {}
        try { if (typeof settings !== 'undefined' && settings && settings.partnerName) return settings.partnerName; } catch (e) {}
        return '梦角';
    }
    function defaultAvatar() {
        try {
            var img = document.querySelector('#partner-avatar img') ||
                      document.querySelector('#partner-avatar-container img');
            if (img && img.src) return img.src;
        } catch (e) {}
        return '';
    }
    function getAvatar() { return String(lsGet(AVATAR_KEY, '') || '').trim() || defaultAvatar(); }
    function splitLines(raw) {
        return String(raw || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
    }
    function getCustomLines() { return splitLines(lsGet(MSGS_KEY, '') || ''); }
    function getExtra() { return splitLines(lsGet(EXTRA_KEY, '') || ''); }
    function getMsgs() {
        var lines = getCustomLines();
        var base = lines.length ? lines : DEFAULT_MSGS;
        var extra = getExtra();
        var out = [], seen = {};
        base.concat(extra).forEach(function (x) {
            if (!seen[x]) { seen[x] = 1; out.push(x); }
        });
        return out;
    }
    function addExtra(text) {
        var incoming = splitLines(text);
        if (!incoming.length) return { added: 0, dup: 0, total: getMsgs().length };
        var have = getMsgs();
        var extra = getExtra();
        var added = 0, dup = 0;
        incoming.forEach(function (x) {
            if (have.indexOf(x) >= 0 || extra.indexOf(x) >= 0) { dup++; return; }
            extra.push(x); have.push(x); added++;
        });
        lsSet(EXTRA_KEY, extra.join('\n'));
        return { added: added, dup: dup, total: getMsgs().length };
    }
    function removeExtra(index) {
        var extra = getExtra();
        if (index >= 0 && index < extra.length) {
            extra.splice(index, 1);
            lsSet(EXTRA_KEY, extra.join('\n'));
        }
        return extra.length;
    }
    function getIntervalMin() { var n = parseInt(lsGet(INT_KEY, '60'), 10); if (!n || n < 1) n = 60; return n; }

    /* ---------------- 顶部卡片颜色 ---------------- */
    function normHex(v) { v = String(v || '').trim(); return /^#[0-9a-fA-F]{6}$/.test(v) ? v : ''; }
    function cardTheme() {
        var bg = normHex(lsGet(BG_KEY, ''));
        if (!bg) return null;
        var r = parseInt(bg.substr(1, 2), 16), g = parseInt(bg.substr(3, 2), 16), b = parseInt(bg.substr(5, 2), 16);
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        var dark = lum < 0.58;
        return {
            bg: bg,
            fg: dark ? '#ffffff' : '#222222',
            sub: dark ? 'rgba(255,255,255,.72)' : 'rgba(0,0,0,.55)',
            border: dark ? 'rgba(255,255,255,.22)' : 'rgba(0,0,0,.08)'
        };
    }

    /* ---------------- 手机通知栏 + 媒体通知卡片 ---------------- */
    function sysStatusText() {
        try {
            if (!('Notification' in global)) return '此浏览器不支持系统通知，用页面内顶部卡片即可。';
            if (!('serviceWorker' in navigator)) return '此浏览器不支持通知栏通知，用页面内顶部卡片即可。';
            var p = Notification.permission;
            if (p === 'granted') return '已开启 ✓ 网页在后台或锁屏时，消息会出现在手机通知栏（头像 · 名字 · 消息）。';
            if (p === 'denied') return '已被拒绝：到 Chrome 的网站设置 → 通知 里改为允许，再点「开启通知栏」。';
            return '未开启：点「开启通知栏」并允许通知，消息就会像微信一样出现在手机通知栏。';
        } catch (e) { return ''; }
    }
    function sendSystem(text, overrideName, overrideAvatar) {
        try {
            var sys = global.CXSysNotify;
            if (!sys || typeof sys.show !== 'function') return Promise.resolve(false);
            if (sys.permission() !== 'granted') return Promise.resolve(false);
            var nm = overrideName || getName();
            var av = overrideAvatar || getAvatar();
            lastText = text || lastText;
            return sys.show(nm, text, { icon: av, tag: 'cx-partner-msg' });
        } catch (e) { return Promise.resolve(false); }
    }
    function setMediaMeta(text) {
        try {
            if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
            lastText = text || lastText;
            var nm = getName();
            var av = getAvatar();
            var artwork = [];
            if (av) {
                var mime = /^data:image\/png/i.test(av) ? 'image/png' : (/^data:image\/webp/i.test(av) ? 'image/webp' : 'image/jpeg');
                artwork.push({ src: av, sizes: '256x256', type: mime });
            }
            navigator.mediaSession.metadata = new MediaMetadata({
                title: nm,
                artist: lastText || '发来一条新消息',
                album: '传讯',
                artwork: artwork
            });
        } catch (e) {}
    }

    /* ---------------- 顶部卡片 ---------------- */
    var hideTimer = null;
    function showBanner(text, silent) {
        var name = getName();
        var avatar = getAvatar();
        lastText = text;
        try { setMediaMeta(text); } catch (e) {}
        var el = document.getElementById('cx-webnotify-banner');
        if (!el) {
            el = document.createElement('div');
            el.id = 'cx-webnotify-banner';
            el.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:50%;transform:translateX(-50%) translateY(-150%);width:92vw;max-width:420px;box-sizing:border-box;display:flex;align-items:flex-start;gap:11px;padding:12px 14px;border-radius:18px;background:var(--secondary-bg,#fff);color:var(--text-primary,#111);box-shadow:0 10px 34px rgba(0,0,0,.24);border:1px solid var(--border-color,#e5e5e5);z-index:99999;transition:transform .4s cubic-bezier(.22,.9,.3,1.08),opacity .3s;font-family:var(--font-family);cursor:pointer;opacity:0;';
            document.body.appendChild(el);
        }
        var th = cardTheme();
        el.style.background = th ? th.bg : 'var(--secondary-bg,#fff)';
        el.style.color = th ? th.fg : 'var(--text-primary,#111)';
        el.style.borderColor = th ? th.border : 'var(--border-color,#e5e5e5)';
        var subColor = th ? th.sub : 'var(--text-secondary,#999)';
        var msgColor = th ? th.fg : 'var(--text-primary,#222)';
        var avBorder = th ? th.border : 'var(--border-color,#ddd)';
        var avHtml = avatar
            ? '<img src="' + esc(avatar) + '" alt="" style="width:44px;height:44px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid ' + avBorder + ';background:var(--primary-bg,#f5f5f5);">'
            : '<div style="width:44px;height:44px;border-radius:50%;background:var(--accent-color);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;flex-shrink:0;">' + esc(name.charAt(0)) + '</div>';
        el.innerHTML = avHtml +
            '<div style="min-width:0;flex:1;text-align:left;">' +
            '  <div style="display:flex;align-items:baseline;gap:8px;">' +
            '    <span style="font-size:14px;font-weight:700;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(name) + '</span>' +
            '    <span style="font-size:11px;color:' + subColor + ';flex-shrink:0;">刚刚</span>' +
            '  </div>' +
            '  <div style="font-size:13px;line-height:1.55;color:' + msgColor + ';word-break:break-word;margin-top:2px;">' + esc(text) + '</div>' +
            '</div>';
        el.onclick = function () { hideBanner(); };
        el.style.display = 'flex';
        void el.offsetWidth;
        requestAnimationFrame(function () {
            el.style.opacity = '1';
            el.style.transform = 'translateX(-50%) translateY(0)';
        });
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hideBanner, 6500);
        if (!silent) { try { if (typeof playSound === 'function') playSound('message'); } catch (e) {} }
    }
    function hideBanner() {
        var el = document.getElementById('cx-webnotify-banner');
        if (!el) return;
        el.style.opacity = '0';
        el.style.transform = 'translateX(-50%) translateY(-150%)';
    }

    /* ---------------- 定时触发 ---------------- */
    function due() {
        var last = parseInt(lsGet(LAST_KEY, '0'), 10) || 0;
        return !last || (Date.now() - last) >= getIntervalMin() * 60000;
    }
    function fire() {
        if (!isOn() || !due()) return false;
        showBanner(pickMsg());
        lsSet(LAST_KEY, String(Date.now()));
        return true;
    }
    function tick() {
        if (!isOn() || !due()) return;
        if (document.hidden) {
            // 页面在后台/锁屏：发到手机通知栏；没授权就等回到页面再弹卡片
            var text = pickMsg();
            sendSystem(text).then(function (ok) {
                if (ok) {
                    lsSet(LAST_KEY, String(Date.now()));
                    try { setMediaMeta(text); } catch (e) {}
                }
            });
            return;
        }
        fire();
    }

    /* ---------------- 设置面板 ---------------- */
    function buildModal() {
        if (document.getElementById('cx-wn-modal')) return;
        var m = document.createElement('div');
        m.className = 'modal';
        m.id = 'cx-wn-modal';
        var intOpts = [15, 30, 60, 120].map(function (n) {
            return '<option value="' + n + '">每 ' + (n >= 60 ? (n / 60) + ' 小时' : n + ' 分钟') + ' 一条</option>';
        }).join('');
        m.innerHTML = '' +
            '<div class="modal-content">' +
            '  <div class="modal-title"><i class="fas fa-bell"></i><span>网页消息通知</span></div>' +
            '  <div style="max-height:66vh;overflow-y:auto;padding-right:4px;font-size:13px;color:var(--text-primary);line-height:1.7;">' +
            '    <div id="cx-wn-toggle" style="display:flex;align-items:center;gap:12px;background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;cursor:pointer;margin-bottom:12px;">' +
            '      <div style="flex:1;"><div style="font-size:13px;font-weight:600;">开启网页通知</div>' +
            '        <div style="font-size:11px;color:var(--text-secondary);margin-top:2px;">网页开着时，梦角会在页面顶部弹通知卡片</div></div>' +
            '      <div id="cx-wn-pill" style="width:44px;height:24px;border-radius:24px;position:relative;transition:.3s;flex-shrink:0;">' +
            '        <div id="cx-wn-knob" style="position:absolute;width:18px;height:18px;border-radius:50%;background:#fff;top:3px;transition:right .25s;"></div></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送者名字</div>' +
            '    <input type="text" id="cx-wn-name" maxlength="16" placeholder="留空则用梦角昵称" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:12px;outline:none;">' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送者头像</div>' +
            '    <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">' +
            '      <div id="cx-wn-avprev" style="width:46px;height:46px;border-radius:50%;overflow:hidden;border:1px solid var(--border-color);background:var(--primary-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0;"></div>' +
            '      <label style="cursor:pointer;color:var(--accent-color);font-size:12.5px;border:1px solid var(--border-color);border-radius:10px;padding:7px 11px;"><i class="fas fa-image"></i> 换头像<input type="file" id="cx-wn-avfile" accept="image/*" style="display:none;"></label>' +
            '      <button type="button" id="cx-wn-avreset" class="modal-btn modal-btn-secondary" style="width:auto;padding:7px 11px;font-size:12px;">默认头像</button>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">网页通知卡片颜色</div>' +
            '    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">' +
            '      <input type="color" id="cx-wn-bg" value="#ffffff" style="width:48px;height:36px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);padding:2px;cursor:pointer;flex-shrink:0;">' +
            '      <button type="button" id="cx-wn-bgreset" class="modal-btn modal-btn-secondary" style="width:auto;padding:7px 11px;font-size:12px;flex-shrink:0;">默认颜色</button>' +
            '      <span style="font-size:11px;color:var(--text-secondary);line-height:1.5;">网页里顶部弹出的卡片可以换色；手机通知栏的卡片底色由安卓系统决定，改不了。</span>' +
            '    </div>' +
            '    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
            '      <div style="font-weight:600;">消息内容（一行一条，随机发）</div>' +
            '      <button type="button" id="cx-wn-msgs-reset" style="border:1px solid var(--border-color);background:var(--primary-bg);color:var(--accent-color);border-radius:8px;padding:4px 9px;font-size:11px;cursor:pointer;flex-shrink:0;">用内置台词</button>' +
            '    </div>' +
            '    <textarea id="cx-wn-msgs" rows="5" placeholder="留空使用内置台词（顾时夜，175 句）；想说什么就写什么，每行一条" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;line-height:1.6;resize:vertical;outline:none;"></textarea>' +
            '    <div style="font-size:11px;color:var(--text-secondary);margin-bottom:12px;">每行一句，每次随机挑一条弹出来；留空就是随机发内置的顾时夜台词。</div>' +
            '    <div style="background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:10px 12px;margin-bottom:12px;">' +
            '      <div style="font-weight:600;margin-bottom:6px;">随时加一句</div>' +
            '      <div style="display:flex;gap:8px;">' +
            '        <input type="text" id="cx-wn-addinp" maxlength="120" placeholder="写一句新台词，比如：想你了。" autocomplete="off" style="flex:1;min-width:0;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border-color);border-radius:10px;background:var(--secondary-bg);color:var(--text-primary);font-size:13px;outline:none;">' +
            '        <button type="button" id="cx-wn-addbtn" class="modal-btn modal-btn-primary" style="width:auto;padding:9px 14px;font-size:12.5px;flex-shrink:0;">加一句</button>' +
            '      </div>' +
            '      <div style="font-size:11px;color:var(--text-secondary);margin-top:6px;">写一句点「加一句」（或按回车），就追加进随机池，随时可点 × 删掉；不用改上面的列表。</div>' +
            '      <div id="cx-wn-extra-list" style="margin-top:8px;font-size:11.5px;color:var(--text-secondary);line-height:1.6;"></div>' +
            '    </div>' +
            '    <div style="font-weight:600;margin-bottom:6px;">发送间隔</div>' +
            '    <select id="cx-wn-int" style="width:100%;padding:10px 12px;border:1px solid var(--border-color);border-radius:10px;background:var(--primary-bg);color:var(--text-primary);font-size:13px;margin-bottom:12px;">' + intOpts + '</select>' +
            '    <button id="cx-wn-test" class="modal-btn modal-btn-primary" style="width:100%;margin-bottom:8px;"><i class="fas fa-paper-plane"></i> 立即弹一条试试</button>' +
            '    <div style="background:var(--primary-bg);border:1px solid var(--border-color);border-radius:12px;padding:12px 14px;margin-bottom:12px;">' +
            '      <div style="font-weight:600;margin-bottom:4px;">手机通知栏（像微信一样）</div>' +
            '      <div id="cx-wn-sys-status" style="font-size:11.5px;color:var(--text-secondary);line-height:1.6;margin-bottom:8px;"></div>' +
            '      <div style="display:flex;gap:8px;">' +
            '        <button type="button" id="cx-wn-sys-perm" class="modal-btn modal-btn-primary" style="flex:1;padding:9px 8px;font-size:12.5px;">开启通知栏</button>' +
            '        <button type="button" id="cx-wn-sys-test" class="modal-btn modal-btn-secondary" style="flex:1;padding:9px 8px;font-size:12.5px;">发一条到通知栏</button>' +
            '      </div>' +
            '      <div style="font-size:11px;color:var(--text-secondary);margin-top:8px;">显示梦角头像、名字和消息，点通知回到网页。网页要开着（可切后台/锁屏，别关掉标签页）。</div>' +
            '    </div>' +
            '    <div id="cx-wn-status" style="font-size:12px;color:var(--text-secondary);min-height:18px;line-height:1.6;"></div>' +
            '    <div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border-color);font-size:11px;color:var(--text-secondary);">' +
            '      只在这个网页开着时才会弹（页面在后台时，回到页面就会补弹）。想完全关掉网页也收，可用设置里的「关掉网页也收消息（微信）」。' +
            '    </div>' +
            '  </div>' +
            '  <div class="modal-buttons"><button id="cx-wn-close" class="modal-btn modal-btn-secondary">关闭</button></div>' +
            '</div>';
        document.body.appendChild(m);

        var nameInp = m.querySelector('#cx-wn-name');
        var msgsInp = m.querySelector('#cx-wn-msgs');
        var addInp = m.querySelector('#cx-wn-addinp');
        var extraListEl = m.querySelector('#cx-wn-extra-list');
        var intSel = m.querySelector('#cx-wn-int');
        var statusEl = m.querySelector('#cx-wn-status');
        var sysStatusEl = m.querySelector('#cx-wn-sys-status');

        // 回填已保存的值
        nameInp.value = String(lsGet(NAME_KEY, '') || '');
        msgsInp.value = String(lsGet(MSGS_KEY, '') || '');
        intSel.value = String(getIntervalMin());
        if (!intSel.value) intSel.value = '60';

        function paintToggle() {
            var on = isOn();
            var p = m.querySelector('#cx-wn-pill'), k = m.querySelector('#cx-wn-knob');
            if (p) p.style.background = on ? 'var(--accent-color)' : 'var(--border-color)';
            if (k) k.style.right = on ? '3px' : '23px';
        }
        function paintAvatar() {
            var host = m.querySelector('#cx-wn-avprev');
            var av = getAvatar(), nm = getName();
            host.innerHTML = av
                ? '<img src="' + esc(av) + '" style="width:100%;height:100%;object-fit:cover;">'
                : '<span style="font-weight:700;font-size:17px;color:#fff;">' + esc(nm.charAt(0)) + '</span>';
            if (!av) host.style.background = 'var(--accent-color)'; else host.style.background = 'var(--primary-bg)';
        }
        function paintSysStatus(extra) {
            if (!sysStatusEl) return;
            sysStatusEl.textContent = extra || sysStatusText();
        }
        paintToggle();
        paintAvatar();
        paintSysStatus();

        m.querySelector('#cx-wn-toggle').addEventListener('click', function () {
            lsSet(ON_KEY, isOn() ? '0' : '1');
            paintToggle();
            if (isOn()) {
                lsSet(LAST_KEY, '');
                statusEl.textContent = '已开启，马上给你弹一条预览…';
                setTimeout(function () { fire(); statusEl.textContent = ''; }, 600);
            } else {
                statusEl.textContent = '已关闭网页通知。';
            }
        });
        nameInp.addEventListener('input', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            paintAvatar();
        });
        function renderExtra() {
            if (!extraListEl) return;
            var extra = getExtra();
            var customCount = getCustomLines().length;
            var total = getMsgs().length;
            var html = '<div>当前随机池共 <b style="color:var(--text-primary);">' + total + '</b> 句（内置 ' + DEFAULT_MSGS.length + ' 句' +
                (customCount ? ' · 自定义 ' + customCount + ' 句' : '') +
                (extra.length ? ' · 你加的 ' + extra.length + ' 句' : '') + '）</div>';
            if (!extra.length) {
                html += '<div style="margin-top:4px;">还没有自己加的句子；在上面写一句，每次自动弹就会从里面随机挑。</div>';
            } else {
                html += '<div style="margin-top:6px;display:flex;flex-direction:column;gap:5px;">';
                extra.forEach(function (s, i) {
                    html += '<div style="display:flex;align-items:flex-start;gap:8px;background:var(--secondary-bg);border:1px solid var(--border-color);border-radius:8px;padding:5px 8px;">' +
                        '<span style="flex:1;min-width:0;word-break:break-word;color:var(--text-primary);">' + esc(s) + '</span>' +
                        '<button type="button" data-idx="' + i + '" class="cx-wn-extra-del" title="删掉这句" style="border:none;background:none;color:var(--text-secondary);font-size:15px;line-height:1;cursor:pointer;padding:0 2px;flex-shrink:0;">×</button>' +
                        '</div>';
                });
                html += '</div>';
            }
            extraListEl.innerHTML = html;
            var dels = extraListEl.querySelectorAll('.cx-wn-extra-del');
            for (var k = 0; k < dels.length; k++) {
                dels[k].addEventListener('click', function () {
                    var idx = parseInt(this.getAttribute('data-idx'), 10);
                    removeExtra(idx);
                    renderExtra();
                    statusEl.textContent = '已删掉这句（随机池还剩 ' + getMsgs().length + ' 句）。';
                });
            }
        }
        function doAddExtra() {
            if (!addInp) return;
            var val = addInp.value;
            if (!String(val || '').trim()) { statusEl.textContent = '先写一句台词再点「加一句」。'; return; }
            var res = addExtra(val);
            if (res.added > 0) {
                addInp.value = '';
                statusEl.textContent = '已加入 ' + res.added + ' 句 ✓ 现在随机池共 ' + res.total + ' 句。' + (res.dup ? '（' + res.dup + ' 句重复的已跳过）' : '');
            } else {
                statusEl.textContent = '这几句都已经在台词池里了，没有重复添加。';
            }
            renderExtra();
        }
        if (addInp) {
            addInp.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); doAddExtra(); }
            });
        }
        var addBtn = m.querySelector('#cx-wn-addbtn');
        if (addBtn) addBtn.addEventListener('click', doAddExtra);
        renderExtra();
        msgsInp.addEventListener('input', function () { lsSet(MSGS_KEY, msgsInp.value); renderExtra(); });
        var msgsReset = m.querySelector('#cx-wn-msgs-reset');
        if (msgsReset) msgsReset.addEventListener('click', function () {
            lsSet(MSGS_KEY, '');
            msgsInp.value = '';
            renderExtra();
            statusEl.textContent = '已改用内置台词（含你加的 ' + getExtra().length + ' 句，共 ' + getMsgs().length + ' 句），每次随机挑一条。';
        });
        intSel.addEventListener('change', function () { lsSet(INT_KEY, intSel.value); });

        m.querySelector('#cx-wn-avfile').addEventListener('change', function (e) {
            var f = (e.target.files || [])[0];
            if (!f) return;
            if (f.size > 8 * 1024 * 1024) { statusEl.textContent = '图片太大（>8MB），换一张小一点的吧。'; return; }
            var reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    var img = new Image();
                    img.onload = function () {
                        try {
                            var size = 160;
                            var scale = Math.min(1, size / Math.max(img.width, img.height));
                            var w = Math.max(1, Math.round(img.width * scale));
                            var h = Math.max(1, Math.round(img.height * scale));
                            var cv = document.createElement('canvas');
                            cv.width = w; cv.height = h;
                            cv.getContext('2d').drawImage(img, 0, 0, w, h);
                            var url = cv.toDataURL('image/jpeg', 0.85);
                            lsSet(AVATAR_KEY, url);
                            paintAvatar();
                            statusEl.textContent = '头像已更新 ✓';
                        } catch (err) { statusEl.textContent = '头像处理失败，换一张试试。'; }
                    };
                    img.onerror = function () { statusEl.textContent = '图片读取失败，换一张试试。'; };
                    img.src = ev.target.result;
                } catch (err) { statusEl.textContent = '图片处理失败。'; }
            };
            reader.readAsDataURL(f);
            e.target.value = '';
        });
        m.querySelector('#cx-wn-avreset').addEventListener('click', function () {
            lsSet(AVATAR_KEY, '');
            paintAvatar();
            statusEl.textContent = '已恢复默认头像（用主页里梦角的头像）。';
        });
        var bgInp = m.querySelector('#cx-wn-bg');
        if (bgInp) {
            var savedBg = normHex(lsGet(BG_KEY, ''));
            if (savedBg) bgInp.value = savedBg;
            bgInp.addEventListener('change', function () {
                lsSet(BG_KEY, bgInp.value);
                showBanner('看看这个颜色好看吗 ♡', true);
                statusEl.textContent = '卡片颜色已保存 ✓';
            });
        }
        var bgReset = m.querySelector('#cx-wn-bgreset');
        if (bgReset) bgReset.addEventListener('click', function () {
            lsSet(BG_KEY, '');
            if (bgInp) bgInp.value = '#ffffff';
            showBanner('已恢复默认颜色', true);
            statusEl.textContent = '已恢复默认卡片颜色。';
        });
        m.querySelector('#cx-wn-test').addEventListener('click', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            lsSet(MSGS_KEY, msgsInp.value);
            lsSet(INT_KEY, intSel.value);
            var msg = pickMsg();
            showBanner(msg);
            statusEl.textContent = '已弹出 ✓ 看看页面顶部（点一下卡片会收起来）。';
            if (global.CXSysNotify && global.CXSysNotify.permission() === 'granted') {
                sendSystem(msg).then(function (ok) {
                    paintSysStatus(ok ? '已同时发到手机通知栏，下拉通知栏看看 ✓' : '通知栏发送失败：确认 sw.js 已上传到站点根目录，且系统允许 Chrome 通知。');
                });
            } else {
                paintSysStatus();
            }
        });
        var sysPermBtn = m.querySelector('#cx-wn-sys-perm');
        if (sysPermBtn) sysPermBtn.addEventListener('click', function () {
            if (!('Notification' in global)) { paintSysStatus('此浏览器不支持系统通知。'); return; }
            if (!('serviceWorker' in navigator)) { paintSysStatus('此浏览器不支持通知栏通知。'); return; }
            function granted() {
                try { lsSet('notifEnabled', '1'); } catch (e) {}
                try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
                paintSysStatus('授权成功，正在发一条测试通知…');
                setTimeout(function () {
                    sendSystem(pickMsg()).then(function (ok) {
                        paintSysStatus(ok ? '已发送到手机通知栏，下拉通知栏看看 ✓（看不到请检查系统设置里是否允许 Chrome 通知）' : '发送失败：请确认系统允许 Chrome 发通知，且 sw.js 已上传到站点根目录。');
                    });
                }, 450);
            }
            if (Notification.permission === 'granted') { granted(); return; }
            try {
                Notification.requestPermission().then(function (p) {
                    if (p === 'granted') granted();
                    else paintSysStatus(p === 'denied' ? '通知权限被拒绝：请到 Chrome 网站设置 → 通知 里允许，再来点一次。' : '没有授权，无法发到通知栏。');
                }).catch(function () { paintSysStatus('请求权限失败，请重试。'); });
            } catch (e) { paintSysStatus('请求权限失败，请重试。'); }
        });
        var sysTestBtn = m.querySelector('#cx-wn-sys-test');
        if (sysTestBtn) sysTestBtn.addEventListener('click', function () {
            lsSet(NAME_KEY, nameInp.value.trim());
            lsSet(MSGS_KEY, msgsInp.value);
            lsSet(INT_KEY, intSel.value);
            var msg = pickMsg();
            lastText = msg;
            showBanner(msg);
            if (Notification.permission === 'granted') {
                sendSystem(msg).then(function (ok) {
                    paintSysStatus(ok ? '已发送到手机通知栏，下拉通知栏看看 ✓' : '发送失败：请确认系统允许 Chrome 通知，并确认 sw.js 已上传到站点根目录。');
                });
            } else {
                paintSysStatus('还没有通知权限：先点左边「开启通知栏」并允许通知。');
            }
        });
        m.querySelector('#cx-wn-close').addEventListener('click', function () { closeModal(); });
        m.addEventListener('click', function (e) { if (e.target === m) closeModal(); });

        function closeModal() { try { if (typeof hideModal === 'function') hideModal(m); else m.style.display = 'none'; } catch (e) { m.style.display = 'none'; } }
    }

    function openModal() {
        buildModal();
        var m = document.getElementById('cx-wn-modal');
        if (!m) return;
        try { if (typeof showModal === 'function') showModal(m); else m.style.display = 'flex'; } catch (e) { m.style.display = 'flex'; }
    }

    /* ---------------- 设置入口 ---------------- */
    function addMenuEntry() {
        var grid = document.querySelector('#settings-modal .settings-grid');
        if (grid && !document.getElementById('cx-webnotify-settings')) {
            var card = document.createElement('div');
            card.className = 'settings-card';
            card.id = 'cx-webnotify-settings';
            card.innerHTML = '<i class="fas fa-bell"></i><span>网页通知</span>';
            card.addEventListener('click', openModal);
            grid.appendChild(card);
        }
        var list = document.querySelector('#advanced-modal .settings-item-list');
        if (list && !document.getElementById('cx-webnotify-function')) {
            var item = document.createElement('div');
            item.className = 'settings-item';
            item.id = 'cx-webnotify-function';
            item.innerHTML = '<i class="fas fa-bell"></i><span>网页消息通知（自定义头像名字）</span>';
            item.addEventListener('click', openModal);
            list.appendChild(item);
        }
    }

    function boot() {
        addMenuEntry();
        try { if (global.CXSysNotify) global.CXSysNotify.register(); } catch (e) {}
        setInterval(addMenuEntry, 2000);
        // 页面打开 6 秒后：若开着且到了时间（或第一次），先弹一条
        setTimeout(function () { if (isOn() && due()) fire(); }, 6000);
        setInterval(tick, 30000);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    global.CXWebNotify = {
        open: openModal,
        test: function (text) { showBanner(text || pickMsg()); },
        show: showBanner,
        hide: hideBanner,
        getName: getName,
        getAvatar: getAvatar,
        getMsgs: getMsgs,
        getExtra: getExtra,
        addExtra: addExtra,
        removeExtra: removeExtra,
        sendSystem: sendSystem,
        testSystem: function (text) { return sendSystem(text || pickMsg()); },
        setMediaMeta: setMediaMeta,
        cardTheme: cardTheme
    };
})(window);

/* ================================================================
 *  保活音频的 Chrome 媒体通知卡片 → 显示梦角头像 / 名字 / 消息
 * ---------------------------------------------------------------
 *  通知栏里「Chrome · gxy-22.github.io 传讯」那张卡片是保活音频
 *  产生的媒体通知。用 MediaSession 把它的标题/内容/封面换成梦角，
 *  不需要通知权限也会显示。
 * ================================================================ */
(function (global) {
    'use strict';
    var KEEPALIVE_HINT = '0db914b9'; // features.js 里保活音频地址的特征片段
    var hooked = [];

    function applyMeta() {
        try {
            var wn = global.CXWebNotify;
            if (wn && typeof wn.setMediaMeta === 'function') wn.setMediaMeta('');
        } catch (e) {}
    }
    function hook(el) {
        if (!el || hooked.indexOf(el) !== -1) return;
        hooked.push(el);
        el.addEventListener('play', applyMeta);
        applyMeta();
    }
    try {
        var proto = global.HTMLMediaElement && global.HTMLMediaElement.prototype;
        if (proto && proto.play) {
            var origPlay = proto.play;
            proto.play = function () {
                try {
                    var src = this.currentSrc || this.src || '';
                    if (src.indexOf(KEEPALIVE_HINT) !== -1) hook(this);
                } catch (e) {}
                return origPlay.apply(this, arguments);
            };
        }
    } catch (e) {}
})(window);
