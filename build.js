// src の3つを、Apps Scriptに貼る1つのファイル dist/wake_plan.gs にまとめる。実行: node build.js
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8').replace(/\r\n/g, '\n').replace(/^if \(typeof module.*$/gm, '').trimEnd();
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'wake_plan.gs'),
  '// 自動生成：build.js（直すのは src の3ファイル）。起きた時刻から「今日の計画」を組み直す\n\n'
  + ['gas_main.js', 'wake_judge.js', 'plan_core.js'].map(read).join('\n\n// ══════════════════════════════\n\n') + '\n');
console.log('dist/wake_plan.gs を作りました');
