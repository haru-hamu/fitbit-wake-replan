# -*- coding: utf-8 -*-
"""Apps Scriptのスクリプト プロパティ FITBIT_AUTH に貼る値を、クリップボードに入れる（画面には出さない）。
実行: python tools/copy_for_gas.py   終わったら --clear でクリップボードを空にする
"""
import json, subprocess, sys
import auth_personal as a

if "--clear" in sys.argv:
    subprocess.run("clip", input=b" ", check=True)
    print("クリップボードを空にしました。")
else:
    c = a.load_client()
    if not a.TOKEN.exists():
        sys.exit("先に auth_personal.py で許可してください。")
    t = json.loads(a.TOKEN.read_text(encoding="utf-8"))
    value = json.dumps({"client_id": c["client_id"], "client_secret": c["client_secret"], "refresh_token": t["refresh_token"]})
    subprocess.run("clip", input=value.encode("ascii"), check=True)
    print("クリップボードに入れました。Apps Scriptの FITBIT_AUTH の「値」に貼ってください（チャットなどには貼らない）。")
