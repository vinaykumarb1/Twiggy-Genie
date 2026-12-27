import express from 'express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z, ZodError } from 'zod';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { runTurn, newConversation } from './agent/agent.js';
import { auth } from './auth.js';
import { commerce } from './domain/commerce.js';
import { AppError } from './domain/errors.js';
import { groupOrders } from './domain/groups.js';
import { recommendations } from './domain/recommendations.js';
import { allergenList, profileSchema } from './domain/types.js';
import { mcpHandlerFor } from './mcp.js';
/** Fixed window, per process. Needs a shared store if the service is scaled out. */
function rateLimit(max, windowMs, key) {
    const hits = new Map();
    setInterval(() => hits.clear(), windowMs).unref();
    return (req, res, next) => {
        const k = key(req, res);
        const n = (hits.get(k) ?? 0) + 1;
        hits.set(k, n);
        if (n > max)
            return next(new AppError('RATE_LIMITED', 'Too many requests', 429));
        next();
    };
}
export function createApp(store, opts = {}) {
    const app = express();
    const accounts = auth(store);
    const shop = commerce(store, { lifecycleScale: opts.lifecycleScale });
    const groups = groupOrders(store, { lifecycleScale: opts.lifecycleScale });
    app.disable('x-powered-by');
    if (opts.trustProxy)
        app.set('trust proxy', opts.trustProxy);
    app.use(express.json({ limit: '32kb' }));
    const requireUser = async (req, res, next) => {
        Object.assign(res.locals, await accounts.userFor(req.headers.authorization));
        next();
    };
    const perUser = rateLimit(120, 60_000, (_req, res) => res.locals.userId);
    const byIp = rateLimit(10, 60_000, (req) => req.ip ?? 'unknown');
    const evaluationByIp = rateLimit(60, 60_000, (req) => req.ip ?? 'unknown');
    // Runs before authentication, so floods of bad tokens are limited too.
    app.use(['/api', '/mcp'], rateLimit(600, 60_000, (req) => req.ip ?? 'unknown'));
    app.post('/api/auth/signup', byIp, async (req, res) => { res.status(201).json(await accounts.signup(req.body)); });
    app.post('/api/auth/login', byIp, async (req, res) => { res.json(await accounts.login(req.body)); });
    app.post('/api/eval/token', evaluationByIp, async (req, res) => {
        const input = z.strictObject({
            diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
            allergens: allergenList,
            city: z.string().trim().min(1).max(80),
            budget: z.number().finite().min(0).max(1_000_000),
        }).parse(req.body);
        const profile = profileSchema.parse({
            diet: input.diet,
            allergens: input.allergens,
            city: input.city,
            address: '',
            defaultBudgetPaise: Math.round(input.budget * 100),
            location: null,
        });
        const { token } = await accounts.evaluationToken(profile);
        res.status(201).json({ token });
    });
    app.post('/mcp', (req, _res, next) => {
        const origin = req.headers.origin;
        if (origin && !opts.allowedOrigins?.includes(origin))
            return next(new AppError('BAD_ORIGIN', 'Origin not allowed', 403));
        next();
    }, requireUser, perUser, async (req, res) => {
        await toNodeHandler(mcpHandlerFor(shop, res.locals.userId))(req, res, req.body);
    });
    app.all('/mcp', (_req, res) => { res.set('Allow', 'POST').sendStatus(405); });
    const api = express.Router();
    api.use(requireUser, perUser);
    const uid = (res) => res.locals.userId;
    const param = (v) => z.string().min(1).max(100).parse(v);
    api.post('/auth/logout', async (_req, res) => { await accounts.revoke(res.locals.tokenId); res.sendStatus(204); });
    api.get('/profile', async (_req, res) => { res.json((await store.get('users', uid(res))).profile); });
    api.put('/profile', async (req, res) => {
        const profile = profileSchema.parse(req.body);
        await store.tx(async (db) => { await db.put('users', { ...(await db.get('users', uid(res))), profile }); });
        res.json(profile);
    });
    api.get('/recommendations', async (req, res) => { res.json(await recommendations(store, uid(res), req.query)); });
    api.post('/groups', async (req, res) => { res.status(201).json(await groups.create(uid(res), req.body)); });
    api.get('/groups', async (_req, res) => { res.json(await groups.list(uid(res))); });
    api.post('/groups/join', async (req, res) => { res.json(await groups.join(uid(res), req.body)); });
    api.get('/groups/:id', async (req, res) => { res.json(await groups.get(uid(res), param(req.params.id))); });
    api.post('/groups/:id/invite', async (req, res) => { res.json(await groups.rotateInvite(uid(res), param(req.params.id))); });
    api.post('/groups/:id/items', async (req, res) => { res.json(await groups.updateItem(uid(res), param(req.params.id), req.body)); });
    api.post('/groups/:id/preview', async (req, res) => { res.json(await groups.preview(uid(res), param(req.params.id))); });
    api.post('/groups/:id/orders', async (req, res) => { res.status(201).json(await groups.place(uid(res), param(req.params.id), req.body)); });
    api.post('/search', async (req, res) => { res.json(await shop.search(uid(res), req.body)); });
    api.get('/restaurants/:id/menu', async (req, res) => { res.json(await shop.menu(uid(res), param(req.params.id))); });
    api.get('/cart', async (_req, res) => { res.json(await shop.viewCart(uid(res))); });
    api.post('/cart', async (req, res) => { res.json(await shop.updateCart(uid(res), req.body)); });
    api.post('/orders/preview', async (_req, res) => { res.json(await shop.preview(uid(res))); });
    api.post('/orders', async (req, res) => { res.status(201).json(await shop.place(uid(res), req.body)); });
    api.get('/orders', async (_req, res) => { res.json(await shop.orders(uid(res))); });
    api.get('/orders/:id', async (req, res) => { res.json(await shop.track(uid(res), param(req.params.id))); });
    api.post('/orders/:id/cancel', async (req, res) => { res.json(await shop.cancel(uid(res), param(req.params.id))); });
    const busy = new Set();
    api.get('/conversations', async (_req, res) => {
        const all = await store.find('conversations', { userId: uid(res) });
        res.json(all.sort((a, b) => b.updatedAt - a.updatedAt).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
    });
    api.get('/conversations/:id', async (req, res) => {
        const c = await store.get('conversations', param(req.params.id));
        if (!c || c.userId !== uid(res))
            throw new AppError('NOT_FOUND', 'Conversation not found', 404);
        res.json({ id: c.id, title: c.title, transcript: c.transcript });
    });
    const chatInput = z.strictObject({ conversationId: z.string().max(100).optional(), message: z.string().trim().min(1).max(1000) });
    api.post('/chat', rateLimit(15, 60_000, (_req, res) => res.locals.userId), async (req, res) => {
        const input = chatInput.parse(req.body);
        if (!opts.model)
            throw new AppError('AI_UNAVAILABLE', 'Genie is off: the server has no GEMINI_API_KEY', 503);
        const userId = uid(res);
        let conversation = input.conversationId ? await store.get('conversations', input.conversationId) : null;
        if (input.conversationId && conversation?.userId !== userId)
            throw new AppError('NOT_FOUND', 'Conversation not found', 404);
        conversation ??= newConversation(userId, input.message);
        // One turn at a time per user, so two replies cannot edit the same cart or history.
        if (busy.has(userId))
            throw new AppError('BUSY', 'Genie is still answering your last message', 409);
        busy.add(userId);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const emit = (e) => { res.write(`data: ${JSON.stringify(e)}\n\n`); };
        try {
            emit({ type: 'conversation', id: conversation.id });
            await runTurn({ model: opts.model, handler: mcpHandlerFor(shop, userId), conversation, message: input.message, emit });
        }
        catch (e) {
            const status = typeof e === 'object' && e !== null && 'status' in e && typeof e.status === 'number' ? e.status : undefined;
            console.error(`Genie request failed${status === undefined ? '' : ` (HTTP ${status})`}`);
            emit({
                type: 'error',
                message: status === 429
                    ? 'Genie is receiving too many requests. Try again in a minute.'
                    : status === 503 || status === 504
                        ? 'Gemini is temporarily busy. Please retry; any restaurant results already shown are still valid.'
                        : 'Genie could not get a reply from Gemini. Check the server configuration and try again.',
            });
        }
        finally {
            await store.put('conversations', { ...conversation, updatedAt: Date.now() });
            busy.delete(userId);
            res.end();
        }
    });
    app.use('/api', api);
    const web = resolve('web/dist');
    if (existsSync(web)) {
        app.use((_req, res, next) => {
            res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
                'Content-Security-Policy': "default-src 'self'; font-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
            next();
        });
        app.use(express.static(web));
    }
    const onError = (err, _req, res, _next) => {
        if (err instanceof ZodError) {
            res.status(400).json({ code: 'INVALID_INPUT', message: z.prettifyError(err) });
            return;
        }
        if (err instanceof AppError) {
            res.status(err.status).json({ code: err.code, message: err.message, details: err.details });
            return;
        }
        if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
            res.status(err.status).json({ code: 'INVALID_INPUT', message: 'Bad request body' });
            return;
        }
        console.error(err);
        res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
    };
    app.use(onError);
    return app;
}
