import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { cartInput, placeInput, searchInput, type Commerce } from './domain/commerce.js';
import { AppError } from './domain/errors.js';
import { dishSchema, restaurantSchema } from './domain/types.js';

const none = z.strictObject({});
const orderRef = z.strictObject({ orderId: z.string().min(1).max(100) });
const paise = z.number().int().nonnegative();
const line = z.strictObject({ dishId: z.string(), name: z.string(), qty: z.number().int(), unitPricePaise: paise });
const violation = z.strictObject({ code: z.string(), message: z.string(), dishId: z.string().optional() });
const cartRestaurant = z.strictObject({
  restaurantId: z.string(), restaurantName: z.string(), lines: z.array(line), totalPaise: paise,
  etaMinutes: z.number().nullable(), violations: z.array(violation),
});
const cartShape = {
  restaurantId: z.string().nullable(), restaurantName: z.string().nullable(), lines: z.array(line),
  restaurants: z.array(cartRestaurant),
  totalPaise: paise, budgetPaise: paise.nullable(), etaMinutes: z.number().nullable(), violations: z.array(violation),
};
const orderOut = z.strictObject({
  id: z.string(), restaurantId: z.string(), restaurantName: z.string(), address: z.string(), lines: z.array(line),
  totalPaise: paise, etaMinutes: z.number().nullable(), placedAt: z.number(), cancelledAt: z.number().nullable(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
});
const placeOut = z.strictObject({ orders: z.array(orderOut), totalPaise: paise });

function buildServer(shop: Commerce, userId: string) {
  const server = new McpServer({ name: 'twiggy-genie', version: '0.1.0' });
  const tool = <I extends z.ZodType, O extends z.ZodType>(
    name: string, description: string, inputSchema: I, outputSchema: O, run: (args: z.output<I>) => Promise<unknown>,
  ) => {
    server.registerTool(name, { description, inputSchema, outputSchema }, (async (args: z.output<I>) => {
      try {
        const out = (await run(args)) as Record<string, unknown>;
        return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], structuredContent: out };
      } catch (e) {
        const error = e instanceof AppError ? { code: e.code, message: e.message } : { code: 'INTERNAL', message: 'Request failed' };
        if (!(e instanceof AppError)) console.error(name, e);
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(error) }] };
      }
    }) as any);
  };

  tool('search_restaurants', 'Search restaurants and dishes that satisfy the user\'s diet and allergens. Omit query for broad availability requests; do not search generic words like "available" or "restaurant". Money is in paise.',
    searchInput,
    z.strictObject({ results: z.array(z.strictObject({
      restaurant: restaurantSchema.extend({ etaMinutes: z.number().nullable() }),
      dishes: z.array(dishSchema.extend({ etaMinutes: z.number().nullable() })) })) }),
    async (a) => ({ results: await shop.search(userId, a) }));
  tool('get_menu', 'Get a restaurant menu, with reasons for dishes this user cannot order.',
    z.strictObject({ restaurantId: z.string().min(1).max(100) }),
    z.strictObject({ restaurant: restaurantSchema, dishes: z.array(dishSchema.extend({ blockedReasons: z.array(z.string()) })) }),
    (a) => shop.menu(userId, a.restaurantId));
  tool('add_to_cart', 'Add, set quantity, remove, or clear cart items. Different restaurants are split into separate orders at checkout.', cartInput, z.strictObject(cartShape),
    (a) => shop.updateCart(userId, a));
  tool('view_cart', 'View the current cart.', none, z.strictObject(cartShape), () => shop.viewCart(userId));
  tool('preview_order', 'Preview checkout grouped by restaurant. Placing it creates one order per restaurant. Show the preview and get approval before placing.',
    none,
    z.strictObject({ ...cartShape, address: z.string(), confirmationId: z.string(), expiresAt: z.number(), requiresHighValueAck: z.boolean() }),
    () => shop.preview(userId));
  tool('place_order', 'Place all restaurant orders from a preview. Call only after the user has explicitly approved the preview.',
    placeInput, placeOut, (a) => shop.place(userId, a));
  tool('track_order', 'Get the status of one of the user\'s orders.', orderRef, orderOut, (a) => shop.track(userId, a.orderId));
  tool('cancel_order', 'Cancel an order that is PLACED or ACCEPTED.', orderRef, orderOut, (a) => shop.cancel(userId, a.orderId));
  return server;
}

/** Stateless: one server per request, bound to the authenticated user. */
export const mcpHandlerFor = (shop: Commerce, userId: string) =>
  createMcpHandler(() => buildServer(shop, userId), { legacy: 'stateless' });
