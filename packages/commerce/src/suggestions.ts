import {
  loadCityCatalog,
  toPublicDish,
  toPublicRestaurant,
  type PublicDish,
  type PublicRestaurant,
} from './catalog.js';
import { loadUser, type UserRef } from './cart.js';
import type { Db } from './db/client.js';
import { invalid } from './errors.js';

export type TimeSlot = 'breakfast' | 'lunch' | 'evening-chai' | 'dinner' | 'late-night';

export const WEATHERS = ['rainy', 'hot', 'cool', 'clear'] as const;
export type Weather = (typeof WEATHERS)[number];

export interface SuggestionInput {
  /** Supplied by the caller; this package makes no network calls. Defaults to `clear`. */
  weather?: Weather;
  /** Defaults to the current time. Read as Indian Standard Time. */
  at?: Date;
  limit?: number;
}

export interface Suggestion {
  dish: PublicDish;
  restaurant: PublicRestaurant;
  reason: string;
}

export interface Suggestions {
  timeSlot: TimeSlot;
  weather: Weather;
  headline: string;
  suggestions: Suggestion[];
}

const SLOTS: Record<TimeSlot, { label: string; dishes: RegExp }> = {
  breakfast: { label: 'breakfast', dishes: /dosa|idli|vada\b(?! pav)|upma|paratha/i },
  lunch: { label: 'lunch', dishes: /thali|biryani|rice|dal|chole|curry|salad|bowl|paneer/i },
  'evening-chai': {
    label: 'evening chai time',
    dishes: /vada pav|bhel|pani puri|dabeli|pav bhaji|chaat|kathi|chikki|manchurian/i,
  },
  dinner: {
    label: 'dinner',
    dishes: /biryani|paneer|butter chicken|rogan|dal|curry|masala$|thali|noodles|kung pao/i,
  },
  'late-night': { label: 'a late-night bite', dishes: /roll|noodles|fried rice|brownie|pav|khichdi/i },
};

const WEATHER: Record<Weather, { label: string; dishes: RegExp | null; spice: number }> = {
  rainy: { label: 'rainy weather', dishes: /vada|pav bhaji|manchurian|fry|roll|khichdi/i, spice: 0.2 },
  hot: { label: 'hot weather', dishes: /salad|custard|rasmalai|lemon rice|bhel|chaat/i, spice: -0.3 },
  cool: { label: 'cool weather', dishes: /biryani|dal|jamun|paratha|curry|rogan/i, spice: 0.2 },
  clear: { label: 'today', dishes: null, spice: 0 },
};

const baseName = (name: string): string =>
  name.replace(/ \((?:Regular|Large|Combo|Special)\)$/, '');

export function getTimeSlot(at: Date): TimeSlot {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(at),
  );
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'evening-chai';
  if (hour >= 19 && hour < 23) return 'dinner';
  return 'late-night';
}

export function createSuggestionService(db: Db, now: () => number = Date.now) {
  return {
    /** Dishes for the moment, from open restaurants in the user's city, that the user can have. */
    async suggestMeals(ref: UserRef, input: SuggestionInput = {}): Promise<Suggestions> {
      const weather = input.weather ?? 'clear';
      if (!WEATHERS.includes(weather)) {
        throw invalid(`weather must be one of: ${WEATHERS.join(', ')}.`);
      }
      const user = await loadUser(db, ref);
      const timeSlot = getTimeSlot(input.at ?? new Date(now()));
      const slot = SLOTS[timeSlot];
      const sky = WEATHER[weather];

      const scored = (await loadCityCatalog(db, user.city, true)).flatMap(
        ({ restaurant, dishes }) =>
          dishes.flatMap((row) => {
            const dish = toPublicDish(row, restaurant, user);
            if (!dish.compatible) return [];
            const name = baseName(dish.name);
            const fitsTime = slot.dishes.test(name);
            const fitsWeather = sky.dishes?.test(name) ?? false;
            const score =
              (fitsTime ? 3 : 0) +
              (fitsWeather ? 2 : 0) +
              dish.rating / 5 +
              restaurant.rating / 10 +
              dish.spiceLevel * sky.spice -
              dish.etaMinutes / 100;
            return [{ dish, restaurant, name, fitsTime, fitsWeather, score }];
          }),
      );
      scored.sort((a, b) => b.score - a.score || a.dish.dishId.localeCompare(b.dish.dishId));

      // One of each dish, so the list is varied.
      const seen = new Set<string>();
      const picks = scored
        .filter(({ name }) => !seen.has(name) && seen.add(name))
        .slice(0, Math.max(1, Math.min(input.limit ?? 5, 20)));

      return {
        timeSlot,
        weather,
        headline:
          weather === 'clear' ? `Ideas for ${slot.label}` : `Ideas for ${slot.label} in ${sky.label}`,
        suggestions: picks.map(({ dish, restaurant, fitsTime, fitsWeather }) => {
          const fits = [fitsTime && slot.label, fitsWeather && sky.label].filter(Boolean);
          const why = fits.length ? `Good for ${fits.join(' and ')}` : 'Well rated nearby';
          return {
            dish,
            restaurant: toPublicRestaurant(restaurant, user),
            reason: `${why}. Rated ${dish.rating}, about ${dish.etaMinutes} minutes.`,
          };
        }),
      };
    },
  };
}
