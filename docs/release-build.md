# Windows配布ZIPの作成

公開用のGitチェックアウトから、Windows x64のNode.jsとLICENSEを指定して作成します。ビルドや外部npm依存のインストールは不要です。

```text
npm test
npm run check:public
npm run package:win -- --runtime-dir C:\Tools\node --out release
```

変更は検査・コミットしてから実行します。Gitで追跡したファイルだけを対象とし、帳簿・原本・接続情報・旧Git履歴・既存の配布物を含めません。Node.js本体とそのライセンス、起動説明、元コミットとファイルのハッシュを同梱します。runtime/node.exeはアプリ起動用で、npmや開発用ツールは同梱しません。

`v`とpackage.jsonの版を組み合わせたタグを公開リポジトリへ送ると、GitHub Actionsがテストと検査の後にZIPを作成します。アセットのアップロードが成功してから、GitHub Releasesの開発版として公開します。タグ・版の不一致や既存のリリースがあれば停止し、公開済みの配布物を上書きしません。

通常のソースリポジトリにはNode.jsを含めません。Windows配布ZIPだけに実行環境を同梱し、利用者のデータは初回起動後に作成します。
