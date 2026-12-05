import { nameToEmoji } from "gemoji";

/** GitHub emoji shortcodes (`:bug:` or `:+1:`). */
const SHORTCODE = /:([\w+-]+):/g;

/**
 * Replaces shortcodes like `:bug:` in a string with emoji, to match GitHub's UI.
 * Unknown names (including image-only emoji like `:octocat:`) are left as is.
 */
export function emojify(text: string): string {
  return text.replace(SHORTCODE, (shortcode, name: string) =>
    Object.prototype.hasOwnProperty.call(nameToEmoji, name) ? nameToEmoji[name] : shortcode,
  );
}
