import { awsStore } from './aws';
import { makeHandler } from './index';

export const handler = makeHandler(awsStore);
