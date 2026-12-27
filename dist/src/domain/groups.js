import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';
import { CONFIRMATION_TTL_MS, HIGH_VALUE_PAISE, etaMinutes, statusAt } from './commerce.js';
import { cartViolations } from './policy.js';
const createInput = z.strictObject({
    title: z.string().trim().min(1).max(80).optional(),
    displayName: z.string().trim().min(1).max(40),
});
const joinInput = z.strictObject({
    inviteCode: z.string().min(32).max(100),
    displayName: z.string().trim().min(1).max(40),
});
const itemInput = z.strictObject({
    mode: z.enum(['add', 'set', 'remove']),
    dishId: z.string().min(1).max(100),
    quantity: z.number().int().min(1).max(50).optional(),
});
const placeInput = z.strictObject({
    confirmationId: z.string().min(20).max(100),
    acknowledgeHighValue: z.boolean().optional(),
});
const sha = (value) => createHash('sha256').update(value).digest('hex');
const cityAliases = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', 'new delhi': 'delhi' };
const cityKey = (city) => cityAliases[city.trim().toLowerCase()] ?? city.trim().toLowerCase();
const GROUP_TTL_MS = 24 * 60 * 60_000;
const MAX_MEMBERS = 20;
const MAX_LINES = 200;
async function profileOf(db, userId) {
    const user = await db.get('users', userId);
    if (!user)
        throw new AppError('UNAUTHENTICATED', 'Unknown user', 401);
    return user.profile;
}
async function findGroup(db, groupId, userId) {
    const group = await db.get('groups', groupId);
    if (!group || !group.members.some((member) => member.userId === userId)) {
        throw new AppError('GROUP_NOT_FOUND', 'Group order not found', 404);
    }
    return group;
}
function requireOpen(group, now) {
    if (group.status !== 'OPEN')
        throw new AppError('GROUP_CLOSED', 'This group order is already checked out', 409);
    if (now >= group.expiresAt)
        throw new AppError('GROUP_EXPIRED', 'This group order or invitation has expired', 410);
}
function requireOwner(group, userId) {
    if (group.ownerId !== userId)
        throw new AppError('GROUP_OWNER_REQUIRED', 'Only the group owner can check out', 403);
}
async function present(db, group, userId, now) {
    const members = new Map(group.members.map((member) => [member.userId, member]));
    const restaurants = new Map();
    const dishes = new Map();
    for (const item of group.items) {
        if (!dishes.has(item.dishId)) {
            const dish = await db.get('dishes', item.dishId);
            if (dish)
                dishes.set(dish.id, dish);
        }
        const dish = dishes.get(item.dishId);
        if (dish && !restaurants.has(dish.restaurantId)) {
            const restaurant = await db.get('restaurants', dish.restaurantId);
            if (restaurant)
                restaurants.set(restaurant.id, restaurant);
        }
    }
    const items = group.items.map((item) => {
        const dish = dishes.get(item.dishId);
        const restaurant = dish ? restaurants.get(dish.restaurantId) : undefined;
        return {
            dishId: item.dishId, name: dish?.name ?? 'Unavailable item', qty: item.qty,
            unitPricePaise: dish?.pricePaise ?? 0, restaurantName: restaurant?.name ?? 'Unavailable restaurant',
            memberName: members.get(item.userId)?.displayName ?? 'Former member', isMine: item.userId === userId,
        };
    });
    const contributions = group.members.map((member, index) => ({
        memberId: index + 1,
        displayName: member.displayName,
        isMe: member.userId === userId,
        isOwner: member.userId === group.ownerId,
        itemCount: group.items.filter((item) => item.userId === member.userId).reduce((count, item) => count + item.qty, 0),
        totalPaise: group.items.filter((item) => item.userId === member.userId)
            .reduce((sum, item) => sum + item.qty * (dishes.get(item.dishId)?.pricePaise ?? 0), 0),
    }));
    return {
        id: group.id, title: group.title, city: group.city, status: group.status, createdAt: group.createdAt,
        updatedAt: group.updatedAt, expiresAt: group.expiresAt, expired: group.status === 'OPEN' && now >= group.expiresAt,
        isOwner: group.ownerId === userId, members: group.members.map((member, index) => ({
            memberId: index + 1,
            displayName: member.displayName, isMe: member.userId === userId, isOwner: member.userId === group.ownerId,
        })),
        items, contributions, totalPaise: items.reduce((sum, item) => sum + item.qty * item.unitPricePaise, 0),
        orderIds: group.orderIds,
    };
}
async function validateMemberItems(db, group, userId, items) {
    const profile = await profileOf(db, userId);
    const allDishes = new Map();
    const byRestaurant = new Map();
    for (const item of items.filter((line) => line.userId === userId)) {
        const dish = await db.get('dishes', item.dishId);
        if (!dish || !dish.available)
            throw new AppError('DISH_UNAVAILABLE', 'This dish is no longer available', 409);
        const restaurant = await db.get('restaurants', dish.restaurantId);
        if (!restaurant || cityKey(restaurant.city) !== cityKey(group.city)) {
            throw new AppError('GROUP_CITY_MISMATCH', 'Choose a dish from the group delivery city', 409);
        }
        let entry = byRestaurant.get(restaurant.id);
        if (!entry) {
            entry = { restaurant, lines: [] };
            byRestaurant.set(restaurant.id, entry);
        }
        entry.lines.push(item);
        allDishes.set(dish.id, dish);
    }
    for (const [restaurantId, entry] of byRestaurant) {
        const violations = cartViolations(profile, {
            id: userId, restaurantId, lines: entry.lines.map(({ dishId, qty }) => ({ dishId, qty, restaurantId })),
            budgetPaise: null, excludeAllergens: [], vegetarianOnly: false, jainOnly: false, version: group.version,
        }, entry.restaurant, allDishes);
        if (violations.length) {
            throw new AppError('POLICY_VIOLATION', violations.map((violation) => violation.message).join('; '), 409, violations);
        }
    }
}
async function quote(db, group, now) {
    if (!group.items.length)
        throw new AppError('GROUP_CART_EMPTY', 'No one has added food to this group yet', 409);
    const ownerProfile = await profileOf(db, group.ownerId);
    if (!ownerProfile.address.trim())
        throw new AppError('ADDRESS_REQUIRED', 'The group owner must add a delivery address first', 409);
    const members = new Map(group.members.map((member) => [member.userId, member]));
    const memberProfiles = new Map();
    const allDishes = new Map();
    const restaurantMap = new Map();
    const memberRestaurantItems = new Map();
    for (const item of group.items) {
        const member = members.get(item.userId);
        if (!member)
            throw new AppError('GROUP_MEMBER_INVALID', 'An item belongs to a user who is no longer in the group', 409);
        let profile = memberProfiles.get(item.userId);
        if (!profile) {
            profile = await profileOf(db, item.userId);
            memberProfiles.set(item.userId, profile);
        }
        const dish = await db.get('dishes', item.dishId);
        if (!dish || !dish.available)
            throw new AppError('DISH_UNAVAILABLE', 'A group dish is no longer available', 409);
        const restaurant = await db.get('restaurants', dish.restaurantId);
        if (!restaurant || cityKey(restaurant.city) !== cityKey(group.city)) {
            throw new AppError('GROUP_CITY_MISMATCH', 'A group dish is outside the delivery city', 409);
        }
        allDishes.set(dish.id, dish);
        let groupRestaurant = restaurantMap.get(restaurant.id);
        if (!groupRestaurant) {
            groupRestaurant = { restaurant, lines: new Map(), contributions: new Map() };
            restaurantMap.set(restaurant.id, groupRestaurant);
        }
        const line = groupRestaurant.lines.get(dish.id);
        groupRestaurant.lines.set(dish.id, { dish, qty: (line?.qty ?? 0) + item.qty });
        const contribution = groupRestaurant.contributions.get(item.userId);
        groupRestaurant.contributions.set(item.userId, { displayName: member.displayName, qty: (contribution?.qty ?? 0) + item.qty });
        const memberRestaurantKey = `${item.userId}:${restaurant.id}`;
        memberRestaurantItems.set(memberRestaurantKey, [...(memberRestaurantItems.get(memberRestaurantKey) ?? []), item]);
    }
    for (const [key, items] of memberRestaurantItems) {
        const userId = key.slice(0, key.lastIndexOf(':'));
        const restaurantId = key.slice(key.lastIndexOf(':') + 1);
        const restaurant = restaurantMap.get(restaurantId).restaurant;
        const profile = memberProfiles.get(userId);
        const violations = cartViolations(profile, {
            id: userId, restaurantId, lines: items.map(({ dishId, qty }) => ({ dishId, qty, restaurantId })),
            budgetPaise: null, excludeAllergens: [], vegetarianOnly: false, jainOnly: false, version: group.version,
        }, restaurant, allDishes);
        if (violations.length) {
            throw new AppError('POLICY_VIOLATION', violations.map((violation) => violation.message).join('; '), 409, violations);
        }
    }
    const restaurants = [...restaurantMap.values()].map(({ restaurant, lines, contributions: membersInOrder }) => {
        const orderLines = [...lines.values()].map(({ dish, qty }) => ({
            dishId: dish.id, name: dish.name, qty, unitPricePaise: dish.pricePaise,
        }));
        const totalPaise = orderLines.reduce((sum, line) => sum + line.qty * line.unitPricePaise, 0);
        const prepMinutes = [...lines.values()].map(({ dish }) => dish.prepMinutes).filter((value) => value !== null);
        return {
            restaurantId: restaurant.id, restaurantName: restaurant.name, lines: orderLines, totalPaise,
            etaMinutes: etaMinutes(restaurant, ownerProfile, prepMinutes.length ? Math.max(...prepMinutes) : undefined),
            contributors: [...membersInOrder.values()],
        };
    });
    const totalPaise = restaurants.reduce((sum, restaurant) => sum + restaurant.totalPaise, 0);
    const fingerprint = sha(JSON.stringify([group.version, group.items, restaurants, ownerProfile.address]));
    return {
        group, ownerProfile, restaurants, totalPaise, fingerprint,
        requiresHighValueAck: restaurants.some((restaurant) => restaurant.totalPaise > HIGH_VALUE_PAISE),
        quotedAt: now,
    };
}
export function groupOrders(store, opts = {}) {
    const now = opts.now ?? Date.now;
    const issueInvite = () => randomBytes(32).toString('base64url');
    const activeMember = async (db, groupId, userId) => {
        const group = await findGroup(db, groupId, userId);
        requireOpen(group, now());
        return group;
    };
    const activeOwner = async (db, groupId, userId) => {
        const group = await activeMember(db, groupId, userId);
        requireOwner(group, userId);
        return group;
    };
    return {
        async create(userId, raw) {
            const input = createInput.parse(raw);
            const profile = await profileOf(store, userId);
            if (!profile.city.trim())
                throw new AppError('CITY_REQUIRED', 'Set your city before creating a group order', 409);
            const timestamp = now();
            const inviteCode = issueInvite();
            const group = {
                id: randomUUID(), ownerId: userId, title: input.title ?? 'Food with friends', city: profile.city,
                inviteHash: sha(inviteCode), createdAt: timestamp, updatedAt: timestamp, expiresAt: timestamp + GROUP_TTL_MS,
                version: 0, status: 'OPEN', members: [{ userId, displayName: input.displayName, joinedAt: timestamp }],
                items: [], orderIds: [],
            };
            await store.insert('groups', group);
            return { ...(await present(store, group, userId, timestamp)), inviteCode };
        },
        async join(userId, raw) {
            const input = joinInput.parse(raw);
            return store.tx(async (db) => {
                const group = (await db.find('groups', { inviteHash: sha(input.inviteCode) }))[0];
                if (!group)
                    throw new AppError('INVITE_INVALID', 'This group invitation is invalid', 404);
                requireOpen(group, now());
                const existing = group.members.find((member) => member.userId === userId);
                if (!existing) {
                    if (group.members.length >= MAX_MEMBERS)
                        throw new AppError('GROUP_FULL', 'This group has reached its member limit', 409);
                    group.members.push({ userId, displayName: input.displayName, joinedAt: now() });
                    group.version++;
                    group.updatedAt = now();
                    await db.put('groups', group);
                }
                return present(db, group, userId, now());
            });
        },
        async list(userId) {
            return Promise.all((await store.find('groups')).filter((group) => group.members.some((member) => member.userId === userId))
                .sort((a, b) => b.updatedAt - a.updatedAt).map((group) => present(store, group, userId, now())));
        },
        async get(userId, groupId) {
            return present(store, await findGroup(store, groupId, userId), userId, now());
        },
        async rotateInvite(userId, groupId) {
            return store.tx(async (db) => {
                const group = await activeOwner(db, groupId, userId);
                const inviteCode = issueInvite();
                group.inviteHash = sha(inviteCode);
                group.version++;
                group.updatedAt = now();
                await db.put('groups', group);
                return { inviteCode, expiresAt: group.expiresAt };
            });
        },
        async updateItem(userId, groupId, raw) {
            const input = itemInput.parse(raw);
            return store.tx(async (db) => {
                const group = await activeMember(db, groupId, userId);
                const current = group.items.find((item) => item.userId === userId && item.dishId === input.dishId);
                if (input.mode === 'remove') {
                    if (!current)
                        throw new AppError('NOT_IN_GROUP', 'You have not added that item', 404);
                    group.items = group.items.filter((item) => item !== current);
                }
                else {
                    const dish = await db.get('dishes', input.dishId);
                    if (!dish)
                        throw new AppError('DISH_NOT_FOUND', 'Dish not found', 404);
                    const quantity = input.mode === 'add' ? (current?.qty ?? 0) + (input.quantity ?? 1) : (input.quantity ?? 1);
                    if (quantity > 50)
                        throw new AppError('INVALID_INPUT', 'Quantity limit is 50');
                    if (!current && group.items.length >= MAX_LINES)
                        throw new AppError('GROUP_CART_FULL', 'This group cart has reached its item limit', 409);
                    const next = group.items.filter((item) => item !== current);
                    next.push({ dishId: dish.id, userId, qty: quantity });
                    await validateMemberItems(db, group, userId, next);
                    group.items = next;
                }
                group.version++;
                group.updatedAt = now();
                await db.put('groups', group);
                return present(db, group, userId, now());
            });
        },
        async preview(userId, groupId) {
            return store.tx(async (db) => {
                const group = await activeOwner(db, groupId, userId);
                const quoteResult = await quote(db, group, now());
                const confirmationId = randomBytes(32).toString('base64url');
                const expiresAt = now() + CONFIRMATION_TTL_MS;
                await db.insert('confirmations', {
                    id: sha(confirmationId), userId, groupId, fingerprint: quoteResult.fingerprint, expiresAt, consumedAt: null,
                });
                const overview = await present(db, group, userId, now());
                return { ...overview, restaurants: quoteResult.restaurants, totalPaise: quoteResult.totalPaise,
                    address: quoteResult.ownerProfile.address, confirmationId, expiresAt,
                    requiresHighValueAck: quoteResult.requiresHighValueAck };
            });
        },
        async place(userId, groupId, raw) {
            const input = placeInput.parse(raw);
            return store.tx(async (db) => {
                const group = await activeOwner(db, groupId, userId);
                const confirmation = await db.get('confirmations', sha(input.confirmationId));
                if (!confirmation || confirmation.userId !== userId || confirmation.groupId !== groupId) {
                    throw new AppError('CONFIRMATION_INVALID', 'Unknown group confirmation', 403);
                }
                if (confirmation.consumedAt !== null)
                    throw new AppError('CONFIRMATION_USED', 'Confirmation already used', 409);
                if (now() >= confirmation.expiresAt)
                    throw new AppError('CONFIRMATION_EXPIRED', 'Preview the group order again', 409);
                if (!await db.updateIf('confirmations', confirmation.id, { consumedAt: null }, { consumedAt: now() })) {
                    throw new AppError('CONFIRMATION_USED', 'Confirmation already used', 409);
                }
                const result = await quote(db, group, now());
                if (result.fingerprint !== confirmation.fingerprint)
                    throw new AppError('CART_CHANGED', 'The group cart changed. Preview it again', 409);
                if (result.requiresHighValueAck && !input.acknowledgeHighValue) {
                    throw new AppError('HIGH_VALUE_ACK_REQUIRED', 'Group restaurant orders above ₹2,000 need a second confirmation', 409);
                }
                const orders = result.restaurants.map((restaurant) => ({
                    id: randomUUID(), userId, restaurantId: restaurant.restaurantId, restaurantName: restaurant.restaurantName,
                    address: result.ownerProfile.address, lines: restaurant.lines, totalPaise: restaurant.totalPaise,
                    etaMinutes: restaurant.etaMinutes, placedAt: now(), cancelledAt: null, groupId,
                    contributors: restaurant.contributors,
                }));
                for (const order of orders)
                    await db.insert('orders', order);
                group.status = 'PLACED';
                group.orderIds = orders.map((order) => order.id);
                group.version++;
                group.updatedAt = now();
                await db.put('groups', group);
                return { orders: orders.map((order) => ({ ...order, status: statusAt(order, now(), opts.lifecycleScale) })), totalPaise: result.totalPaise };
            });
        },
    };
}
