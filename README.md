# 民泊予約リクエストWebアプリ

GitHub PagesとFirebaseで動く、複数事業者・複数施設対応の予約リクエスト管理アプリです。

## 主な機能

- 管理者ID・パスワードでログイン
- 1つの管理者IDで複数施設を管理
- 施設を追加できるのはサービス運営者（miki）だけ
- 契約事業者は割り当てられた施設だけを管理
- 施設ごとの料金、人数上限、最低泊数、連泊割引
- 施設ごとの予約URL・QRコード
- 外部予約・休業日の手動登録
- お客さんによる料金計算と予約リクエスト
- 予約リクエスト時の日程仮押さえ
- 管理者による予約確定・却下
- お客さんの入力は代表者名と連絡先だけ

## Firebase側で必要な設定

1. Authenticationで「メール／パスワード」を有効化
2. Authenticationで「匿名」を有効化（お客さんの予約送信に使用。画面上のログイン操作は不要）
3. FirestoreをStandard・東京リージョンで作成
4. `firestore.rules`の内容をFirestoreの「ルール」に貼り付けて公開
5. 事業者アカウントをAuthenticationの「ユーザーを追加」で作成

事業者IDが `miki` の場合、Firebaseには `miki@reservation.invalid` として登録します。アプリのログイン欄には `miki` だけを入力します。

## GitHub Pages

このフォルダ内のファイルをGitHubリポジトリ直下へアップロードし、リポジトリの Settings → Pages から `main` ブランチの `/ (root)` を公開します。

## 個人情報

予約者の名前と連絡先は、対象施設の所有者としてログインした事業者だけが読み取れるFirestoreルールです。パスワードはFirebase Authenticationで管理され、Firestoreには保存しません。
