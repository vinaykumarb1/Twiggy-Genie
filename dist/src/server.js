import { geminiModel } from './agent/model.js';
import { createApp } from './app.js';
import { mongoStore } from './store/mongo.js';
const uri = process.env.MONGODB_URI;
if (!uri)
    throw new Error('MONGODB_URI is required (see .env.example)');
const port = Number(process.env.PORT ?? 3000);
createApp(await mongoStore(uri), {
    model: process.env.GEMINI_API_KEY
        ? geminiModel(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite') : undefined,
    allowedOrigins: process.env.ALLOWED_ORIGINS?.split(','),
    trustProxy: Number(process.env.TRUST_PROXY ?? 0),
}).listen(port, () => console.log(`Twiggy Genie API on :${port}`));
