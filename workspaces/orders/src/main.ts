// The entry point: `node --env-file-if-exists=.env dist/main.js` (`npm start`).
import './index.ts';
import '@leyyo/app-infra';
import { lifecycle } from '@leyyo/core';

await lifecycle.start();
