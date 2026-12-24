export const CITIES = ['Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Mumbai', 'Pune'] as const;
export type City = (typeof CITIES)[number];

export interface Coordinates {
  lat: number;
  lng: number;
}

export const CITY_CENTERS: Record<City, Coordinates> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, City> = {
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  madras: 'Chennai',
  'new delhi': 'Delhi',
  bombay: 'Mumbai',
  poona: 'Pune',
};

/** Canonical name for a supported city, or null. */
export function parseCity(value: unknown): City | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return CITIES.find((c) => c.toLowerCase() === key) ?? CITY_ALIASES[key] ?? null;
}

const EARTH_RADIUS_KM = 6371;
export const DELIVERY_SPEED_KMH = 20;

export function haversineKm(a: Coordinates, b: Coordinates): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface UserLocation {
  city: string;
  lat?: number | null;
  lng?: number | null;
}

/** The user's coordinates, or their city centre when they have none. */
export function resolveLocation(user: UserLocation): Coordinates {
  if (user.lat != null && user.lng != null) return { lat: user.lat, lng: user.lng };
  const city = parseCity(user.city);
  if (!city) throw new Error(`No coordinates for city "${user.city}".`);
  return CITY_CENTERS[city];
}

/** Travel time at 20 km/h in a straight line plus preparation, rounded up to whole minutes. */
export function computeEtaMinutes(
  restaurant: Coordinates,
  user: UserLocation,
  prepMinutes: number,
): number {
  const km = haversineKm(restaurant, resolveLocation(user));
  return Math.ceil((km / DELIVERY_SPEED_KMH) * 60 + prepMinutes);
}
