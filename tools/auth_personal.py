# -*- coding: utf-8 -*-
r"""個人用モードの鍵で1回ログインし、睡眠データが取れるかを確かめる（2026-12-01）。
鍵と許可は ~/.fitbit-wake/ に置く（リポジトリやクラウド同期のフォルダの外）。鍵・トークンは画面に表示しない。
実行: python tools/auth_personal.py          ログインして確認
      python tools/auth_personal.py --check  保存済みの許可だけで確認（切れていないかを見る）
"""
import base64, datetime, hashlib, http.server, json, secrets, sys, urllib.error, urllib.parse, urllib.request, webbrowser
from pathlib import Path

DIR = Path.home() / ".fitbit-wake"
TOKEN = DIR / "token.json"
SCOPES = ["https://www.googleapis.com/auth/googlehealth." + s + ".readonly" for s in
          ("activity_and_fitness", "health_metrics_and_measurements", "sleep", "nutrition")]


def load_client():
    files = sorted(DIR.glob("client_secret*.json"), key=lambda p: p.stat().st_mtime)
    if not files:
        sys.exit(f"鍵のJSONが {DIR} にありません。ダウンロードしたファイルをここに移してください。")
    data = json.loads(files[-1].read_text(encoding="utf-8"))
    if "installed" not in data:
        sys.exit("デスクトップアプリの鍵ではありません。")
    return data["installed"]


def post(url, form):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(form).encode())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        body = json.loads(e.read().decode("utf-8", "replace") or "{}")
        sys.exit(f"許可の取得に失敗（{e.code}）: {body.get('error')} {body.get('error_description', '')}")


def login(c):
    got = {}

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if q.get("state", [""])[0] == state and ("code" in q or "error" in q):
                got.update({k: v[0] for k, v in q.items()})
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write("受け取りました。この画面は閉じて大丈夫です。".encode("utf-8"))

        def log_message(self, *a):
            pass

    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    srv.timeout = 5
    redirect = f"http://127.0.0.1:{srv.server_port}/"
    url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode({
        "client_id": c["client_id"], "redirect_uri": redirect, "response_type": "code", "scope": " ".join(SCOPES),
        "access_type": "offline", "prompt": "consent", "state": state,
        "code_challenge": challenge, "code_challenge_method": "S256"})
    print("ブラウザで許可の画面を開きます。5分以内に許可してください。")
    webbrowser.open(url)
    end = datetime.datetime.now() + datetime.timedelta(minutes=5)
    while not got and datetime.datetime.now() < end:
        srv.handle_request()
    srv.server_close()
    if "code" not in got:
        sys.exit(f"許可を受け取れませんでした（{got.get('error', '時間切れ')}）。")
    t = post("https://oauth2.googleapis.com/token", {
        "client_id": c["client_id"], "client_secret": c["client_secret"], "grant_type": "authorization_code",
        "code": got["code"], "redirect_uri": redirect, "code_verifier": verifier})
    if not t.get("refresh_token"):
        sys.exit("refresh tokenが返りませんでした。")
    TOKEN.write_text(json.dumps({"refresh_token": t["refresh_token"], "scope": t.get("scope"),
                                 "granted_at": datetime.datetime.now().isoformat(timespec="seconds")}), encoding="utf-8")
    print("許可された範囲:", ", ".join(x.rsplit("/", 1)[-1] for x in t.get("scope", "").split()))
    if t.get("refresh_token_expires_in"):
        print("注意：許可に期限があります →", round(t["refresh_token_expires_in"] / 86400, 1), "日")
    else:
        print("許可の期限の表示なし")


def check(c):
    s = json.loads(TOKEN.read_text(encoding="utf-8"))
    t = post("https://oauth2.googleapis.com/token", {
        "client_id": c["client_id"], "client_secret": c["client_secret"],
        "grant_type": "refresh_token", "refresh_token": s["refresh_token"]})
    age = datetime.datetime.now() - datetime.datetime.fromisoformat(s["granted_at"])
    print(f"許可は有効（許可から{age.total_seconds() / 86400:.1f}日）")
    req = urllib.request.Request("https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints?pageSize=3",
                                 headers={"Authorization": "Bearer " + t["access_token"]})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            pts = json.load(r).get("dataPoints", [])
    except urllib.error.HTTPError as e:
        sys.exit(f"睡眠の取得に失敗（{e.code}）: {e.read().decode('utf-8', 'replace')[:300]}")
    print("睡眠の記録:", len(pts), "件")
    for p in pts:
        i = p["sleep"]["interval"]
        f = lambda x: datetime.datetime.fromisoformat(x.replace("Z", "+00:00")).astimezone().strftime("%m-%d %H:%M")
        print(" ", f(i["startTime"]), "→", f(i["endTime"]))


if __name__ == "__main__":
    client = load_client()
    if "--check" not in sys.argv:
        login(client)
    check(client)
