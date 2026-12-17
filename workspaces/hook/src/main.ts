// The entry point: `node --import @leyyo/app-otel/register --env-file-if-exists=.env dist/main.js`
// (`npm start`); the register entry instruments the libraries before the application loads them.
import './index.ts';
import '@leyyo/app-infra';
import '@leyyo/app-otel';
import { lifecycle } from '@leyyo/core';

await lifecycle.start();
