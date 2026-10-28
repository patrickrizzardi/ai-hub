import { createApp } from './transport/app';

const app = await createApp();
await app.listen();
