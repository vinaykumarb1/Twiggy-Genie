const ALLOWED = {
    none: null, nonveg: null, vegan: ['vegan'], vegetarian: ['vegan', 'veg'], veg: ['vegan', 'veg'],
    jain: ['vegan', 'veg'], eggetarian: ['vegan', 'veg', 'egg'],
};
export const normaliseAllergen = (a) => a.trim().toLowerCase().replace(/s$/, '');
export function restrictionsFor(profile, extra) {
    return {
        diets: extra.jainOnly ? [profile.diet, 'jain'] : extra.vegetarianOnly ? [profile.diet, 'vegetarian'] : [profile.diet],
        allergens: [...new Set([...profile.allergens, ...(extra.excludeAllergens ?? [])].map(normaliseAllergen))],
    };
}
/** Fails closed: unknown diet or allergen data is a violation whenever a restriction applies. */
export function dishViolations(dish, r) {
    const out = [];
    const add = (code, message) => out.push({ code, message, dishId: dish.id });
    if (!dish.available)
        add('DISH_UNAVAILABLE', `${dish.name} is unavailable`);
    for (const diet of r.diets) {
        const allowed = ALLOWED[diet];
        if (allowed && (dish.diet === null || !allowed.includes(dish.diet))) {
            add('DIET_VIOLATION', `${dish.name} is not confirmed ${diet}`);
            break;
        }
        if (diet === 'jain' && dish.jainFriendly !== true) {
            add('DIET_VIOLATION', `${dish.name} is not confirmed Jain-friendly`);
            break;
        }
    }
    if (r.allergens.length) {
        if (dish.allergens === null)
            add('ALLERGEN_UNKNOWN', `${dish.name} has no allergen information`);
        else {
            const hit = dish.allergens.map(normaliseAllergen).filter((a) => r.allergens.includes(a));
            if (hit.length)
                add('ALLERGEN_VIOLATION', `${dish.name} contains ${hit.join(', ')}`);
        }
    }
    return out;
}
export function effectiveBudget(profile, cart) {
    const limits = [profile.defaultBudgetPaise, cart.budgetPaise].filter((x) => x !== null);
    return limits.length ? Math.min(...limits) : null;
}
export function cartViolations(profile, cart, restaurant, dishes) {
    const out = [];
    if (!restaurant.isOpen)
        out.push({ code: 'RESTAURANT_CLOSED', message: `${restaurant.name} is closed` });
    const r = restrictionsFor(profile, cart);
    let total = 0;
    for (const line of cart.lines) {
        const dish = dishes.get(line.dishId);
        if (!dish || dish.restaurantId !== restaurant.id) {
            out.push({ code: 'INVALID_ITEM', message: 'Item is not on this menu', dishId: line.dishId });
            continue;
        }
        total += dish.pricePaise * line.qty;
        out.push(...dishViolations(dish, r));
    }
    const budget = effectiveBudget(profile, cart);
    if (budget !== null && total > budget) {
        out.push({ code: 'BUDGET_EXCEEDED', message: `Total ₹${total / 100} is over the ₹${budget / 100} budget` });
    }
    return out;
}
