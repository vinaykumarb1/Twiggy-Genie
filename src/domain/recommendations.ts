import { z } from 'zod';
import type { Store } from '../store/store.js';
import { AppError } from './errors.js';
import { dishViolations, restrictionsFor } from './policy.js';
import type { Dish, Profile, Restaurant } from './types.js';

const requestSchema = z.strictObject({ city: z.string().trim().min(1).max(80).optional(), timezone: z.string().max(100).optional() });
const geoSchema = z.object({
  results: z.array(z.object({ name: z.string(), latitude: z.number(), longitude: z.number(), country_code: z.string().optional() })).optional(),
});
const forecastSchema = z.object({
  current: z.object({ temperature_2m: z.number(), weather_code: z.number().int(), is_day: z.number().int() }),
});
const WEATHER_TTL_MS = 10 * 60_000;
const weatherCache = new Map<string, { expiresAt: number; value: Weather }>();

export interface Weather {
  city: string;
  temperatureC: number;
  weatherCode: number;
  condition: string;
  isDay: boolean;
}

export class WeatherUnavailable extends Error {}

const cityAliases: Record<string, string> = { bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', 'new delhi': 'delhi' };
const cityKey = (city: string) => {
  const normalized = city.trim().toLowerCase();
  return cityAliases[normalized] ?? normalized;
};

function conditionFor(code: number): string {
  if (code === 0) return 'Clear';
  if ([1, 2, 3].includes(code)) return 'Partly cloudy';
  if ([45, 48].includes(code)) return 'Fog';
  if (code >= 51 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if ([85, 86].includes(code)) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Cloudy';
}

async function fetchJson(url: URL, fetcher: typeof fetch): Promise<unknown> {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new WeatherUnavailable(`Weather service returned HTTP ${response.status}.`);
    return await response.json();
  } catch (error) {
    if (error instanceof WeatherUnavailable) throw error;
    if (error instanceof DOMException && error.name === 'TimeoutError') throw new WeatherUnavailable('Weather service timed out.');
    if (error instanceof TypeError) throw new WeatherUnavailable('Weather service is unavailable right now.');
    throw error;
  }
}

async function weatherAt(city: string, profile: Profile, selectedCity: string, fetcher: typeof fetch, now: number): Promise<Weather> {
  let latitude = profile.location?.lat;
  let longitude = profile.location?.lng;
  if (!profile.location || cityKey(selectedCity) !== cityKey(profile.city)) {
    if (!selectedCity.trim()) throw new WeatherUnavailable('Set your city or share your location to see current weather.');
    const geocodeUrl = new URL('https://geocoding-api.open-meteo.com/v1/search');
    geocodeUrl.search = new URLSearchParams({ name: selectedCity, count: '5', language: 'en', format: 'json', countryCode: 'IN' }).toString();
    const geo = geoSchema.safeParse(await fetchJson(geocodeUrl, fetcher));
    if (!geo.success) throw new WeatherUnavailable('Weather service returned an invalid location response.');
    const result = geo.data.results?.find((item) => !item.country_code || item.country_code === 'IN');
    if (!result) throw new WeatherUnavailable(`Could not find weather data for ${selectedCity}.`);
    latitude = result.latitude;
    longitude = result.longitude;
  }
  if (latitude === undefined || longitude === undefined) throw new WeatherUnavailable('Choose a city or share a location to see current weather.');
  const key = `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  const cached = weatherCache.get(key);
  if (cached && cached.expiresAt > now) return { ...cached.value, city };
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: String(latitude), longitude: String(longitude), current: 'temperature_2m,weather_code,is_day', timezone: 'auto',
  }).toString();
  const response = forecastSchema.safeParse(await fetchJson(url, fetcher));
  if (!response.success) throw new WeatherUnavailable('Weather service returned an invalid forecast response.');
  const { temperature_2m: temperatureC, weather_code: weatherCode, is_day: isDay } = response.data.current;
  const value = { city, temperatureC, weatherCode, condition: conditionFor(weatherCode), isDay: isDay === 1 };
  weatherCache.set(key, { expiresAt: now + WEATHER_TTL_MS, value });
  if (weatherCache.size > 100) {
    for (const [cacheKey, item] of weatherCache) if (item.expiresAt <= now) weatherCache.delete(cacheKey);
  }
  return value;
}

const TIME_CATEGORIES = {
  morning: { label: 'Morning', from: 5, to: 11, terms: /\b(?:dosa|idli|coffee|breakfast|upma|poha|pancake|omelette|paratha)\b/i },
  afternoon: { label: 'Afternoon', from: 11, to: 16, terms: /\b(?:meal|biryani|thali|rice|lunch|dal|curry|roti|naan)\b/i },
  evening: { label: 'Evening', from: 16, to: 21, terms: /\b(?:snack|chaat|sandwich|tea|roll|samosa|pakora|fries|burger)\b/i },
  night: { label: 'Night', from: 21, to: 29, terms: /\b(?:dinner|noodle|soup|biryani|rice|pasta|comfort|roti|curry)\b/i },
} as const;
type TimeOfDay = keyof typeof TIME_CATEGORIES;

function weatherTerms(weather: Weather): { terms: RegExp; explanation: string } {
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99].includes(weather.weatherCode)) {
    return { terms: /\b(?:chai|tea|pakora|pakoda|soup|bhaji|vada|samosa|coffee)\b/i, explanation: 'Matches rainy-weather comfort picks' };
  }
  if (weather.temperatureC >= 30) {
    return { terms: /\b(?:juice|lassi|lemonade|salad|curd|ice cream|kulfi|chaas|buttermilk|smoothie)\b/i, explanation: 'Matches warm-weather refreshment picks' };
  }
  if (weather.temperatureC < 20 || [71, 73, 75, 77, 85, 86].includes(weather.weatherCode)) {
    return { terms: /\b(?:coffee|soup|tea|noodle|hot chocolate|comfort)\b/i, explanation: 'Matches cool-weather comfort picks' };
  }
  return { terms: /\b(?:salad|juice|sandwich|dosa|fruit|light)\b/i, explanation: 'Matches mild-weather menu picks' };
}

function localHour(timezone: string, date: Date): number {
  try {
    return Number(new Intl.DateTimeFormat('en', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(date).find((part) => part.type === 'hour')?.value);
  } catch (error) {
    if (error instanceof RangeError) throw new AppError('INVALID_INPUT', 'Use a valid IANA time zone');
    throw error;
  }
}

export async function recommendations(
  store: Store,
  userId: string,
  raw: unknown,
  options: { fetcher?: typeof fetch; now?: () => Date } = {},
) {
  const request = requestSchema.parse(raw);
  const user = await store.get('users', userId);
  if (!user) throw new AppError('UNAUTHENTICATED', 'Unknown user', 401);
  const profile = user.profile;
  const city = request.city ?? profile.city;
  const timezone = request.timezone ?? 'Asia/Kolkata';
  const now = options.now ?? (() => new Date());
  const date = now();
  const hour = localHour(timezone, date);
  const timeOfDay = (Object.entries(TIME_CATEGORIES).find(([, category]) => hour >= category.from && hour < category.to)?.[0] ?? 'night') as TimeOfDay;
  const category = TIME_CATEGORIES[timeOfDay];
  const fetcher = options.fetcher ?? fetch;
  let weather: Weather | null = null;
  let weatherError: string | null = null;
  try { weather = await weatherAt(city, profile, city, fetcher, date.getTime()); }
  catch (error) {
    if (!(error instanceof WeatherUnavailable)) throw error;
    weatherError = error.message;
  }
  const matchingCity = cityKey(city);
  const restaurants = new Map((await store.find('restaurants'))
    .filter((restaurant) => restaurant.isOpen && cityKey(restaurant.city) === matchingCity)
    .map((restaurant) => [restaurant.id, restaurant]));
  const restrictions = restrictionsFor(profile, {});
  const previousOrders = (await store.find('orders', { userId }))
    .filter((order) => order.cancelledAt === null)
    .flatMap((order) => order.lines.map((line) => line.dishId));
  const previousDishIds = new Set(previousOrders);
  const candidates = (await store.find('dishes'))
    .filter((dish) => dish.available && restaurants.has(dish.restaurantId) &&
      (profile.defaultBudgetPaise === null || dish.pricePaise <= profile.defaultBudgetPaise) &&
      !dishViolations(dish, restrictions).length)
    .map((dish) => {
      const restaurant = restaurants.get(dish.restaurantId)!;
      const timeMatch = category.terms.test(dish.name);
      const weatherMatch = weather ? weatherTerms(weather).terms.test(dish.name) : false;
      const weatherReason = weather ? weatherTerms(weather).explanation : null;
      const orderedBefore = previousDishIds.has(dish.id);
      return {
        dish, restaurant, score: (timeMatch ? 1 : 0) + (weatherMatch ? 2 : 0) + (orderedBefore ? 0.5 : 0),
        reason: [timeMatch ? `Fits ${category.label.toLowerCase()} menu choices` : null, weatherMatch ? weatherReason : null,
          orderedBefore ? 'A dish you have ordered before' : null]
          .filter((reason): reason is string => reason !== null).join(' · ') ||
          `Available from ${restaurant.name}`,
      };
    })
    .sort((a, b) => b.score - a.score || (b.restaurant.rating ?? 0) - (a.restaurant.rating ?? 0) || a.dish.pricePaise - b.dish.pricePaise);
  const restaurantCounts = new Map<string, number>();
  const selected = candidates.filter((candidate) => {
    const count = restaurantCounts.get(candidate.restaurant.id) ?? 0;
    if (count >= 2) return false;
    restaurantCounts.set(candidate.restaurant.id, count + 1);
    return true;
  }).slice(0, 8);
  const suggestions = selected.map(({ dish, restaurant, reason }) => ({
    dish, restaurant: { id: restaurant.id, name: restaurant.name }, reason,
  }));
  return { city, timezone, timeOfDay, weather, weatherError, recommendations: suggestions };
}
