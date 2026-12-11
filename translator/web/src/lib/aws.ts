import { fetchAuthSession } from 'aws-amplify/auth';
import { BedrockAgentRuntimeClient } from '@aws-sdk/client-bedrock-agent-runtime';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { PollyClient } from '@aws-sdk/client-polly';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { TranscribeStreamingClient } from '@aws-sdk/client-transcribe-streaming';
import { TranslateClient } from '@aws-sdk/client-translate';
import { getConfig } from '../config';
import { assertWritable } from './readonly';


/**
 * Temporary credentials from the Cognito identity pool. Amplify caches them
 * and refreshes them before they expire, so every SDK call stays signed.
 */
async function credentials() {
  assertWritable('aws/credentials');
  const { credentials } = await fetchAuthSession();
  if (!credentials) throw new Error('サインインが必要です');
  return credentials;
}

function lazy<T>(make: () => T): () => T {
  let instance: T | undefined;
  return () => (instance ??= make());
}

const opts = () => ({ region: getConfig().region, credentials });

export const transcribe = lazy(() => new TranscribeStreamingClient(opts()));
export const translate = lazy(() => new TranslateClient(opts()));
export const polly = lazy(() => new PollyClient(opts()));
export const rekognition = lazy(() => new RekognitionClient(opts()));
export const bedrock = lazy(() => new BedrockRuntimeClient(opts()));
export const bedrockAgent = lazy(() => new BedrockAgentRuntimeClient(opts()));
export const ddb = lazy(() =>
  DynamoDBDocumentClient.from(new DynamoDBClient(opts()), { marshallOptions: { removeUndefinedValues: true } }),
);
// Response checksums are not exposed through CORS, so only validate when required.
export const s3 = lazy(() => new S3Client({ ...opts(), responseChecksumValidation: 'WHEN_REQUIRED' }));

/** Cognito identity ID of the signed-in user (owner key for shared location items). */
export async function myIdentityId(): Promise<string> {
  assertWritable('aws/identity');
  const { identityId } = await fetchAuthSession();
  if (!identityId) throw new Error('サインインが必要です');
  return identityId;
}

export function errorMessage(err: unknown): string {
  if (err instanceof DOMException && err.name === 'NotAllowedError') {
    return 'マイク/カメラの使用が許可されていません。ブラウザの設定で許可してください。';
  }
  if (err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
    return 'マイクまたはカメラが見つかりません。この端末に接続されているか、ブラウザの設定で使う機器が選ばれているか確認してください。';
  }
  if (err instanceof DOMException && (err.name === 'NotReadableError' || err.name === 'TrackStartError')) {
    return 'マイクまたはカメラを使えません。他のアプリが使用中でないか確認してください。';
  }
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}
