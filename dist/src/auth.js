import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { AppError } from './domain/errors.js';
const kdf = promisify(scrypt);
export const credentials = z.strictObject({
    email: z.email().max(200).transform((e) => e.toLowerCase()),
    password: z.string().min(10).max(128),
});
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKEN_TTL = 7 * 86_400_000;
async function hash(password, salt = randomBytes(16)) {
    return `${salt.toString('hex')}:${(await kdf(password, salt, 64)).toString('hex')}`;
}
async function verify(password, stored) {
    const [salt, key] = stored.split(':');
    return timingSafeEqual(await kdf(password, Buffer.from(salt, 'hex'), 64), Buffer.from(key, 'hex'));
}
export function auth(store) {
    const dummy = hash(randomBytes(16).toString('hex'));
    const issue = async (userId) => {
        const token = randomBytes(32).toString('base64url');
        await store.insert('tokens', { id: sha(token), userId, expiresAt: Date.now() + TOKEN_TTL });
        return { token, userId };
    };
    return {
        async evaluationToken(profile) {
            const id = randomUUID();
            const email = `${id}@eval.invalid`;
            const passwordHash = await hash(randomBytes(32).toString('hex'));
            await store.tx(async (db) => {
                await db.insert('emails', { id: email, userId: id });
                await db.insert('users', { id, email, passwordHash, profile });
            });
            return issue(id);
        },
        async signup(raw) {
            const { email, password } = credentials.parse(raw);
            const id = randomUUID();
            const passwordHash = await hash(password);
            await store.tx(async (db) => {
                if (await db.get('emails', email))
                    throw new AppError('EMAIL_TAKEN', 'Email already registered', 409);
                await db.insert('emails', { id: email, userId: id });
                await db.insert('users', { id, email, passwordHash, profile: {
                        diet: 'none', allergens: [], city: '', address: '', defaultBudgetPaise: null, location: null
                    } });
            });
            return issue(id);
        },
        async login(raw) {
            const { email, password } = credentials.parse(raw);
            const ref = await store.get('emails', email);
            const user = ref && (await store.get('users', ref.userId));
            // Hash even for unknown emails so response time does not reveal which exist.
            const ok = await verify(password, user ? user.passwordHash : await dummy);
            if (!user || !ok)
                throw new AppError('BAD_CREDENTIALS', 'Wrong email or password', 401);
            return issue(user.id);
        },
        async userFor(header) {
            const token = /^Bearer ([\w-]{20,100})$/.exec(header ?? '')?.[1];
            const row = token ? await store.get('tokens', sha(token)) : null;
            if (!row || row.expiresAt <= Date.now())
                throw new AppError('UNAUTHENTICATED', 'Missing or invalid token', 401);
            return { userId: row.userId, tokenId: row.id };
        },
        revoke: (tokenId) => store.remove('tokens', tokenId),
    };
}
