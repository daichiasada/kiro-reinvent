import { SignatureV4 } from '@smithy/signature-v4';
import { Sha256 } from '@aws-crypto/sha256-js';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { HttpRequest } from '@smithy/protocol-http';

const [fnUrl, shareId] = process.argv.slice(2);
const u = new URL(fnUrl);
const signer = new SignatureV4({ credentials: defaultProvider(), region: 'us-west-2', service: 'lambda', sha256: Sha256 });
const req = new HttpRequest({ method: 'GET', protocol: u.protocol, hostname: u.hostname, path: `/share-api/${shareId}`, headers: { host: u.hostname } });
const signed = await signer.sign(req);
const res = await fetch(`${u.protocol}//${u.hostname}${signed.path}`, { method: 'GET', headers: signed.headers });
console.log(res.status, await res.text());
