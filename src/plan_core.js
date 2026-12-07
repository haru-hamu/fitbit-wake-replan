// 計画の組み直しの計算（Apps Script・Node共通。カレンダーにも通信にも触らない）
// 決まりは README の「組み直しの決まり」
var PLAN_MIN = 60000;

// 説明欄の5行 → {type, required, minMin, due, window}。印（「必須:」の行）が無ければ null
function parseBlockNote(note) {
  var text = String(note || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(p|div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  var f = {};
  text.split('\n').forEach(function (line) {
    var m = line.match(/^\s*(種類|必須|最短分|締切|時間帯)\s*[:：]\s*(.*?)\s*$/);
    if (m) f[m[1]] = m[2];
  });
  if (f['必須'] === undefined) return null;
  var w = (f['時間帯'] || '').match(/(\d{1,2}):(\d{2})\s*[-–〜~]\s*(\d{1,2}):(\d{2})/);
  var n = parseInt(f['最短分'], 10);
  return {
    type: f['種類'] || 'その他',
    required: /^(はい|yes|true|1)$/i.test(f['必須']),
    minMin: n > 0 ? n : null,
    due: /^\d{4}-\d{2}-\d{2}$/.test(f['締切'] || '') ? f['締切'] : null,
    window: w ? [Number(w[1]) * 60 + Number(w[2]), Number(w[3]) * 60 + Number(w[4])] : null
  };
}

// 削る順（小さいほど先に削る）。必須は外さない（最後の手段として縮めるだけ）
function cutRank(b, dayStart, cfg) {
  if (b.required) return 99;
  if (b.type === '勉強') {
    var near = b.due && (Date.parse(b.due + 'T00:00:00+09:00') - dayStart) / 86400000 <= cfg.studyKeepDays;
    return near ? 50 : 1;
  }
  if (b.type === '記事') return 2;
  if (b.type === '研究' && /目視選定/.test(b.title)) return 3;
  if (b.type === 'ジム') return 4;
  return 40;
}

// 空き時間に順に置く。置けなかったものは unplaced
function layoutBlocks(items, from, dayStart, dayEnd, busy, gap) {
  var taken = busy.map(function (x) { return { start: x.start, end: x.end }; });
  var placed = {}, unplaced = [], grid = 5 * PLAN_MIN;
  items.forEach(function (it) {
    var need = it.min * PLAN_MIN, lo = from, hi = dayEnd;
    if (it.b.window) {
      lo = Math.max(lo, dayStart + it.b.window[0] * PLAN_MIN);
      hi = Math.min(hi, dayStart + it.b.window[1] * PLAN_MIN);
    }
    taken.sort(function (a, b) { return a.start - b.start; });
    var t = Math.ceil(lo / grid) * grid;
    for (var i = 0; i < taken.length; i++) {
      var x = taken[i];
      if (x.end + gap <= t) continue;
      if (x.start - gap >= t + need) break;
      t = Math.ceil((x.end + gap) / grid) * grid;
    }
    if (t + need <= hi) {
      placed[it.b.id] = { start: t, end: t + need };
      taken.push(placed[it.b.id]);
    } else unplaced.push(it.b.id);
  });
  return { placed: placed, unplaced: unplaced };
}

// blocks: [{id,title,start,end,origMin,origStart,unplaced, + parseBlockNoteの項目}]
// s: {wake, wakeChanged, naps, now, dayStart, dayEnd, busy:[{start,end}]}
// 返り値: {fixed:[id], placed:{id:{start,end}}, carry:[id], shortened:[id]}
function replan(blocks, s, cfg) {
  var overlapsNap = function (b) { return s.naps.some(function (n) { return b.start < n.end && b.end > n.start; }); };
  // 起きたあとに始まり、もう始まっていて、昼寝に重ならないものは動かさない。
  // ただし起床が変わった直後は、始まって間もないもの（検知が届く前に始まったもの）を置き直す
  var justStarted = function (b) { return s.wakeChanged && b.end > s.now && s.now - b.start <= cfg.restartMin * PLAN_MIN; };
  // 「予定（共有）」「自分用」と開始・終了が同じものは、同じ予定の写し。動かさず、時間も二重に取らない
  var isCopy = function (b) { return !b.unplaced && s.busy.some(function (x) { return x.start === b.start && x.end === b.end; }); };
  // 時間帯がその予定の長さぴったり（説明会・予約など時刻の決まったもの）で、まだ始まっていないものは動かさない
  var atFixedTime = function (b) {
    return !b.unplaced && b.window && b.start > s.now && b.start === s.dayStart + b.window[0] * PLAN_MIN && b.end === s.dayStart + b.window[1] * PLAN_MIN;
  };
  var fixed = blocks.filter(function (b) { return isCopy(b) || atFixedTime(b) || !b.unplaced && b.start >= s.wake && b.start <= s.now && !overlapsNap(b) && !justStarted(b); });
  var fixedIds = fixed.map(function (b) { return b.id; });
  var busy = s.busy.concat(fixed.map(function (b) { return { start: b.start, end: b.end }; }));
  var from = Math.max(s.now, s.wake + cfg.prepMin * PLAN_MIN);
  var key = function (b) { return b.origStart || b.start; };
  var items = blocks.filter(function (b) { return fixedIds.indexOf(b.id) < 0; }).map(function (b) {
    var full = b.origMin || Math.round((b.end - b.start) / PLAN_MIN);
    return { b: b, full: full, short: Math.min(full, b.minMin || full), min: full, rank: cutRank(b, s.dayStart, cfg) };
  }).sort(function (a, b) {
    if (a.b.required !== b.b.required) return a.b.required ? -1 : 1;   // 必須が先
    return key(a.b) - key(b.b);                                        // あとは元の順（移動の前後を崩さない）
  });
  // 削る順：rankの小さい順、同じrankなら後ろの予定から
  var order = items.slice().sort(function (a, b) { return (a.rank - b.rank) || (key(b.b) - key(a.b)); });
  // 置く順は3通り試す。落ちるものが少ないほう、同じなら上（移動の前後が崩れないほう）を採る
  var pinned = function (x) { return x.b.window && x.b.window[1] - x.b.window[0] - x.full <= 30; };
  var firsts = [
    function () { return false; },               // 元の順のまま
    pinned,                                      // 時刻がほぼ決まったもの（余り30分以内）を先に
    function (x) { return !!x.b.window; }        // 時間帯の決まったものを先に
  ];
  var attempt = function (first) {
    var out = {}, i, it, r;
    items.forEach(function (x) { x.min = x.full; });
    var group = function (x) { return (x.b.required ? 0 : 2) + (first(x) ? 0 : 1); };
    var sorted = items.map(function (x, n) { return { x: x, n: n }; })
      .sort(function (p, q) { return (group(p.x) - group(q.x)) || (p.n - q.n); }).map(function (p) { return p.x; });
    var run = function () {
      return layoutBlocks(sorted.filter(function (x) { return !out[x.b.id]; }), from, s.dayStart, s.dayEnd, busy, cfg.gapMin * PLAN_MIN);
    };
    r = run();
    for (i = 0; i < order.length && r.unplaced.length; i++) {            // ① 最短分まで縮める
      if (order[i].short < order[i].min) { order[i].min = order[i].short; r = run(); }
    }
    for (i = 0; i < order.length && r.unplaced.length; i++) {            // ② 翌日へ
      if (order[i].b.required) break;
      out[order[i].b.id] = true; r = run();
    }
    if (r.unplaced.length) {                                             // 必須でも入らないもの
      r.unplaced.forEach(function (id) { out[id] = true; }); r = run();
    }
    for (i = order.length - 1; i >= 0; i--) {                            // ③ 外しすぎを戻す（大事なものから）
      it = order[i];
      if (!out[it.b.id]) continue;
      delete out[it.b.id];
      if (run().unplaced.length) out[it.b.id] = true;
    }
    for (i = order.length - 1; i >= 0; i--) {                            // ④ 縮めすぎを戻す（大事なものから）
      it = order[i];
      if (out[it.b.id] || it.min === it.full) continue;
      it.min = it.full;
      if (run().unplaced.length) it.min = it.short;
    }
    r = run();
    var dropped = items.filter(function (x) { return out[x.b.id]; });
    return {
      // 必須は1件1000。時刻の決まった必須（行き帰りなど）はあとにずらせないので、落とすなら他の必須を先に
      loss: dropped.reduce(function (n, x) { return n + (x.b.required ? (pinned(x) ? 1500 : 1000) : 0) + 1; }, 0),
      result: {
        fixed: fixedIds, placed: r.placed, carry: Object.keys(out),
        shortened: items.filter(function (x) { return !out[x.b.id] && x.min < x.full; }).map(function (x) { return x.b.id; })
      }
    };
  };
  var best = null;
  firsts.forEach(function (f) { var got = attempt(f); if (!best || got.loss < best.loss) best = got; });
  return best.result;
}

if (typeof module !== 'undefined') module.exports = { parseBlockNote: parseBlockNote, cutRank: cutRank, replan: replan };
