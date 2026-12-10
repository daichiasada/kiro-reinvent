import { awsStore } from '../sharesync/aws';
import { makeHandler } from './index';

export const handler = makeHandler({ ...awsStore, now: Date.now });
