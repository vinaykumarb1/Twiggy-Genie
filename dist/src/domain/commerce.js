import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';
import { cartViolations, dishViolations, effectiveBudget, restrictionsFor } from './policy.js';
import { allergenList } from './types.js';
export const HIGH_VALUE_PAISE = 200_000;
export const CONFIRMATION_TTL_MS = 5 * 60_000;
const id = z.string().min(1).max(100);
export const searchInput = z.strictObject({
    query: z.string().max(100).optional(),
    city: z.string().max(80).optional(),
    cuisine: z.string().max(60).optional(),
    vegetarianOnly: z.boolean().optional(),
    jainOnly: z.boolean().optional(),
    excludeAllergens: allergenList.optional(),
    maxPricePaise: z.number().int().positive().optional(),
    minSpiceLevel: z.number().int().min(0).max(5).optional(),
    minRating: z.number().min(0).max(5).optional(),
    maxEtaMinutes: z.number().positive().optional(),
    includeClosed: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).optional(),
});
export const cartInput = z.strictObject({
    mode: z.enum(['add', 'set', 'remove', 'clear']),
    dishId: id.optional(),
    quantity: z.number().int().min(1).max(50).optional(),
    budgetPaise: z.number().int().nonnegative().optional(),
    excludeAllergens: allergenList.optional(),
    vegetarianOnly: z.boolean().optional(),
    jainOnly: z.boolean().optional(),
});
export const placeInput = z.strictObject({
    confirmationId: z.string().min(20).max(100),
    acknowledgeHighValue: z.boolean().optional(),
});
const sha = (s) => createHash('sha256').update(s).digest('hex');
const broadSearchWords = new Set([
    'available', 'availabel', 'availability', 'restaurant', 'restaurants', 'food', 'dish', 'dishes', 'menu', 'menus',
    'option', 'options', 'which', 'what', 'where', 'tell', 'show', 'list', 'find', 'give', 'me', 'please', 'the',
    'any', 'some', 'is', 'are', 'open', 'in', 'near', 'veg', 'vegetarian', 'vegan', 'nonveg', 'eggetarian', 'jain',
    'spicy',
]);
const cityAliases = {
    bangalore: 'bengaluru',
    bombay: 'mumbai',
    madras: 'chennai',
    'new delhi': 'delhi',
};
function searchText(query) {
    const terms = query?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const specific = terms.filter((term) => !broadSearchWords.has(term));
    return specific.length ? specific.join(' ') : undefined;
}
function cityKey(city) {
    const normalized = city.trim().toLowerCase();
    return cityAliases[normalized] ?? normalized;
}
export function etaMinutes(r, p, prepMinutes = r.prepMinutes) {
    if (r.lat === null || r.lng === null || prepMinutes === null || !p.location)
        return null;
    const rad = Math.PI / 180;
    const a = Math.sin(((p.location.lat - r.lat) * rad) / 2) ** 2 +
        Math.cos(r.lat * rad) * Math.cos(p.location.lat * rad) * Math.sin(((p.location.lng - r.lng) * rad) / 2) ** 2;
    const km = 12742 * Math.asin(Math.sqrt(a));
    return Math.ceil(prepMinutes + (km / 20) * 60); // assumes 20 km/h
}
const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
/** Simulator: status is a pure function of elapsed time, so restarts lose nothing. */
export function statusAt(o, now, scale = 1) {
    if (o.cancelledAt !== null)
        return 'CANCELLED';
    const s = (now - o.placedAt) / 1000 / scale;
    return STAGES[[30, 90, 300, 600].filter((t) => s >= t).length];
}
const emptyCart = (userId, version = 0) => ({ id: userId, restaurantId: null, lines: [], budgetPaise: null, excludeAllergens: [], vegetarianOnly: false, jainOnly: false, version });
async function profileOf(db, userId) {
    const u = await db.get('users', userId);
    if (!u)
        throw new AppError('UNAUTHENTICATED', 'Unknown user', 401);
    return u.profile;
}
async function loadCart(db, userId) {
    const storedCart = (await db.get('carts', userId)) ?? emptyCart(userId);
    const dishes = new Map();
    const restaurants = new Map();
    for (const line of storedCart.lines) {
        const dish = await db.get('dishes', line.dishId);
        if (dish) {
            dishes.set(dish.id, dish);
            if (!restaurants.has(dish.restaurantId)) {
                const restaurant = await db.get('restaurants', dish.restaurantId);
                if (restaurant)
                    restaurants.set(restaurant.id, restaurant);
            }
        }
    }
    const cart = {
        ...storedCart,
        lines: storedCart.lines.map((line) => ({
            ...line,
            restaurantId: dishes.get(line.dishId)?.restaurantId ?? line.restaurantId ?? storedCart.restaurantId ?? undefined,
        })),
    };
    return { cart, dishes, restaurants };
}
async function describeCart(db, userId) {
    const profile = await profileOf(db, userId);
    const { cart, dishes, restaurants } = await loadCart(db, userId);
    const lines = cart.lines.map((l) => {
        const d = dishes.get(l.dishId);
        return { dishId: l.dishId, name: d?.name ?? 'Unavailable item', qty: l.qty, unitPricePaise: d?.pricePaise ?? 0 };
    });
    const groupMap = new Map();
    const unresolved = [];
    cart.lines.forEach((line, index) => {
        const dish = dishes.get(line.dishId);
        const restaurantId = dish?.restaurantId ?? line.restaurantId;
        const restaurant = restaurantId ? restaurants.get(restaurantId) : undefined;
        if (!restaurant) {
            unresolved.push({ code: 'INVALID_ITEM', message: 'A cart item is no longer available', dishId: line.dishId });
            return;
        }
        let group = groupMap.get(restaurant.id);
        if (!group) {
            group = { restaurant, sourceLines: [], lines: [], dishes: new Map() };
            groupMap.set(restaurant.id, group);
        }
        group.sourceLines.push(line);
        group.lines.push(lines[index]);
        if (dish)
            group.dishes.set(dish.id, dish);
    });
    const grouped = [...groupMap.values()].map(({ restaurant, sourceLines, lines: groupLines, dishes: groupDishes }) => {
        const prepTimes = [...groupDishes.values()].map((d) => d.prepMinutes).filter((n) => n !== null);
        const prepMinutes = prepTimes.length ? Math.max(...prepTimes) : undefined;
        const totalPaise = groupLines.reduce((total, line) => total + line.qty * line.unitPricePaise, 0);
        const restaurantCart = { ...cart, restaurantId: restaurant.id, lines: sourceLines };
        return {
            restaurantId: restaurant.id,
            restaurantName: restaurant.name,
            lines: groupLines,
            totalPaise,
            etaMinutes: etaMinutes(restaurant, profile, prepMinutes),
            violations: cartViolations(profile, restaurantCart, restaurant, groupDishes),
        };
    });
    const violations = [...unresolved, ...grouped.flatMap((group) => group.violations)];
    const single = grouped.length === 1 ? grouped[0] : null;
    return {
        restaurantId: single?.restaurantId ?? null,
        restaurantName: single?.restaurantName ?? null,
        restaurants: grouped,
        lines,
        totalPaise: grouped.reduce((total, group) => total + group.totalPaise, 0),
        budgetPaise: effectiveBudget(profile, cart),
        etaMinutes: single?.etaMinutes ?? null,
        violations,
    };
}
/** Re-runs every safety rule and returns what would be ordered, plus a fingerprint of it. */
async function quote(db, userId) {
    const profile = await profileOf(db, userId);
    const { cart } = await loadCart(db, userId);
    if (!cart.lines.length)
        throw new AppError('CART_EMPTY', 'The cart is empty', 409);
    const view = await describeCart(db, userId);
    if (view.violations.length) {
        throw new AppError('POLICY_VIOLATION', view.violations.map((v) => v.message).join('; '), 409, view.violations);
    }
    if (!profile.address.trim())
        throw new AppError('ADDRESS_REQUIRED', 'Add a delivery address first', 409);
    const fingerprint = sha(JSON.stringify([cart.version, view.restaurants, view.totalPaise, profile.address]));
    return { cart, profile, view, fingerprint };
}
export function commerce(store, opts = {}) {
    const now = opts.now ?? Date.now;
    const present = (o) => {
        const { userId: _, ...rest } = o;
        return { ...rest, status: statusAt(o, now(), opts.lifecycleScale) };
    };
    const owned = async (db, userId, orderId) => {
        const o = await db.get('orders', orderId);
        // Same answer for "missing" and "not yours", so ids cannot be probed.
        if (!o || o.userId !== userId)
            throw new AppError('ORDER_NOT_FOUND', 'Order not found', 404);
        return o;
    };
    return {
        async search(userId, raw) {
            const q = searchInput.parse(raw);
            const profile = await profileOf(store, userId);
            const restrictions = restrictionsFor(profile, q);
            const text = searchText(q.query);
            const city = cityKey(q.city ?? profile.city);
            const byRestaurant = Map.groupBy(await store.find('dishes'), (d) => d.restaurantId);
            return (await store.find('restaurants'))
                .filter((r) => (q.includeClosed || r.isOpen) && (!city || cityKey(r.city) === city))
                .filter((r) => !q.cuisine || r.cuisines.some((c) => c.toLowerCase() === q.cuisine.toLowerCase()))
                .filter((r) => q.minRating === undefined || (r.rating ?? -1) >= q.minRating)
                .map((r) => {
                const nameHit = !text || [r.name, ...r.cuisines].some((s) => s.toLowerCase().includes(text));
                const dishes = (byRestaurant.get(r.id) ?? [])
                    .filter((d) => dishViolations(d, restrictions).length === 0)
                    .filter((d) => nameHit || d.name.toLowerCase().includes(text))
                    .filter((d) => q.maxPricePaise === undefined || d.pricePaise <= q.maxPricePaise)
                    .filter((d) => q.minSpiceLevel === undefined || (d.spiceLevel ?? -1) >= q.minSpiceLevel)
                    .map((d) => ({ ...d, etaMinutes: etaMinutes(r, profile, d.prepMinutes) }))
                    .filter((d) => q.maxEtaMinutes === undefined || (d.etaMinutes !== null && d.etaMinutes <= q.maxEtaMinutes))
                    .sort((a, b) => a.pricePaise - b.pricePaise)
                    .slice(0, 5);
                const knownEtas = dishes.flatMap((d) => d.etaMinutes === null ? [] : [d.etaMinutes]);
                const eta = knownEtas.length ? Math.min(...knownEtas) : etaMinutes(r, profile);
                return { restaurant: { ...r, etaMinutes: eta }, dishes };
            })
                .filter((x) => x.dishes.length)
                .sort((a, b) => (b.restaurant.rating ?? 0) - (a.restaurant.rating ?? 0))
                .slice(0, q.limit ?? 10);
        },
        async menu(userId, restaurantId) {
            const profile = await profileOf(store, userId);
            const restaurant = await store.get('restaurants', restaurantId);
            if (!restaurant)
                throw new AppError('RESTAURANT_NOT_FOUND', 'Restaurant not found', 404);
            const r = restrictionsFor(profile, {});
            const dishes = (await store.find('dishes', { restaurantId }))
                .map((d) => ({ ...d, blockedReasons: dishViolations(d, r).map((v) => v.message) }));
            return { restaurant, dishes };
        },
        viewCart: (userId) => describeCart(store, userId),
        async updateCart(userId, raw) {
            const input = cartInput.parse(raw);
            return store.tx(async (db) => {
                const profile = await profileOf(db, userId);
                const { cart } = await loadCart(db, userId);
                if (input.mode === 'clear') {
                    await db.put('carts', emptyCart(userId, cart.version + 1));
                    return describeCart(db, userId);
                }
                if (!input.dishId)
                    throw new AppError('INVALID_INPUT', 'dishId is required');
                const current = cart.lines.find((l) => l.dishId === input.dishId);
                const next = {
                    ...cart,
                    version: cart.version + 1,
                    // Tightens only. Clearing the cart is the way to start over.
                    budgetPaise: input.budgetPaise === undefined ? cart.budgetPaise : Math.min(input.budgetPaise, cart.budgetPaise ?? Infinity),
                    excludeAllergens: [...new Set([...cart.excludeAllergens, ...(input.excludeAllergens ?? [])])],
                    vegetarianOnly: cart.vegetarianOnly || !!input.vegetarianOnly,
                    jainOnly: cart.jainOnly || !!input.jainOnly,
                };
                if (input.mode === 'remove') {
                    if (!current)
                        throw new AppError('NOT_IN_CART', 'That item is not in the cart', 404);
                    next.lines = cart.lines.filter((l) => l.dishId !== input.dishId);
                    const remainingRestaurants = [...new Set(next.lines.map((line) => line.restaurantId).filter((id) => !!id))];
                    next.restaurantId = remainingRestaurants.length === 1 ? remainingRestaurants[0] : null;
                    // Removing is always allowed, even if other lines still break a rule.
                    await db.put('carts', next.lines.length ? next : emptyCart(userId, next.version));
                    return describeCart(db, userId);
                }
                const dish = await db.get('dishes', input.dishId);
                if (!dish)
                    throw new AppError('DISH_NOT_FOUND', 'Dish not found', 404);
                const qty = input.mode === 'add' ? (current?.qty ?? 0) + (input.quantity ?? 1) : (input.quantity ?? 1);
                if (qty > 50)
                    throw new AppError('INVALID_INPUT', 'Quantity limit is 50');
                next.lines = current
                    ? cart.lines.map((l) => (l.dishId === dish.id ? { ...l, qty, restaurantId: dish.restaurantId } : l))
                    : [...cart.lines, { dishId: dish.id, qty, restaurantId: dish.restaurantId }];
                const restaurantIds = [...new Set(next.lines.map((line) => line.restaurantId).filter((id) => !!id))];
                next.restaurantId = restaurantIds.length === 1 ? restaurantIds[0] : null;
                const groups = new Map();
                for (const l of next.lines) {
                    const d = await db.get('dishes', l.dishId);
                    if (!d)
                        throw new AppError('DISH_NOT_FOUND', 'A cart item is no longer available', 409);
                    const restaurant = await db.get('restaurants', d.restaurantId);
                    if (!restaurant)
                        throw new AppError('RESTAURANT_NOT_FOUND', 'A cart restaurant is no longer available', 409);
                    let group = groups.get(restaurant.id);
                    if (!group) {
                        group = { restaurant, lines: [], dishes: new Map() };
                        groups.set(restaurant.id, group);
                    }
                    group.lines.push(l);
                    group.dishes.set(d.id, d);
                }
                const violations = [...groups.values()].flatMap(({ restaurant, lines, dishes: groupDishes }) => cartViolations(profile, { ...next, restaurantId: restaurant.id, lines }, restaurant, groupDishes));
                if (violations.length) {
                    throw new AppError('POLICY_VIOLATION', violations.map((v) => v.message).join('; '), 409, violations);
                }
                await db.put('carts', next);
                return describeCart(db, userId);
            });
        },
        async preview(userId) {
            return store.tx(async (db) => {
                const { view, fingerprint, profile } = await quote(db, userId);
                const confirmationId = randomBytes(32).toString('base64url');
                const expiresAt = now() + CONFIRMATION_TTL_MS;
                await db.insert('confirmations', { id: sha(confirmationId), userId, fingerprint, expiresAt, consumedAt: null });
                return { ...view, address: profile.address, confirmationId, expiresAt,
                    requiresHighValueAck: view.restaurants.some((restaurant) => restaurant.totalPaise > HIGH_VALUE_PAISE) };
            });
        },
        async place(userId, raw) {
            const input = placeInput.parse(raw);
            return store.tx(async (db) => {
                const key = sha(input.confirmationId);
                const c = await db.get('confirmations', key);
                if (!c || c.userId !== userId)
                    throw new AppError('CONFIRMATION_INVALID', 'Unknown confirmation', 403);
                if (c.consumedAt !== null)
                    throw new AppError('CONFIRMATION_USED', 'Confirmation already used', 409);
                if (now() >= c.expiresAt)
                    throw new AppError('CONFIRMATION_EXPIRED', 'Preview the order again', 409);
                const claimed = await db.updateIf('confirmations', key, { consumedAt: null }, { consumedAt: now() });
                if (!claimed)
                    throw new AppError('CONFIRMATION_USED', 'Confirmation already used', 409);
                const q = await quote(db, userId);
                if (q.fingerprint !== c.fingerprint)
                    throw new AppError('CART_CHANGED', 'The order changed. Preview it again', 409);
                if (q.view.restaurants.some((restaurant) => restaurant.totalPaise > HIGH_VALUE_PAISE) && !input.acknowledgeHighValue) {
                    throw new AppError('HIGH_VALUE_ACK_REQUIRED', 'Orders above ₹2,000 need a second confirmation', 409);
                }
                const orders = q.view.restaurants.map((restaurant) => ({
                    id: randomUUID(), userId, restaurantId: restaurant.restaurantId, restaurantName: restaurant.restaurantName,
                    address: q.profile.address, lines: restaurant.lines, totalPaise: restaurant.totalPaise,
                    etaMinutes: restaurant.etaMinutes, placedAt: now(), cancelledAt: null,
                }));
                for (const order of orders)
                    await db.insert('orders', order);
                await db.put('carts', emptyCart(userId, q.cart.version + 1));
                return { orders: orders.map(present), totalPaise: q.view.totalPaise };
            });
        },
        async track(userId, orderId) { return present(await owned(store, userId, orderId)); },
        async orders(userId) {
            return (await store.find('orders', { userId })).sort((a, b) => b.placedAt - a.placedAt).map(present);
        },
        async cancel(userId, orderId) {
            return store.tx(async (db) => {
                const o = await owned(db, userId, orderId);
                if (!['PLACED', 'ACCEPTED'].includes(statusAt(o, now(), opts.lifecycleScale))) {
                    throw new AppError('CANNOT_CANCEL', 'This order can no longer be cancelled', 409);
                }
                const cancelled = { ...o, cancelledAt: now() };
                await db.put('orders', cancelled);
                return present(cancelled);
            });
        },
    };
}
