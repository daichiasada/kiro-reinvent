// LEGACY snapshot share endpoint (GitHub Issue #4, #35, #40), RETIRED: it only answers that the share has ended.
// Function URL (AuthType AWS_IAM, behind CloudFront with Origin Access Control), routes under /share-api/:
//   GET /share-api/<id>                       -> JSON { ok: false, error: 'ended', message }
//   GET /share-api/<id>/md                    -> short Markdown message
//   GET /share-api/<id>/llms.txt | /index.md  -> short Markdown message
// This handler makes NO DynamoDB or S3 call and reads no environment. The stored data (ShareTable rows, ShareBucket objects) is untouched
// and kept; deleting it is a separate, explicit step. The IAM grants and env vars of ShareFn in translator-stack.ts are deliberately left
// as they were so this change only stops serving; they can be narrowed in that later data-deletion step. See READONLY_APP_SHARE.md.
//
// Always HTTP 200: CloudFront's custom error pages (403/404 -> /index.html, for the SPA) apply distribution-wide, so a real 404 would
// be rewritten into the app's index.html. The outcome is the `ok` field of the JSON body.

interface FnUrlEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  requestContext?: { http?: { method?: string } };
}
interface FnUrlResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export const ENDED_MESSAGE = 'この共有は終了しました';

const NO_STORE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };

const json = (): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'application/json', ...NO_STORE },
  body: JSON.stringify({ ok: false, error: 'ended', message: ENDED_MESSAGE }),
});

const md = (head: boolean): FnUrlResult => ({
  statusCode: 200,
  headers: { 'content-type': 'text/markdown; charset=utf-8', ...NO_STORE },
  body: head ? '' : `# ${ENDED_MESSAGE}\n\n${ENDED_MESSAGE}\n`,
});

export const handler = async (event: FnUrlEvent): Promise<FnUrlResult> => {
  const path = event.rawPath ?? '';
  const head = event.requestContext?.http?.method === 'HEAD';
  if (/\/share-api\/[^/]+\/(?:md|llms\.txt|index\.md)$/.test(path)) return md(head);
  return json();
};
