# NKM4のHojoTown定期処理

- `hojotown-mail-notify.timer`：毎日09:00・21:00 JSTにMac miniのMailを確認し、対象メールをDiscordへ通知する。
- `hojotown-line-token-refresh.timer`：毎月1日・15日の09:05 JSTにLINEトークンを更新し、Cloudflare Workerへ反映する。

4つのunitファイルをNKM4の`/etc/systemd/system/`へ配置し、`sudo systemctl daemon-reload`後に両timerを有効化する。実行ファイルは`/home/nkm4/BOT/HojoTown/scripts/`、Wranglerは同案件の`worker/node_modules/`に置く。メール通知用の`bot/.env`には`DISCORD_MAIL_WEBHOOK`、既存BOTの`.env`にはLINE認証情報を設定する。`DISCORD_DEPLOY_WEBHOOK`があれば更新結果もDiscordへ通知する。Cloudflareの対象Worker限定APIトークンは`secrets/cloudflare.env`の`CLOUDFLARE_API_TOKEN`で渡す。環境ファイルと状態ファイルはNKM4上で所有者だけが読める権限にする。秘密値はリポジトリに置かない。

確認は`systemctl list-timers 'hojotown-*'`、`systemctl show hojotown-mail-notify.service hojotown-line-token-refresh.service -p Result -p ExecMainStatus`、`journalctl -u hojotown-mail-notify.service -u hojotown-line-token-refresh.service`で行う。メール取得にはMac miniのMailが必要だが、NKMを経由しない。
