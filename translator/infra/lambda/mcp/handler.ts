import { authDeps, backupSource } from './aws';
import { makeHandler } from './index';

export const handler = makeHandler(authDeps, backupSource);
