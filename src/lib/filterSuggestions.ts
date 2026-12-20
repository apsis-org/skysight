import { filterOptionLabel } from "./columnFilter";
import { emojify } from "./emoji";

/** An option offered while typing. `typed` is the text itself, offered when no known value has that name. */
export type FilterSuggestion = { value: string; typed: boolean };

/** Enough to choose from; narrow down by typing to reach the rest. */
const MAX_SUGGESTIONS = 50;

const normalize = (text: string) => text.trim().toLowerCase();

/**
 * Options for the typed text: the known values containing it that aren't chosen yet, then the text itself.
 * `best` is the option Enter takes: the one with exactly that name, otherwise the first (-1 while nothing is typed).
 * `confirmed` is the value for the text as typed: the known value with that name, otherwise the text itself.
 */
export function suggestValues(
  choices: readonly string[],
  chosen: readonly string[],
  query: string,
): { options: FilterSuggestion[]; best: number; confirmed: string } {
  const taken = new Set(chosen.map(normalize));
  const needle = normalize(query);
  // Match the name as displayed too (emoji, "No project").
  const names = (value: string) => [value, emojify(filterOptionLabel(value))].map(normalize);
  const matched = choices
    .filter((value) => !taken.has(normalize(value)))
    .filter((value) => names(value).some((name) => name.includes(needle)));
  const exact = matched.find((value) => names(value).includes(needle));
  const ordered =
    exact === undefined ? matched : [exact, ...matched.filter((value) => value !== exact)];
  const options = ordered
    .slice(0, MAX_SUGGESTIONS)
    .map((value): FilterSuggestion => ({ value, typed: false }));
  if (needle && exact === undefined && !taken.has(needle)) {
    options.push({ value: query.trim(), typed: true });
  }
  return {
    options,
    best: needle && options.length > 0 ? 0 : -1,
    confirmed: exact ?? query.trim(),
  };
}
