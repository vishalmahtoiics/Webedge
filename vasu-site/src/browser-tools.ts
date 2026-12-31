/** What a web page can do of what the assistant can ask a device for. */
export type BrowserTask = { url: string; label: string };

const search = (base: string, query: string) => base + encodeURIComponent(query);

/** Null when only an Android device can do it. */
export function browserTask(name: string, args: Record<string, unknown>): BrowserTask | null {
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');

  if (name === 'web_search') {
    const query = text('query');
    const address = webAddress(query);
    return address
      ? { url: address.href, label: `Open ${address.host}` }
      : { url: search('https://www.google.com/search?q=', query), label: `Search for “${query}”` };
  }
  if (name === 'navigate_to') {
    const place = text('destination');
    return { url: search('https://www.google.com/maps/dir/?api=1&destination=', place), label: `Directions to ${place}` };
  }
  if (name === 'play_media') {
    const query = text('query');
    const app = text('app_name').toLowerCase();
    if (app.includes('spotify')) return { url: search('https://open.spotify.com/search/', query), label: `“${query}” on Spotify` };
    if (app.includes('music')) return { url: search('https://music.youtube.com/search?q=', query), label: `“${query}” on YouTube Music` };
    return { url: search('https://www.youtube.com/results?search_query=', query), label: `“${query}” on YouTube` };
  }
  return null;
}

/** http and https only: the words came from a model, and `javascript:` is a URL too. */
function webAddress(text: string): URL | null {
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Told to the model, so it reports what really happened. */
export const CANNOT =
  'This is a web browser, so it cannot do that. If the person has a tablet or phone connected, it can be done there; otherwise tell them it needs the Android app.';
export const opened = (label: string) => `Opened a new tab: ${label}. It shows results; nothing is playing or chosen until they pick.`;
export const waiting = (label: string) =>
  `The browser did not allow a new tab to open by itself, so a button is on their screen: ${label}. Tell them to press it.`;
