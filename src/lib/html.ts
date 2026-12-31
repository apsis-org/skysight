/**
 * Prepares HTML that GitHub rendered from Markdown (bodies and comments) for embedding in the detail panel.
 * GitHub's HTML is already sanitized, but as a precaution this removes elements and attributes that could run scripts.
 * (CSP also blocks script execution, so this is a second layer of defense. Design doc chapter 11.)
 */

/** Elements removed along with their contents. */
const DROP_ELEMENTS =
  "script, style, iframe, frame, frameset, object, embed, applet, form, link, meta, base, template";

/** Attributes that take a URL. Only `http(s):` and in-page `#` links are kept. */
const URL_ATTRIBUTES = ["href", "src", "srcset", "action", "formaction", "xlink:href", "poster"];

function isSafeUrl(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("#") || /^https?:\/\//i.test(trimmed);
}

export function sanitizeHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const element of doc.body.querySelectorAll(DROP_ELEMENTS)) element.remove();

  for (const element of doc.body.querySelectorAll("*")) {
    // Copy to an array first since we remove while iterating (attributes shifts as items are removed).
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "style") {
        element.removeAttribute(attribute.name);
      } else if (URL_ATTRIBUTES.includes(name)) {
        // srcset is a list of "URL width" pairs, so don't judge by the first URL alone; drop it entirely.
        if (name === "srcset" || !isSafeUrl(attribute.value))
          element.removeAttribute(attribute.name);
      }
    }
    if (element instanceof HTMLImageElement) {
      // Don't send a referrer when fetching images, and don't load them until visible.
      element.referrerPolicy = "no-referrer";
      element.loading = "lazy";
    }
    // Task list checkboxes are display-only: ticking one here would not change the body on GitHub.
    if (element instanceof HTMLInputElement) element.disabled = true;
  }
  return doc.body.innerHTML;
}
