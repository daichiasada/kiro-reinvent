import { execFileSync } from 'node:child_process';

// Optional evidence from the account that owns the stack (needs AWS credentials; every helper returns null when they are missing).
const REGION = process.env.AWS_REGION ?? 'us-west-2';
const aws = (args: string[]) => execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });

let table: string | null | undefined;
function tableName(): string | null {
  if (table !== undefined) return table;
  try {
    const names: string[] = JSON.parse(aws(['dynamodb', 'list-tables'])).TableNames ?? [];
    table = names.find((n) => n.startsWith('ReInventPicker-State')) ?? null;
  } catch {
    table = null;
  }
  return table;
}

/** Number of model calls counted today in the global daily cap counter (UTC day), or null when it cannot be read. */
export function capCount(): number | null {
  const t = tableName();
  if (!t) return null;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const r = JSON.parse(aws(['dynamodb', 'get-item', '--consistent-read', '--table-name', t, '--key', JSON.stringify({ pk: { S: `cap#${day}` } })]));
    return Number(r.Item?.n?.N ?? 0);
  } catch {
    return null;
  }
}
