import type { AllergenTag, City, Diet, OrderStatus, Weather } from '@haanji/commerce';

// @haanji/commerce is server code, so the browser imports only its types. `satisfies` keeps these
// lists in step with it.

export const CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] satisfies City[];

export const DIET_OPTIONS = [
  { value: 'veg', label: 'Veg', hint: 'No egg, no meat' },
  { value: 'jain', label: 'Jain', hint: 'Jain-friendly veg only' },
  { value: 'eggetarian', label: 'Eggetarian', hint: 'Veg and egg' },
  { value: 'nonveg', label: 'Non-veg', hint: 'Everything' },
] satisfies { value: Diet; label: string; hint: string }[];

export const dietLabel = (diet: string): string =>
  DIET_OPTIONS.find((d) => d.value === diet)?.label ?? diet;

export const ALLERGENS = [
  { value: 'dairy', label: 'Dairy' },
  { value: 'egg', label: 'Egg' },
  { value: 'gluten', label: 'Gluten' },
  { value: 'peanut', label: 'Peanut' },
  { value: 'shellfish', label: 'Shellfish' },
  { value: 'soy', label: 'Soy' },
  { value: 'tree_nut', label: 'Tree nut' },
] satisfies { value: AllergenTag; label: string }[];

/** Saved profiles spell "tree_nut" as "tree nut". */
export const allergenLabel = (value: string): string => value.replaceAll('_', ' ');

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
];

export const WEATHER_OPTIONS = [
  { value: 'clear', label: 'Clear' },
  { value: 'rainy', label: 'Rainy' },
  { value: 'hot', label: 'Hot' },
  { value: 'cool', label: 'Cool' },
] satisfies { value: Weather; label: string }[];

export const STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const rupees = (amount: number): string => `₹${amount.toLocaleString('en-IN')}`;

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

const inIndia = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options });
  return (at: string | number | Date): string => format.format(new Date(at));
};
export const formatTime = inIndia({ hour: 'numeric', minute: '2-digit' });
export const formatDate = inIndia({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
