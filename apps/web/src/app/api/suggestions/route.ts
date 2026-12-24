import { z } from 'zod';
import { getCommerce } from '@/lib/commerce';
import { readQuery, userRoute } from '@/lib/http';
import { weather } from '@/lib/schemas';

const query = z.object({
  weather: weather.optional(),
  hour: z.coerce.number().int().min(0).max(23).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

/** `hour` is Indian Standard Time, as in every city that Haanji serves. */
function atHour(hour: number): Date {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  return new Date(`${today}T${String(hour).padStart(2, '0')}:00:00+05:30`);
}

export const GET = userRoute(async (user, request) => {
  const { hour, ...input } = readQuery(request, query);
  const at = hour === undefined ? undefined : atHour(hour);
  return Response.json(await (await getCommerce()).suggestMeals(user, { ...input, at }));
});
