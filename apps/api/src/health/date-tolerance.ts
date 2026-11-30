import { addDays, todayIn } from '../common/dates';
import { ParamsService } from '../params/params.service';

/**
 * Q-SYNC-05: a phone whose clock is ahead of the country's zone dates "today" as tomorrow for a few hours. The "date in the future"
 * check of business entries therefore accepts today + this many days, today being read in the zone of the farm's country
 * (`countryTimezone`, ENGINES.md §6). Bounded: two days ahead is refused. Decision pending from the architect (questions.md).
 */
export const FUTURE_TOLERANCE_DAYS = 1;

/** Latest accepted business date for an entry of a farm of [country] (the country's today + the tolerance). */
export async function latestEntryDate(params: Pick<ParamsService, 'countryTimezone'>, country: string | null | undefined): Promise<string> {
  return addDays(todayIn(await params.countryTimezone(country)), FUTURE_TOLERANCE_DAYS);
}

/** "Today" of a farm: the business date in the zone of its country (ENGINES.md §6, Q-PAR-SPEC-04), the one the reminder and validity engines judge on. */
export async function todayOfFarm(params: Pick<ParamsService, 'countryTimezone'>, farm: { country?: string | null }): Promise<string> {
  return todayIn(await params.countryTimezone(farm.country));
}
