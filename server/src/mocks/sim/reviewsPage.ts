import { shell } from './page.js';

// The simulator's Reviews tab (FD-70): post a review as a reviewer on a connected platform, and see the newest reviews
// with the practice's replies. Every call goes to /sim/api/reviews with the simulator token; text is set with
// textContent only, never as HTML.

const REVIEWS_CSS = String.raw`
.rv { display: grid; grid-template-columns: 360px minmax(0, 1fr); gap: 16px; align-items: start; }
.rv-form { padding: 14px; display: grid; gap: 10px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row .grow { flex: 1 1 200px; }
.rv-form label { font-weight: 600; font-size: 13px; }
.rv-list { padding: 14px; display: grid; gap: 10px; }
.rv-item { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px 12px; display: grid; gap: 6px; }
.rv-meta { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.rv-stars { color: var(--accent-text); letter-spacing: 1px; }
.rv-reply { border-left: 3px solid var(--accent); padding-left: 10px; color: var(--muted); }
.rv-body { white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 760px) { .rv { grid-template-columns: minmax(0, 1fr); } }
`;

const REVIEWS_BODY = String.raw`
<main class="page rv">
  <section class="card rv-form" aria-labelledby="rv-h">
    <h2 id="rv-h">Post a review</h2>
    <form id="rv-form" autocomplete="off" class="rv-form" style="padding:0">
      <label for="rv-platform">Platform</label>
      <select class="field" id="rv-platform" required></select>
      <label for="rv-author">Display name</label>
      <input class="field" id="rv-author" type="text" maxlength="60" required placeholder="Jen R.">
      <label for="rv-rating">Rating</label>
      <select class="field" id="rv-rating">
        <option value="5">5 ★</option><option value="4">4 ★</option><option value="3">3 ★</option><option value="2">2 ★</option><option value="1">1 ★</option>
      </select>
      <label for="rv-text">Review</label>
      <textarea class="field" id="rv-text" maxlength="2000" required placeholder="Write as the reviewer"></textarea>
      <div class="row">
        <button class="btn primary" id="rv-post" type="submit">Post review</button>
        <span class="err grow" id="rv-err" role="alert"></span>
      </div>
    </form>
  </section>
  <section class="card rv-list" aria-labelledby="rv-recent-h">
    <h2 id="rv-recent-h">Recent reviews</h2>
    <div id="rv-items" role="list" aria-live="polite"></div>
  </section>
</main>
`;

const REVIEWS_JS = String.raw`
function stars(n) { var s = ''; for (var i = 0; i < 5; i++) s += i < n ? '★' : '☆'; return s; }
function when(iso) { return new Date(iso).toLocaleString(); }
function renderPlatforms(platforms) {
  var select = $('rv-platform');
  if (select.options.length) return;
  platforms.forEach(function (p) { select.appendChild(h('option', { value: p.key, text: p.name })); });
}
function renderReviews(reviews) {
  var box = $('rv-items');
  clear(box);
  if (!reviews.length) { box.appendChild(h('p', { class: 'muted', text: 'No reviews yet.' })); return; }
  reviews.forEach(function (r) {
    box.appendChild(h('div', { class: 'rv-item', role: 'listitem' }, [
      h('div', { class: 'rv-meta' }, [
        h('strong', { text: r.author }),
        h('span', { class: 'rv-stars', text: stars(r.rating), 'aria-label': r.rating + ' stars' }),
        h('span', { class: 'pill', text: r.platform_name }),
        h('span', { class: 'muted', text: when(r.posted_at) }),
      ]),
      h('div', { class: 'rv-body', text: r.body }),
      r.reply ? h('div', { class: 'rv-reply rv-body', text: 'Reply · ' + r.reply.body }) : h('div', { class: 'muted', text: 'No reply yet' }),
    ]));
  });
}
function load() {
  return api('/reviews').then(function (res) {
    if (!res.ok) { $('rv-err').textContent = 'Could not load the reviews.'; return; }
    renderPlatforms(res.data.platforms);
    renderReviews(res.data.reviews);
  });
}
function start() {
  load();
  setInterval(load, 4000);
  $('rv-form').onsubmit = function (event) {
    event.preventDefault();
    $('rv-err').textContent = '';
    var body = { platform: $('rv-platform').value, author: $('rv-author').value, rating: Number($('rv-rating').value), body: $('rv-text').value };
    $('rv-post').disabled = true;
    api('/reviews', { method: 'POST', body: body }).then(function (res) {
      $('rv-post').disabled = false;
      if (res.status === 409) { $('rv-err').textContent = 'That platform is not connected.'; return; }
      if (!res.ok) { $('rv-err').textContent = 'Check the fields: a name, and a review of 1 to 2000 characters.'; return; }
      $('rv-text').value = '';
      load();
    }, function () { $('rv-post').disabled = false; });
  };
}
boot(start);
`;

export const REVIEWS_PAGE = shell({ title: 'Reviews · Medical RevOps', active: 'reviews', css: REVIEWS_CSS, body: REVIEWS_BODY, script: REVIEWS_JS });
