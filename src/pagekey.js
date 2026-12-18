// Turns a YouTube URL into the key used for exclusions.
// A video is identified by its id, so ?t=, &list= and the like don't matter:
//   https://www.youtube.com/watch?v=abc&t=30  -> "video:abc"
//   https://www.youtube.com/shorts/abc        -> "video:abc"
//   https://www.youtube.com/@channel/videos/  -> "page:youtube.com/@channel/videos"
// Keep in step with the copy inside src/inject.js.
function ytCleanPageKey(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  const v = u.searchParams.get('v');
  if (u.pathname === '/watch' && v) return 'video:' + v;
  const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/);
  if (m) return 'video:' + m[1];
  const host = u.hostname.replace(/^(www|m)\./, '');
  return 'page:' + host + u.pathname.replace(/\/+$/, '');
}
