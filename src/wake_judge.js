// 起床の判定（Apps Script・Node共通。外部への通信はしない）
// 決まりは README の「起床の判定」
// mainSleep / nap の印は使わない（3時間未満の朝の睡眠がnap扱いになり、起床を取りこぼすため）。
var WAKE_CONFIG = {
  nightStartHour: 20, // この時刻以降に始まった睡眠は「夜の睡眠」
  nightEndHour: 9,    // この時刻より前に始まった睡眠は「夜の睡眠」（8:45開始の二度寝も含む）
  minNightMin: 60,    // 夜の睡眠とみなす最短
  minNapMin: 20,      // 昼寝とみなす最短
  settleMin: 0        // 終わりの時刻からこれだけ経つまで起床と決めない
};

// sessions: [{start: ms, end: ms}]（JST換算前のUTCミリ秒）、now: ms、dayStart: その日の0:00(JST)のms
// 返り値: {wake: ms|null, sleepStart: ms|null, naps: [{start,end}], pending: bool}
function judgeWake(sessions, now, dayStart, cfg) {
  cfg = cfg || WAKE_CONFIG;
  var H = 3600000, M = 60000, dayEnd = dayStart + 24 * H;
  var nightFrom = dayStart - (24 - cfg.nightStartHour) * H; // 前日20:00
  var nightTo = dayStart + cfg.nightEndHour * H;            // 当日9:00
  var night = null, naps = [];
  sessions.slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (s) {
    if (s.end <= dayStart || s.end > now || s.end >= dayEnd) return;
    var len = (s.end - s.start) / M;
    if (s.start >= nightFrom && s.start < nightTo) {
      if (len >= cfg.minNightMin && (!night || s.end > night.end)) night = s;
    } else if (s.start >= nightTo && len >= cfg.minNapMin) {
      naps.push({ start: s.start, end: s.end });
    }
  });
  var pending = !!night && (now - night.end) / M < cfg.settleMin;
  return {
    wake: night && !pending ? night.end : null,
    sleepStart: night ? night.start : null,
    naps: naps,
    pending: pending
  };
}

if (typeof module !== 'undefined') module.exports = { judgeWake: judgeWake, WAKE_CONFIG: WAKE_CONFIG };
