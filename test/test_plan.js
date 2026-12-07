require('../build.js'); // 古い wake_plan.gs を試さないよう、毎回まとめ直す
// 架空のカレンダーで dist/wake_plan.gs を丸ごと動かす。実行: node test/test_plan.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'dist', 'wake_plan.gs'), 'utf8');
const D = '2026-12-02', at = (hm, d = D) => Date.parse(`${d}T${hm}:00+09:00`), hh = t => new Date(t + 9 * 3600e3).toISOString().slice(5, 16).replace('T', ' ');
let seq = 0, fails = 0, checks = 0;
const ok = (name, c, extra) => { checks++; if (!c) { fails++; console.log('NG', name, extra === undefined ? '' : JSON.stringify(extra)); } };
class Ev {
  constructor(cal, t, s, e, desc = '', allDay = false) { Object.assign(this, { cal, t, s, e, desc, allDay, tags: {}, id: 'e' + (++seq), writes: 0 }); }
  getId() { return this.id; } getTitle() { return this.t; } setTitle(t) { this.t = t; this.writes++; }
  getDescription() { return this.desc; } getLocation() { return this.loc || ''; } getCreators() { return [this.by || 'me@example.com']; } isAllDayEvent() { return this.allDay; } getMyStatus() { return 'OWNER'; }
  getStartTime() { return new Date(this.s); } getEndTime() { return new Date(this.e); }
  setTime(a, b) { this.s = +a; this.e = +b; this.allDay = false; this.writes++; }
  setAllDayDate(d) { this.s = +d; this.e = +d + 864e5; this.allDay = true; this.writes++; }
  getTag(k) { return this.tags[k] === undefined ? null : this.tags[k]; } setTag(k, v) { this.tags[k] = v; this.writes++; }
  removeAllReminders() { } deleteEvent() { this.writes++; this.allDay = true; this.gone = true; this.cal.ev = this.cal.ev.filter(x => x !== this); } // 消した＝今日はやらない（allDayも立てて、前の「翌日へ」の判定をそのまま使う）
}
class Cal {
  constructor(id, name) { this.id = id; this.name = name; this.ev = []; this.created = 0; }
  getId() { return this.id; } getName() { return this.name; }
  getEvents(a, b) { return this.ev.filter(x => x.s < +b && x.e > +a); }
  createEvent(t, s, e, o) { this.created++; const x = new Ev(this, t, +s, +e, (o && o.description) || ''); x.loc = o && o.location; this.ev.push(x); return x; }
  createAllDayEvent(t, d, o) { this.created++; const x = new Ev(this, t, +d, +d + 864e5, o && o.description, true); this.ev.push(x); return x; }
}
function world(opt = {}) {
  const W = { now: at('06:00'), sleeps: [], status: 200, tokenError: null, props: { FITBIT_AUTH: '{"client_id":"a","client_secret":"b","refresh_token":"c"}' } };
  const main = new Cal('me@example.com', '予定（共有）'), mine = new Cal('private@group.calendar.google.com', '自分用'), cals = [main, mine];
  class FD extends Date { constructor(...a) { if (a.length) super(...a); else super(W.now); } static now() { return W.now; } }
  const ctx = vm.createContext({
    Date: FD, console: { log() { } }, JSON, Math, Number, String, Object, Error, encodeURIComponent, parseInt,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => W.props[k] === undefined ? null : W.props[k], setProperty: (k, v) => { W.props[k] = v; }, deleteProperty: k => { delete W.props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() { } }) },
    Session: { getScriptTimeZone: () => 'Asia/Tokyo', getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() { } }) }) }) },
    CalendarApp: { Color: { GRAY: 'g' }, GuestStatus: { NO: 'NO' }, getDefaultCalendar: () => main, getCalendarById: id => cals.find(c => c.id === id) || null, createCalendar: n => { const c = new Cal('plan', n); cals.push(c); W.plan = c; return c; } },
    UrlFetchApp: {
      fetch: u => u.includes('oauth2')
        ? { getResponseCode: () => W.tokenError ? 400 : 200, getContentText: () => JSON.stringify(W.tokenError ? { error: W.tokenError } : { access_token: 't' }) }
        : { getResponseCode: () => W.status, getContentText: () => JSON.stringify({ dataPoints: W.sleeps.map(([s, e]) => ({ sleep: { interval: { startTime: new Date(s).toISOString(), endTime: new Date(e).toISOString() } } })) }) }
    }
  });
  vm.runInContext(src, ctx);
  ctx.CONFIG.readCalendars = [mine.id]; ctx.CONFIG.fixed = [{ weekday: 1, start: '19:40', end: '21:10', until: '2027-02-28' }];
  W.moveFrom = ctx.CONFIG.moveFrom; W.cfg = ctx.CONFIG;
  ctx.CONFIG.moveFrom = opt.proposal ? '2099-01-01' : '2000-01-01';
  W.prep = ctx.CONFIG.prepMin;                                   // 本番の値
  ctx.CONFIG.prepMin = opt.prep === undefined ? 0 : opt.prep;    // 1〜11は0分で組み直しだけを見る。本番の値は12で見る
  W.setup = () => ctx.setup(); W.tick = t => { if (t) W.now = t; ctx.tick(); };
  W.main = main; W.mine = mine;
  W.block = (t, s, e, type, req, min, due = '', win = '') => { const x = new Ev(W.plan, t, at(s), at(e), `種類: ${type}\n必須: ${req ? 'はい' : 'いいえ'}\n最短分: ${min}\n締切: ${due}\n時間帯: ${win}`); W.plan.ev.push(x); return x; };
  W.busy = (c, t, s, e) => { const x = new Ev(c, t, at(s), at(e)); c.ev.push(x); return x; };
  W.setup();
  return W;
}
const overlap = L => { const a = L.filter(x => !x.allDay).sort((p, q) => p.s - q.s); return a.some((x, i) => i && x.s < a[i - 1].e); };
const real = W => W.plan.ev.filter(x => !x.tags.wakeKind);

// 1 起きるまで何もしない → 起きたら後ろへ組み直す
{
  const W = world(); W.now = at('06:00');
  const a = W.block('TOEIC', '08:00', '10:00', '勉強', true, 120, '2026-12-05'), b = W.block('研究', '10:00', '12:00', '研究', true, 60), c = W.block('統計', '13:00', '15:00', '勉強', false, 60, '2027-03-01');
  W.busy(W.main, 'バイト', '17:00', '23:30');
  W.tick(at('08:00')); ok('1 起床前は動かさない', a.s === at('08:00') && a.writes === 0);
  W.sleeps = [[at('03:00'), at('11:40')]]; W.tick(at('12:00'));
  ok('1 起床より後ろ', real(W).every(x => x.allDay || x.s >= at('12:00')), real(W).map(x => hh(x.s)));
  ok('1 重ならない', !overlap([...real(W), ...W.main.ev]));
  ok('1 必須は元の長さ', a.e - a.s === 120 * 6e4 && b.e - b.s === 120 * 6e4);
  ok('1 締切が遠い勉強は縮む', !c.allDay && c.e - c.s === 60 * 6e4, [hh(c.s), hh(c.e)]);
  ok('1 起床の実績', W.plan.ev.some(x => x.t === '起床 11:40（実績）'));
  const w0 = real(W).map(x => x.writes).join(); W.tick(at('12:05')); ok('1 変化が無ければ書かない', real(W).map(x => x.writes).join() === w0);
  a.s += 36e5; a.e += 36e5; W.tick(at('12:10')); ok('1 手で動かした予定を戻さない', a.s === at('13:00'));
}
// 2 寝ている間の誤検知 → 起床が延びたら、やっていない予定を置き直す（9/19型）
{
  const W = world(); const a = W.block('研究', '08:00', '10:00', '研究', true, 60), b = W.block('記事', '10:00', '12:00', '記事', false, 60);
  W.sleeps = [[at('01:00'), at('07:04')]]; W.tick(at('07:20'));
  ok('2 まず誤った組み直し', a.s === at('07:20') && b.s === at('09:20'), [hh(a.s), hh(b.s)]);
  W.sleeps = [[at('01:00'), at('13:35')]]; W.tick(at('13:50'));
  ok('2 やっていない予定が消えない', !a.allDay && !b.allDay && a.s === at('13:50') && b.s === at('15:50'), [hh(a.s), hh(b.s)]);
  ok('2 長さが元どおり', a.e - a.s === 120 * 6e4 && b.e - b.s === 120 * 6e4);
  ok('2 起床の実績は1件', W.plan.ev.filter(x => /^起床/.test(x.t)).length === 1 && W.plan.ev.some(x => x.t === '起床 13:35（実績）'));
}
// 3 昼寝：重なった予定だけ置き直し、終わった予定は動かさない
{
  const W = world(); W.sleeps = [[at('02:00'), at('08:50')]];
  const a = W.block('研究', '09:00', '10:30', '研究', true, 60), b = W.block('統計', '13:00', '14:30', '勉強', false, 60), c = W.block('記事', '15:00', '16:00', '記事', false, 30);
  W.tick(at('08:55')); const a0 = [a.s, a.e];
  b.s = at('13:00'); b.e = at('14:30'); c.s = at('15:00'); c.e = at('16:00');
  W.sleeps.push([at('13:10'), at('14:40')]); W.tick(at('15:10'));
  ok('3 終わった予定はそのまま', a.s === a0[0] && a.e === a0[1]);
  ok('3 始まった予定はそのまま', c.s === at('15:00') && c.e === at('16:00'));
  ok('3 昼寝に重なった予定は後ろへ', b.s === at('16:00'), hh(b.s));
  ok('3 昼寝の実績', W.plan.ev.some(x => x.t === '昼寝（実績）' && x.s === at('13:10') && x.e === at('14:40')));
}
// 4 削る順：遠い勉強 → 記事 → 目視選定 → ジム。締切14日以内の勉強は残る
{
  const mk = free => {
    const W = world(); W.sleeps = [[at('02:00'), at('11:55')]];
    const L = { near: W.block('TOEIC', '09:00', '10:00', '勉強', false, 60, '2026-12-05'), far: W.block('統計', '10:00', '11:00', '勉強', false, 60, '2027-03-01'), art: W.block('記事', '11:00', '12:00', '記事', false, 60), eye: W.block('目視選定', '12:00', '13:00', '研究', false, 60), gym: W.block('ジム', '13:00', '14:00', 'ジム', false, 60), must: W.block('発表準備', '14:00', '15:00', '研究', true, 60) };
    W.busy(W.main, '予定', '12:00', '12:00'); W.main.ev = []; const end = 12 + free; if (end < 24) W.busy(W.main, '外出', String(end) + ':00', '23:59');
    W.tick(at('12:00')); return { L, gone: Object.keys(L).filter(k => L[k].allDay), W };
  };
  [[6, ''], [5, 'far'], [4, 'far,art'], [3, 'far,art,eye'], [2, 'far,art,eye,gym'], [1, 'near,far,art,eye,gym']].forEach(([f, want]) => { const g = mk(f).gone.join(); ok('4 空き' + f + '時間', g === want, g); });
  const { L, W } = mk(1);
  const wk = W.plan.ev.find(x => /^起床/.test(x.t));
  ok('4 翌日へはカレンダーに出さず、起床の説明欄に書く', !W.plan.ev.some(x => /翌日へ/.test(x.t)) && /■ 統計（60分）\n種類: 勉強/.test(wk.desc), wk.desc);
  W.main.ev = []; W.sleeps = [[at('02:00'), at('12:20')]]; W.tick(at('12:30'));
  const back = real(W).filter(x => !x.allDay);
  ok('4 空きができたら戻る', back.length === 6 && back.every(x => x.e - x.s === 36e5) && back.some(x => x.t === '統計' && /締切: 2027-03-01/.test(x.desc)) && !W.plan.ev.find(x => /^起床/.test(x.t)).desc, back.map(x => x.t + hh(x.s)));
}
// 5 ジムの時間帯・月曜の固定の授業
{
  const W = world(); W.sleeps = [[at('02:00'), at('08:00')]]; const g = W.block('ジム', '18:00', '19:30', 'ジム', false, 60, '', '18:00-23:00');
  W.tick(at('08:20')); ok('5 ジムは18時以降', g.s === at('18:00'), hh(g.s));
  const M = '2026-12-07', W2 = world(); W2.now = at('06:00', M); const x = W2.block('研究', '08:00', '09:00', '研究', true, 60, '', '19:30-23:00'); x.s = at('08:00', M); x.e = at('09:00', M);
  W2.sleeps = [[at('02:00', M), at('08:00', M)]]; W2.tick(at('08:20', M)); ok('5 月曜は授業を避ける', x.s === at('21:10', M), hh(x.s));
}
// 5b 検知が届く前に始まった予定に、必須が押し出されない
{
  const W = world(); W.sleeps = [[at('02:00'), at('11:55')]]; const o = W.block('記事', '12:00', '13:00', '記事', false, 60), m = W.block('発表準備', '14:00', '15:00', '研究', true, 60);
  W.busy(W.main, '外出', '13:15', '23:59'); W.tick(at('12:10')); ok('5b 必須が先', m.s === at('12:10') && !m.allDay && o.allDay);
}
// 5c 縮めた予定は、空きが戻ったら元の長さに戻る
{
  const W = world(); W.sleeps = [[at('02:00'), at('09:00')]]; const a = W.block('統計', '08:00', '10:00', '勉強', false, 60, '2027-03-01'); const x = W.busy(W.main, '外出', '10:30', '23:59');
  W.tick(at('09:20')); ok('5c 縮む', a.e - a.s === 60 * 6e4); W.main.ev = []; W.sleeps = [[at('02:00'), at('09:30')]]; W.tick(at('09:50')); ok('5c 元の長さに戻る', a.e - a.s === 120 * 6e4, (a.e - a.s) / 6e4);
}
// 5d 夜がふさがってジムだけ入らない日に、昼の勉強を道連れにしない
{
  const W = world(); W.sleeps = [[at('02:00'), at('09:00')]]; const a = W.block('統計', '08:00', '10:00', '勉強', false, 60, '2027-03-01'), g = W.block('ジム', '19:00', '20:30', 'ジム', false, 60, '', '18:00-23:00');
  W.busy(W.main, 'バイト', '17:00', '23:30'); W.tick(at('09:20')); ok('5d ジムだけ翌日へ', g.allDay && !a.allDay); ok('5d 勉強は縮まない', a.e - a.s === 120 * 6e4, (a.e - a.s) / 6e4);
}
// 6 触ってはいけないもの
{
  const W = world(); W.sleeps = [[at('02:00'), at('09:00')]];
  const m = W.busy(W.main, '共有の予定', '10:00', '12:00'), s = W.busy(W.mine, '請求の確認', '13:00', '13:30'), p = new Ev(W.plan, '手で入れた予定', at('09:30'), at('10:30')); W.plan.ev.push(p);
  const t = W.block('明日の計画', '10:00', '11:00', '研究', true, 60); t.s += 864e5; t.e += 864e5;
  W.block('研究', '08:00', '11:00', '研究', true, 60); W.tick(at('09:20'));
  ok('6 共有・自分用・印なし・明日に書かない', m.writes + s.writes + p.writes + t.writes === 0);
  ok('6 共有・自分用に作らない', W.main.created + W.mine.created === 0);
}
// 7 提案だけの期間
{
  const W = world({ proposal: true }); const a = W.block('研究', '08:00', '10:00', '研究', true, 60); W.sleeps = [[at('02:00'), at('11:00')]]; W.tick(at('11:20'));
  ok('7 予定は動かない', a.s === at('08:00') && a.writes === 0);
  const n = W.plan.ev.filter(x => /^【提案】/.test(x.t)); ok('7 提案が1件', n.length === 1 && /11:20〜13:20 研究/.test(n[0].desc), n.map(x => x.desc));
  W.sleeps = [[at('02:00'), at('12:00')]]; W.tick(at('12:20')); const n2 = W.plan.ev.filter(x => /^【提案】/.test(x.t)); ok('7 提案は差し替え', n2.length === 1 && /12:20〜/.test(n2[0].desc));
}
// 8 片付け：2日以上前・印つきだけ
{
  const W = world(); const mk = (d, marked, allDay) => { const b = W.block('x' + d, '10:00', '11:00', '研究', true, 60); b.s = allDay ? at('00:00', d) : at('10:00', d); b.e = allDay ? at('00:00', d) + 864e5 : at('11:00', d); b.allDay = allDay; if (!marked) b.desc = 'メモ'; return b; };
  const a = mk('2026-11-30', true), b = mk('2026-12-01', true), c = mk('2026-11-30', false), d = mk('2026-11-30', true, true), e = mk('2026-12-01', true, true); delete W.props.cleaned; W.tick(at('06:10'));
  const has = x => W.plan.ev.includes(x); ok('8 2日前の印つきは消える', !has(a) && !has(d)); ok('8 前日は残る', has(b) && has(e)); ok('8 印なしは残る', has(c));
}
// 9 失敗したとき
{
  const W = world(); const a = W.block('研究', '08:00', '10:00', '研究', true, 60); W.sleeps = [[at('02:00'), at('09:00')]];
  const thr = f => { try { f(); return false; } catch (e) { return true; } };
  W.status = 500; ok('9 取得の失敗は止まる', thr(() => W.tick(at('09:20'))) && a.writes === 0);
  W.status = 200; W.tokenError = 'server_error'; thr(() => W.tick(at('09:25'))); ok('9 一時的な失敗では知らせない', !W.plan.ev.some(x => /要対応/.test(x.t)));
  W.tokenError = 'invalid_grant'; thr(() => W.tick(at('09:30'))); thr(() => W.tick(at('09:35'))); ok('9 許可切れは1日1件', W.plan.ev.filter(x => /要対応/.test(x.t)).length === 1);
  W.tokenError = null; W.tick(at('09:40')); ok('9 直ったら消えて組み直す', !W.plan.ev.some(x => /要対応/.test(x.t)) && a.s === at('09:40'), hh(a.s));
}
// 10 乱数2000通り：重ならない・空き時間の外に出ない・必須を不必要に落とさない
{
  let seed = 7; const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  let bad = { overlap: 0, range: 0, early: 0, len: 0, reqLost: 0 };
  for (let k = 0; k < 2000; k++) {
    const W = world(); const wake = at('07:00') + rnd(96) * 5 * 6e4; W.sleeps = [[at('02:00'), wake]];
    const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    for (let i = 0, n = 1 + rnd(7); i < n; i++) { const s = 420 + rnd(150) * 5, len = 30 + rnd(10) * 15; W.block('b' + i, hm(s), hm(Math.min(1435, s + len)), ['勉強', '研究', '記事', 'ジム', '就活'][rnd(5)], rnd(3) === 0, 15 + rnd(4) * 15, rnd(2) ? '2026-12-05' : '', rnd(5) === 0 ? '18:00-23:00' : ''); }
    for (let i = 0, n = rnd(3); i < n; i++) { const s = 600 + rnd(100) * 5; W.busy(W.main, 'x', hm(s), hm(Math.min(1435, s + 60 + rnd(4) * 30))); }
    const orig = new Map(real(W).map(x => [x, (x.e - x.s) / 6e4])), now = wake + rnd(8) * 5 * 6e4; W.tick(now);
    const L = real(W).filter(x => !x.allDay);
    if (L.some(x => x.s < now && x.writes)) bad.early++;
    if (L.some(x => x.writes && x.e > at('00:00') + 864e5)) bad.range++;
    const mv = L.filter(x => x.writes); if (overlap(mv) || mv.some(x => W.main.ev.some(b => x.s < b.e && x.e > b.s))) bad.overlap++;
    if (mv.some(x => (x.e - x.s) / 6e4 > orig.get(x))) bad.len++;
    const isReq = x => /必須: はい/.test(x.desc); if ([...orig.keys()].some(x => x.allDay && isReq(x) && !/18:00/.test(x.desc)) && L.some(x => x.writes && !isReq(x) && !/18:00/.test(x.desc))) bad.reqLost++;
  }
  ok('10 乱数2000通り（重なり・はみ出し・早すぎ・長さ）', !bad.overlap && !bad.range && !bad.early && !bad.len, bad); console.log('乱数2000通り', JSON.stringify(bad));
}
// 11 計画を書く側（別のAI）が最初に書いた計画（2026-12-02）で見つけた穴
{
  const mk = W => {
    W.sleeps = [[at('02:00'), at('09:37')]]; W.busy(W.main, 'ライブ', '17:00', '21:00');
    return { toeic: W.block('TOEIC', '09:30', '11:30', '勉強', true, 120, '2026-12-05'), lunch: W.block('昼食', '11:30', '12:15', '生活', true, 30, '', '11:00-14:00'),
      lab: W.block('研究', '12:15', '14:05', '研究', true, 60), au: W.block('店', '14:05', '15:15', '生活', true, 70, '', '10:00-20:00'), mv: W.block('移動', '16:00', '17:00', '生活', true, 60, '', '16:00-17:00') };
  };
  const W = world(), c = W.block('ライブの写し', '17:00', '21:00', '生活', true, 240), x = mk(W); W.tick(at('09:54'));
  ok('11 写しは動かさず、ほかを押し出さない', c.s === at('17:00') && !c.writes && !c.allDay && !real(W).some(b => b.allDay));
  ok('11 時間帯があっても元の順のまま', x.toeic.s < x.lunch.s && x.lunch.s < x.lab.s && x.lab.s < x.au.s, [x.toeic, x.lunch, x.lab, x.au].map(b => hh(b.s)));
  ok('11 時刻の決まった移動は動かない', x.mv.s === at('16:00') && x.mv.e === at('17:00'), hh(x.mv.s));
  const V = world(), y = mk(V); V.sleeps = [[at('02:00'), at('11:00')]]; V.tick(at('11:17'));
  ok('11 順番を崩す前に縮める', y.lab.s < y.au.s && y.au.e <= at('16:00') && y.lab.e - y.lab.s === 60 * 6e4, [y.lab, y.au].map(b => hh(b.s)));
}
// 12 起きてから最初の予定まで空ける（本番の値は60分）
{
  const day = (wake, now) => {
    const W = world({ prep: 60 }); W.sleeps = [[at('02:00'), at(wake)]]; W.busy(W.main, 'ライブ', '17:00', '21:00');
    const x = { toeic: W.block('TOEIC', '09:30', '11:30', '勉強', true, 120, '2026-12-05'), lunch: W.block('昼食', '11:30', '12:15', '生活', true, 30, '', '11:00-14:00'), lab: W.block('研究', '12:15', '14:05', '研究', true, 60),
      au: W.block('店', '14:05', '15:15', '生活', true, 60, '', '10:00-21:00'), lab2: W.block('研究2', '15:35', '16:00', '研究', false, 25), go: W.block('行き', '16:00', '17:00', '生活', true, 60, '', '16:00-17:00'), back: W.block('帰り', '21:00', '22:00', '生活', true, 60, '', '21:00-22:00') };
    W.tick(at(now)); x.W = W; return x;
  };
  ok('12 本番の値は60', world().prep === 60);
  const a = day('09:37', '09:54');
  ok('12 起床の60分後より前に置かない', real(a.W).every(b => b.allDay || b.s >= at('10:37')), real(a.W).map(b => hh(b.s)));
  ok('12 最初は10:40のTOEIC', a.toeic.s === at('10:40') && a.toeic.e === at('12:40'), hh(a.toeic.s));
  ok('12 順番を保ち、必須は全部入る', [a.toeic, a.lunch, a.lab, a.au, a.go].every((b, i, L) => !b.allDay && (!i || b.s >= L[i - 1].e)), [a.toeic, a.lunch, a.lab, a.au, a.go].map(b => hh(b.s)));
  ok('12 行き帰りは動かない', a.go.s === at('16:00') && a.back.s === at('21:00'));
  a.W.tick(at('09:59')); ok('12 変化が無ければ書かない', a.toeic.s === at('10:40'));
  const b = day('11:30', '11:47'); ok('12 起床が遅くても店・行き帰りは残る', !b.au.allDay && b.go.s === at('16:00') && b.back.s === at('21:00') && !overlap([...real(b.W), ...b.W.main.ev]), real(b.W).map(x => x.t + hh(x.s)));
  const c = world({ prep: 60 }), d = c.block('研究', '09:30', '11:30', '研究', true, 60); c.sleeps = [[at('02:00'), at('09:20')]]; c.tick(at('09:37'));
  ok('12 検知の前に始まった予定も60分後へ', d.s === at('10:20'), hh(d.s));
  c.sleeps = [[at('02:00'), at('09:20')], [at('10:00'), at('10:50')]]; c.tick(at('11:05')); ok('12 二度寝のあとも置き直す', !d.allDay && d.s >= at('11:05'), hh(d.s));
  let seed = 11; const rnd = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; let bad = 0;
  for (let k = 0; k < 2000; k++) {
    const W = world({ prep: 60 }), wake = at('07:00') + rnd(96) * 5 * 6e4; W.sleeps = [[at('02:00'), wake]];
    const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    for (let i = 0, n = 1 + rnd(7); i < n; i++) { const s = 420 + rnd(150) * 5; W.block('b' + i, hm(s), hm(Math.min(1435, s + 30 + rnd(10) * 15)), ['勉強', '研究', '記事', 'ジム', '就活'][rnd(5)], rnd(3) === 0, 15 + rnd(4) * 15, '', rnd(5) === 0 ? '18:00-23:00' : ''); }
    for (let i = 0, n = rnd(3); i < n; i++) { const s = 600 + rnd(100) * 5; W.busy(W.main, 'x', hm(s), hm(Math.min(1435, s + 60 + rnd(4) * 30))); }
    W.tick(wake + rnd(8) * 5 * 6e4);
    const mv = real(W).filter(x => !x.allDay && x.writes);
    if (overlap(mv) || mv.some(x => x.s < wake + 36e5 || x.e > at('00:00') + 864e5 || W.main.ev.some(b => x.s < b.e && x.e > b.s))) bad++;
  }
  ok('12 乱数2000通り（重なり・はみ出し・60分より前）', !bad, bad);
}
// 13 動き始める日の指定：当日の途中で設定を変えても、その日の予定は動かない
{
  ok('13 本番の値は日付', /^\d{4}-\d{2}-\d{2}$/.test(world().moveFrom), world().moveFrom);
  const mk = () => { const W = world({ proposal: true, prep: 60 }); W.sleeps = [[at('02:00'), at('09:37')]]; W.a = W.block('TOEIC', '09:30', '11:30', '勉強', true, 120); W.tick(at('09:54')); return W; };
  const A = mk(); A.cfg.moveFrom = '2026-12-03'; A.tick(at('13:00')); ok('13 翌日から：当日は動かない', A.a.s === at('09:30') && A.a.writes === 0);
  A.sleeps.push([at('14:00'), at('15:00')]); A.tick(at('15:20')); ok('13 翌日から：昼寝のあとも提案だけ', A.a.writes === 0 && A.plan.ev.filter(x => /^【提案】/.test(x.t)).length === 1);
  const N = '2026-12-03', b = A.block('研究', '09:00', '11:00', '研究', true, 60); b.s = at('09:00', N); b.e = at('11:00', N);
  A.tick(at('08:00', N)); ok('13 翌日：起床前は動かない', b.writes === 0);
  A.sleeps = [[at('02:00', N), at('09:30', N)]]; A.tick(at('09:47', N)); ok('13 翌日：予定が動く', b.s === at('10:30', N) && !A.plan.ev.some(x => x.s >= at('00:00', N) && /^【提案】/.test(x.t)), hh(b.s));
  const B = mk(); B.cfg.moveFrom = D; B.tick(at('10:10')); ok('13 起きて60分以内の切り替え：提案どおり', B.a.s === at('10:40') && !B.plan.ev.some(x => /^【提案】/.test(x.t)), hh(B.a.s));
  const C = mk(); C.tick(at('13:00')); ok('13 変えなければ何も書かない', C.a.writes === 0);
}
// 14 二度寝・昼寝で全部は入らなくなっても、時刻の決まった移動は落とさない
{
  const mk = () => { const W = world({ prep: 60 }); W.busy(W.main, 'ライブ', '17:00', '21:00'); W.au = W.block('店', '14:05', '15:15', '生活', true, 60, '', '10:00-21:00');
    W.go = W.block('行き', '16:00', '17:00', '生活', true, 60, '', '16:00-17:00'); W.lab = W.block('研究', '15:35', '16:00', '研究', false, 25); W.back = W.block('帰り', '21:00', '22:00', '生活', true, 60, '', '21:00-22:00'); return W; };
  const W = mk(); W.sleeps = [[at('02:00'), at('12:40')], [at('13:00'), at('15:30')]]; W.tick(at('15:47'));
  ok('14 行き帰りは残り、店が翌日へ', W.go.s === at('16:00') && !W.go.allDay && W.back.s === at('21:00') && W.au.allDay, real(W).map(b => b.t + hh(b.s)));
  const V = mk(); V.sleeps = [[at('01:00'), at('04:00')]]; V.tick(at('04:17')); V.sleeps.push([at('04:40'), at('09:37')]); V.tick(at('09:54'));
  const U = mk(); U.sleeps = [[at('02:00'), at('09:37')]]; U.tick(at('09:54'));
  ok('14 夜中に目が覚めても、二度寝のあとは直接起きたときと同じ', real(V).map(b => b.t + b.s).join() === real(U).map(b => b.t + b.s).join(), real(V).map(b => b.t + hh(b.s)));
}
// 15 カレンダーを共有している相手が入れた予定は空きを埋めない／時刻の決まった予定は当日に残す（2026-12-03 11:45起床の日の再現）
{
  const W = world({ prep: 60 }); W.sleeps = [[at('03:00'), at('11:45')]];
  const other = W.busy(W.main, '共有相手の予定', '12:00', '22:50'); other.by = 'shared@example.com';
  const mine = W.busy(W.main, 'バイト', '18:00', '22:00');
  const go = W.block('出先へ移動', '12:20', '13:00', '生活', true, 40, '', '12:20-13:00');
  const ob = W.block('事前説明会', '13:00', '13:30', '就活', true, 30, '', '13:00-13:30');
  const lab = W.block('作業（出先）', '13:30', '15:30', '研究', true, 60, '', '12:00-16:00');
  const eng = W.block('英語', '15:30', '16:30', '勉強', false, 30, '2026-12-05');
  W.tick(at('11:58'));
  ok('15 説明会は13:00のまま', ob.s === at('13:00') && !ob.writes, hh(ob.s));
  ok('15 移動も時刻どおり残る', go.s === at('12:20') && !go.allDay, hh(go.s));
  ok('15 共有相手の予定の時間にも置く・自分のバイトには重ねない', !lab.allDay && !eng.allDay && real(W).filter(x => x.writes && !x.allDay).every(x => x.e <= at('18:00') || x.s >= at('22:00')), real(W).map(x => x.t + hh(x.s)));
  ok('15 「翌日へ」の終日は1件も無い', !W.plan.ev.some(x => x.allDay));
}
// 16 「翌日へ」を消したあと、二度寝しても繰り越しは失われない（夜中に起きた日と直接起きた日で同じ結果）
{
  const mk = () => { const W = world({ prep: 60 }); W.busy(W.main, '外出', '13:00', '23:59');
    W.a = W.block('研究', '09:00', '11:00', '研究', true, 60); W.b = W.block('記事', '11:00', '12:00', '記事', false, 60); W.c = W.block('統計', '12:00', '13:00', '勉強', false, 60, '2027-03-01'); return W; };
  const V = mk(); V.sleeps = [[at('01:00'), at('04:00')]]; V.tick(at('04:17')); V.sleeps.push([at('04:40'), at('10:30')]); V.tick(at('10:47'));
  const U = mk(); U.sleeps = [[at('02:00'), at('10:30')]]; U.tick(at('10:47'));
  const sig = W => real(W).filter(x => !/^起床|昼寝/.test(x.t)).map(x => x.t + hh(x.s)).sort().join() + '|' + JSON.parse(W.props.carry).items.map(x => x.title).sort().join();
  ok('16 二度寝のあとも同じ', sig(V) === sig(U), [sig(V), sig(U)]);
  ok('16 送ったものは控えにある', JSON.parse(U.props.carry).items.length > 0 && real(U).length + JSON.parse(U.props.carry).items.length === 3, sig(U));
}
console.log(fails ? `${fails}/${checks} 件が失敗` : `${checks}件すべて通過`);
process.exit(fails ? 1 : 0);
