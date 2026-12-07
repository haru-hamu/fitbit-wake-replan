// ▼ 設定
var CONFIG = {
  moveFrom: '2000-01-01',      // この日から予定を動かす。それより前の日は「【提案】」を1件書くだけ（最初の1週間を提案だけにするなら、1週間後の日付）
  planCalendar: '今日の計画',
  readCalendars: [],           // メインのほかに読むカレンダーのID（読むだけ）。例: ['xxxx@group.calendar.google.com']
  readDefault: true,           // メインのカレンダーも読む（読むだけ）
  othersBusy: false,           // 共有カレンダーで、自分以外が作った予定（カレンダーを共有している相手の予定）も埋まっている時間とみなすか
  fixed: [],                   // カレンダーに無い毎週の予定。例: [{ weekday: 1, start: '19:40', end: '21:10', until: '2027-02-28' }]（weekday: 0=日〜6=土）
  dayEndHour: 24,              // この時刻までに収める
  prepMin: 60,                 // 起きてから最初の予定まで空ける分
  restartMin: 30,              // 起床が変わった直後、始まってこの分数以内の予定は置き直す
  gapMin: 0,                   // 予定と予定の間を空ける分
  studyKeepDays: 14,           // 締切がこの日数以内の勉強は最後まで残す
  keepDays: 1                  // 今日からこの日数前までの計画は残す（それより前は消す）
};
var TAG = { kind: 'wakeKind', origMin: 'wakeOrigMin', origStart: 'wakeOrigStart' };
var H = 3600000, DAY = 24 * H;

/** 最初に1回だけ手で実行する：カレンダーを作り、5分おきの自動実行を登録する */
function setup() {
  if (Session.getScriptTimeZone() !== 'Asia/Tokyo') throw new Error('プロジェクトの設定でタイムゾーンを東京にしてください');
  var token = accessToken_();              // 許可が使えるかを先に確かめる
  var n = fetchSleeps_(token, startOfDay_(Date.now())).length;
  var cal = planCalendar_();
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'tick'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  console.log(JSON.stringify({ calendar: cal.getName(), sleeps: n }));
  tick();
}

/** 自動実行の本体（5分おき） */
function tick() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var now = Date.now(), day = startOfDay_(now), ymd = ymd_(day);
    var cal = planCalendar_();
    if (props.getProperty('cleaned') !== ymd) { cleanup_(cal, day); props.setProperty('cleaned', ymd); }
    var token;
    try { token = accessToken_(); } catch (e) {
      if (/invalid_grant/.test(e.message)) warnExpired_(cal, day, props, ymd);
      throw e;
    }
    if (props.getProperty('expiredOn')) { removeNotes_(cal, day, '【要対応】'); props.deleteProperty('expiredOn'); }
    var w = judgeWake(fetchSleeps_(token, day), now, day, WAKE_CONFIG);
    if (w.wake === null) return;           // まだ起きていない
    var proposal = ymd < CONFIG.moveFrom;
    var sig = JSON.stringify([ymd, proposal, w.wake, w.naps]);
    if (props.getProperty('sig') === sig) return; // 起床・昼寝が前回と同じなら何もしない（手で動かした予定を守る）
    var last = JSON.parse(props.getProperty('sig') || '[]');
    var res = apply_(cal, w, last[0] !== ymd || last[2] !== w.wake, now, day, proposal);
    props.setProperty('sig', sig);
    console.log(JSON.stringify(res));
  } finally { lock.releaseLock(); }
}

// ─────────────── Fitbit（Google Health API） ───────────────

/** スクリプト プロパティ FITBIT_AUTH（{client_id, client_secret, refresh_token} のJSON）を使う */
function accessToken_() {
  var raw = PropertiesService.getScriptProperties().getProperty('FITBIT_AUTH');
  if (!raw) throw new Error('スクリプト プロパティ FITBIT_AUTH が未設定です');
  var a = JSON.parse(raw), j = {};
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post', muteHttpExceptions: true,
    payload: { client_id: a.client_id, client_secret: a.client_secret, refresh_token: a.refresh_token, grant_type: 'refresh_token' }
  });
  try { j = JSON.parse(res.getContentText()); } catch (e) { j = {}; }
  if (res.getResponseCode() !== 200) throw new Error('許可を更新できません: HTTP ' + res.getResponseCode() + ' ' + (j.error || ''));
  return j.access_token;
}

/** 昨日0時以降に終わった睡眠 → [{start,end}] */
function fetchSleeps_(token, day) {
  var filter = 'sleep.interval.end_time >= "' + new Date(day - DAY).toISOString().replace('.000', '') + '"';
  var out = [], page = '';
  for (var i = 0; i < 5; i++) {
    var res = UrlFetchApp.fetch('https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints?pageSize=25&filter='
      + encodeURIComponent(filter) + (page ? '&pageToken=' + encodeURIComponent(page) : ''),
      { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('睡眠を取れません: HTTP ' + res.getResponseCode());
    var j = JSON.parse(res.getContentText());
    (j.dataPoints || []).forEach(function (p) {
      out.push({ start: Date.parse(p.sleep.interval.startTime), end: Date.parse(p.sleep.interval.endTime) });
    });
    page = j.nextPageToken;
    if (!page) break;
  }
  return out;
}

// ─────────────── カレンダー ───────────────

/** 専用カレンダー。作ったときのIDを覚えておく（同じ名前の別カレンダーには書かない） */
function planCalendar_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('planCalendarId');
  if (id) {
    var c = CalendarApp.getCalendarById(id);
    if (!c) throw new Error('「' + CONFIG.planCalendar + '」が見つかりません。作り直すなら planCalendarId を消して setup を実行');
    return c;
  }
  var made = CalendarApp.createCalendar(CONFIG.planCalendar, { timeZone: 'Asia/Tokyo', color: CalendarApp.Color.GRAY });
  props.setProperty('planCalendarId', made.getId());
  return made;
}

/** 今日の計画ブロックを読む（印のあるものだけ） */
function readBlocks_(cal, day) {
  var out = [];
  carry_(day).forEach(function (x, i) {                    // 翌日へ送ったもの（カレンダーには無い）。空きができたら戻す
    var b = parseBlockNote(x.desc);
    if (!b) return;
    b.id = 'carry' + i; b.ev = null; b.title = x.title; b.desc = x.desc; b.loc = x.loc || '';
    b.start = day; b.end = day + DAY; b.unplaced = true; b.origMin = x.origMin; b.origStart = x.origStart;
    out.push(b);
  });
  cal.getEvents(new Date(day), new Date(day + DAY)).forEach(function (ev) {
    if (ev.getTag(TAG.kind)) return;                       // 起床・昼寝・提案
    var b = parseBlockNote(ev.getDescription());
    var start = ev.getStartTime().getTime(), end = ev.getEndTime().getTime(), allDay = ev.isAllDayEvent();
    if (!b || start < day) return;                         // 印なし・前日から続くものは触らない
    if (allDay && !ev.getTag(TAG.origMin)) return;         // 所要時間の分からない終日は触らない
    b.id = ev.getId(); b.ev = ev; b.title = ev.getTitle().replace(/^【翌日へ】/, '');
    b.desc = ev.getDescription(); b.loc = ev.getLocation() || '';
    b.start = start; b.end = end; b.unplaced = allDay;
    b.origMin = Number(ev.getTag(TAG.origMin)) || Math.round((end - start) / 60000);
    b.origStart = Number(ev.getTag(TAG.origStart)) || start;
    out.push(b);
  });
  return out;
}

/** 動かせない予定（読むだけ） */
function readBusy_(day) {
  var cals = CONFIG.readCalendars.map(function (id) { return CalendarApp.getCalendarById(id); });
  if (CONFIG.readDefault) cals.push(CalendarApp.getDefaultCalendar());
  var out = [], me = CalendarApp.getDefaultCalendar().getId(); // メインのカレンダーのID＝自分のメールアドレス（新しい許可が要らない）
  cals.forEach(function (c) {
    if (!c) throw new Error('読むカレンダーが見つかりません'); // 見落としたまま予定を重ねない
    c.getEvents(new Date(day), new Date(day + DAY)).forEach(function (ev) {
      if (ev.isAllDayEvent() || ev.getMyStatus() === CalendarApp.GuestStatus.NO) return;
      var by = ev.getCreators() || [];
      if (!CONFIG.othersBusy && by.length && by.indexOf(me) < 0) return; // カレンダーを共有している相手が入れた予定は、自分の空きを埋めない
      out.push({ start: ev.getStartTime().getTime(), end: ev.getEndTime().getTime() });
    });
  });
  var wd = new Date(day + 9 * H).getUTCDay();
  CONFIG.fixed.forEach(function (f) {
    if (f.weekday === wd && ymd_(day) <= f.until) out.push({ start: day + hm_(f.start), end: day + hm_(f.end) });
  });
  return out.filter(function (x) { return x.end > x.start; });
}

function apply_(cal, w, wakeChanged, now, day, proposal) {
  var blocks = readBlocks_(cal, day);
  var r = replan(blocks, { wake: w.wake, wakeChanged: wakeChanged, naps: w.naps, now: now, dayStart: day, dayEnd: day + CONFIG.dayEndHour * H, busy: readBusy_(day) }, CONFIG);
  removeNotes_(cal, day, '【提案】');
  if (proposal) { writeActuals_(cal, w, day, null); writeProposal_(cal, blocks, r, w, day); return summary_(w, r, true); }
  // 翌日へ送るものは、カレンダーから消す前に控える（「翌日へ」の終日予定を並べるとカレンダーが見にくくなるため、カレンダーには出さない）
  var carried = blocks.filter(function (b) { return r.fixed.indexOf(b.id) < 0 && !r.placed[b.id]; }).map(function (b) {
    return { title: b.title, desc: b.desc, loc: b.loc, origMin: b.origMin, origStart: b.origStart };
  });
  PropertiesService.getScriptProperties().setProperty('carry', JSON.stringify({ ymd: ymd_(day), items: carried }));
  blocks.forEach(function (b) {
    if (r.fixed.indexOf(b.id) >= 0) return;
    var p = r.placed[b.id], ev = b.ev;
    if (!p) { if (ev) ev.deleteEvent(); return; }
    if (!ev) ev = cal.createEvent(b.title, new Date(p.start), new Date(p.end), { description: b.desc, location: b.loc });
    ev.setTag(TAG.origMin, String(b.origMin));   // 先に元の長さを残す（途中で止まっても戻せるように）
    ev.setTag(TAG.origStart, String(b.origStart));
    if (b.ev) ev.setTime(new Date(p.start), new Date(p.end));
    if (ev.getTitle() !== b.title) ev.setTitle(b.title);
    ev.removeAllReminders();
  });
  writeActuals_(cal, w, day, carried);
  return summary_(w, r, false);
}

/** 今日のうちに翌日へ送ったもの（スクリプト プロパティ carry） */
function carry_(day) {
  var c = JSON.parse(PropertiesService.getScriptProperties().getProperty('carry') || '{}');
  return c.ymd === ymd_(day) ? c.items || [] : [];
}

/** 起床・昼寝の実績。毎回作り直す */
function writeActuals_(cal, w, day, carried) {
  cal.getEvents(new Date(day), new Date(day + DAY)).forEach(function (ev) {
    if (ev.getTag(TAG.kind) === 'actual') ev.deleteEvent();
  });
  var add = function (title, s, e, desc) {
    var ev = cal.createEvent(title, new Date(s), new Date(e), desc ? { description: desc } : {});
    ev.setTag(TAG.kind, 'actual'); ev.removeAllReminders();
  };
  // 翌日へ送ったものは、起床の実績の説明欄に書く（翌日の計画を作る側が読む）
  var desc = carried && carried.length ? '翌日へ送った予定（カレンダーには出していない）\n\n' + carried.map(function (x) {
    return '■ ' + x.title + '（' + x.origMin + '分）\n' + String(x.desc || '').replace(/<[^>]+>/g, '').trim() + (x.loc ? '\n場所: ' + x.loc : '');
  }).join('\n\n') : '';
  add('起床 ' + hhmm_(w.wake) + '（実績）', w.wake, w.wake + 15 * 60000, desc);
  w.naps.forEach(function (n) { add('昼寝（実績）', n.start, n.end); });
}

/** 提案だけの期間：終日の1件に書く */
function writeProposal_(cal, blocks, r, w, day) {
  var name = {}; blocks.forEach(function (b) { name[b.id] = b.title; });
  var lines = r.fixed.map(function (id) { return 'そのまま ' + name[id]; });
  Object.keys(r.placed).sort(function (a, b) { return r.placed[a].start - r.placed[b].start; }).forEach(function (id) {
    lines.push(hhmm_(r.placed[id].start) + '〜' + hhmm_(r.placed[id].end) + ' ' + name[id] + (r.shortened.indexOf(id) >= 0 ? '（短縮）' : ''));
  });
  r.carry.forEach(function (id) { lines.push('翌日へ ' + name[id]); });
  var ev = cal.createAllDayEvent('【提案】起床' + hhmm_(w.wake) + 'からの組み直し', new Date(day),
    { description: lines.join('\n') || '計画のブロックがありません' });
  ev.setTag(TAG.kind, 'note'); ev.removeAllReminders();
}

function removeNotes_(cal, day, prefix) {
  cal.getEvents(new Date(day), new Date(day + DAY)).forEach(function (ev) {
    if (ev.getTag(TAG.kind) === 'note' && ev.getTitle().indexOf(prefix) === 0) ev.deleteEvent();
  });
}

/** 許可が切れたとき：終日の予定1件（計画を作る側・通知役が読んで知らせる） */
function warnExpired_(cal, day, props, ymd) {
  if (props.getProperty('expiredOn') === ymd) return;
  var ev = cal.createAllDayEvent('【要対応】Fitbitの許可が切れました', new Date(day), { description: 'PCで tools/auth_personal.py を実行し、FITBIT_AUTH を貼り直す' });
  ev.setTag(TAG.kind, 'note');
  props.setProperty('expiredOn', ymd);
}

/** 2日以上前の計画を消す。印・目印のあるものだけ */
function cleanup_(cal, day) {
  var until = day - CONFIG.keepDays * DAY;
  cal.getEvents(new Date(until - 60 * DAY), new Date(until)).forEach(function (ev) {
    if (ev.getEndTime().getTime() > until) return;
    if (ev.getTag(TAG.kind) || parseBlockNote(ev.getDescription())) ev.deleteEvent();
  });
}

// ─────────────── 小物 ───────────────

function startOfDay_(t) { return Math.floor((t + 9 * H) / DAY) * DAY - 9 * H; }
function ymd_(t) { return new Date(t + 9 * H).toISOString().slice(0, 10); }
function hhmm_(t) { return new Date(t + 9 * H).toISOString().slice(11, 16); }
function hm_(s) { var p = s.split(':'); return (Number(p[0]) * 60 + Number(p[1])) * 60000; }
function summary_(w, r, proposal) {
  return { proposal: proposal, wake: hhmm_(w.wake), naps: w.naps.length, fixed: r.fixed.length, placed: Object.keys(r.placed).length, shortened: r.shortened.length, carry: r.carry.length };
}
