/**
 * 閲覧専用モード (アプリ内の共有表示) の旗。READONLY_APP_SHARE.md を参照。
 * 共有の経路 (main.tsx) だけが setReadOnlyMode() を呼ぶ。呼ばれない通常のアプリでは、assertWritable は何もしない。
 * 端末内のデータベースと AWS の認証情報の入口に置き、うっかり呼ばれても所有者のデータに触れないようにする。
 */
let readOnly = false;

export function setReadOnlyMode(): void { readOnly = true; }
export function isReadOnlyMode(): boolean { return readOnly; }

/** 閲覧専用モードのときだけ投げる。`what` は呼び出し元の名前 (調査用)。 */
export function assertWritable(what: string): void {
  if (readOnly) throw new Error(`閲覧専用のため実行できません`, { cause: what });
}
