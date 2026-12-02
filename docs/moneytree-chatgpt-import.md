# MoneytreeをChatGPT（Codex）・Claude Code経由で取り込む

各画面の右上「日々の取り込み」を押すと、接続済みのMF会計・Moneytree・MF請求書をまとめて更新します。Moneytreeだけ更新する場合は、隣の「詳細取り込み」からMoneytreeの「ChatGPT/Claude経由で更新」を押します。ChatGPTで明細・残高を、Claude連携が有効なら保有銘柄も取得します。ChatGPT経由で取得できない場合、Claudeで口座残高・直近30日の明細を参照用に保存します。チャットへ依頼文を入力する必要はありません。取得中の状態、追加・取込済み件数、取得範囲と原本、自動検算の結果を同じ画面で確認できます。画面を閉じてもアプリが起動中なら取得を継続し、完了後はホーム・カレンダーの表示を更新します。

ChatGPT経由で帳簿に取り込む場合は、このPCにCodexがインストールされ、本人のChatGPTアカウントでMoneytreeが接続されていることが必要です。接続できない場合は、CodexでMoneytreeの接続を確認してから再実行します。認証情報をMoneyXMateへ貼り付ける必要はありません。Moneytreeの金融機関巡回を起動する機能ではなく、その時点でMoneytreeが返すデータを取得します。

ChatGPT経由ではCodex公式App Serverのstdio接続を使用します。`app/installed` でMoneytreeが利用可能かを確認し、保存されない読み取り用コンテキストから、公開された `mcpServer/tool/call` で `moneytree.show-transactions` と `moneytree.show-accounts` だけを呼びます。読み取り専用の宣言も確認します。`turn/start` による会話・モデル実行、別のアプリのツール呼出、MoneytreeやChatGPTの認証情報の抽出・転用は行いません。予期しない許可要求は自動承認せず、取得を止めます。

前回成功した取得範囲の終了日から7日重ね、今日（日本時間）までを3日単位で取得します。前回成功履歴がなければ、保存済みMoneytree明細の最終日を基準にします。全口座・件数制限なしで呼び出し、返された期間・全件数・ID・円通貨・金額、口座残高の形式を検証します。空の期間も正常な取得結果として扱います。APIエラーは1回だけ再試行し、切り捨てや一部未取得を成功扱いにしません。

取得結果は `moneytree_sync_responses` へ応答全体・リクエスト・取得日時・SHA-256を変更不可の原本として保存します。検証後、`work/moneytree-sync/backups` へ整合したDBコピーを作り、既存の `importMoneytreePages` / `importMoneytreeAccounts` に渡します。重複照合・購入内容の紐付け・投資分離・自動検算は既存の取込処理と共通です。仕訳・予算を個別に書き換えたり、自動確定したりしません。

同時取得は1件だけです。同一の依頼IDを再送した場合は保存した実行結果を返し、別タブの同時実行には進行中の処理を表示します。実行履歴は `moneytree_sync_runs` へ残り、アプリが途中終了した実行は中断として表示します。保存途中の失敗では、保存済みの明細があることを明示します。明細と口座残高の両方の検算が成功するまで、次回取得の成功基準日を進めません。

定期実行も `POST /api/moneytree-sync/start` に `{request_key:一意の依頼ID,trigger:"scheduled"}` を渡し、`GET /api/moneytree-sync` で該当実行の完了を確認します。詳細取り込みのMoneytreeボタンは `POST /api/cloud-import/start` へ `scope:"moneytree"` で依頼し、日々の取り込みと同じ接続設定を使用します。任意のコマンド・ツール・保存先・期間をAPIから指定することはできません。接続先は既存の127.0.0.1のアプリ内に限られ、新たな外部公開口は作りません。

動作確認は2026-11-29、このPCに導入されたCodex CLI 0.167.0-alpha.4.1と、実際に接続済みのMoneytreeで行いました。公式App Serverの提供状況やMoneytree接続の利用可否は導入先で確認が必要です。実行ファイルの更新後は既定のインストール先から検出し、明示指定が必要な場合だけ起動環境の `MONEYXMATE_CODEX_BIN` を使用できます。

参考：[Codex App Server](https://learn.chatgpt.com/docs/app-server)、[Moneytreeの接続モデル](https://mcp.getmoneytree.com/docs/concepts)。
