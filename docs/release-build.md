# Windows用EXE・ZIPの作成

公開用のGitチェックアウトから、Windows x64のNode.jsとLICENSEを指定して作成します。EXEの作成にはWindows標準の.NET Framework 4.xのC#コンパイラーを使います。

```text
npm test
npm run check:public
npm run package:win -- --runtime-dir C:\Tools\node --out release
```

変更は検査・コミットしてから実行します。Gitで追跡したファイルだけを対象とし、帳簿・原本・接続情報・旧Git履歴・既存の配布物を含めません。Node.js本体とそのライセンス、起動説明、元コミットとファイルのハッシュを同梱します。runtime/node.exeはアプリ起動用で、npmや開発用ツールは同梱しません。

`v`とpackage.jsonの版を組み合わせたタグを公開リポジトリへ送ると、GitHub Actionsがテストと公開用チェックの後にEXEとZIPを作成し、EXEの起動・終了とフォルダー移動を検証します。アセットのアップロードが成功してから、GitHub Releasesの開発版として公開します。タグ・版の不一致や既存のリリースがあれば停止し、公開済みの配布物を上書きしません。

ZIPと単体の `MoneyXMate.exe` にNode.jsを同梱し、両方のSHA-256を `CHECKSUMS.txt` に記録します。EXEは起動時にアプリとランタイムを一時フォルダーへ展開し、通常終了時に片付けます。帳簿はEXEの隣の `work` に保持します。トレイの「終了」は自身が起動したサーバーを閉じます。CMDで先に起動している場合は同じ帳簿を開き、トレイだけを終了できます。
