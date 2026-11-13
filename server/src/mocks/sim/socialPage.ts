import { shell } from './page.js';

// The simulator's Social tab (FD-77): write a comment on a recent post (or a reply under a comment), or a DM, as an
// invented user on a connected account; and see each post's comments and each DM thread with the practice's replies.
// Every call goes to /sim/api/social with the simulator token; text is set with textContent only, never as HTML.

const SOCIAL_CSS = String.raw`
.so { display: grid; grid-template-columns: 360px minmax(0, 1fr); gap: 16px; align-items: start; }
.so-forms { display: grid; gap: 16px; }
.so-form { padding: 14px; display: grid; gap: 10px; }
.so-form form { display: grid; gap: 10px; }
.so-form label { font-weight: 600; font-size: 13px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.row .grow { flex: 1 1 200px; }
.so-list { padding: 14px; display: grid; gap: 12px; min-width: 0; }
.so-item { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 10px 12px; display: grid; gap: 6px; }
.so-meta { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.so-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.so-reply { margin-left: 16px; }
.so-own { border-left: 3px solid var(--accent); padding-left: 10px; color: var(--muted); }
.so-hidden { opacity: 0.6; }
@media (max-width: 760px) { .so { grid-template-columns: minmax(0, 1fr); } }
`;

const SOCIAL_BODY = String.raw`
<main class="page so">
  <div class="so-forms">
    <section class="card so-form" aria-labelledby="so-c-h">
      <h2 id="so-c-h">Write a comment</h2>
      <form id="so-c-form" autocomplete="off">
        <label for="so-c-post">Post</label>
        <select class="field" id="so-c-post" required></select>
        <label for="so-c-parent">Reply under</label>
        <select class="field" id="so-c-parent"><option value="">A new comment</option></select>
        <label for="so-c-name">Display name</label>
        <input class="field" id="so-c-name" type="text" maxlength="60" required placeholder="Jordan K.">
        <label for="so-c-text">Comment</label>
        <textarea class="field" id="so-c-text" maxlength="2000" required placeholder="Write as the commenter"></textarea>
        <div class="row">
          <button class="btn primary" id="so-c-post-btn" type="submit">Post comment</button>
          <span class="err grow" id="so-c-err" role="alert"></span>
        </div>
      </form>
    </section>
    <section class="card so-form" aria-labelledby="so-m-h">
      <h2 id="so-m-h">Send a DM</h2>
      <form id="so-m-form" autocomplete="off">
        <label for="so-m-account">Account</label>
        <select class="field" id="so-m-account" required></select>
        <label for="so-m-name">Display name</label>
        <input class="field" id="so-m-name" type="text" maxlength="60" required placeholder="Jordan K.">
        <label for="so-m-text">Message</label>
        <textarea class="field" id="so-m-text" maxlength="2000" required placeholder="Write as the sender"></textarea>
        <div class="row">
          <button class="btn primary" id="so-m-send" type="submit">Send DM</button>
          <span class="err grow" id="so-m-err" role="alert"></span>
        </div>
      </form>
    </section>
  </div>
  <div class="so-forms">
    <section class="card so-list" aria-labelledby="so-posts-h">
      <h2 id="so-posts-h">Recent posts and comments</h2>
      <div id="so-posts" role="list" aria-live="polite"></div>
    </section>
    <section class="card so-list" aria-labelledby="so-dms-h">
      <h2 id="so-dms-h">DMs</h2>
      <div id="so-dms" role="list" aria-live="polite"></div>
    </section>
  </div>
</main>
`;

const SOCIAL_JS = String.raw`
var view = { accounts: [], posts: [], dms: [] };
function when(iso) { return new Date(iso).toLocaleString(); }
function fillSelect(select, options, keep) {
  var was = select.value;
  clear(select);
  options.forEach(function (o) { select.appendChild(h('option', { value: o.value, text: o.text })); });
  if (keep && options.some(function (o) { return o.value === was; })) select.value = was;
}
function postOf(id) { return view.posts.filter(function (p) { return p.id === id; })[0] || null; }
function renderParents() {
  var post = postOf($('so-c-post').value);
  var tops = post ? post.comments.filter(function (c) { return c.parent_id === null; }) : [];
  fillSelect($('so-c-parent'), [{ value: '', text: 'A new comment' }].concat(tops.map(function (c) { return { value: c.id, text: c.author_name + ': ' + c.text.slice(0, 40) }; })), true);
}
function renderForms() {
  fillSelect($('so-c-post'), view.posts.map(function (p) { return { value: p.id, text: p.network_name + ' · ' + p.text.slice(0, 50) }; }), true);
  fillSelect($('so-m-account'), view.accounts.map(function (a) { return { value: a.id, text: a.network_name + ' · ' + a.handle }; }), true);
  renderParents();
}
function commentNode(c) {
  var cls = 'so-item' + (c.parent_id ? ' so-reply' : '') + (c.own ? ' so-own' : '') + (c.hidden ? ' so-hidden' : '');
  return h('div', { class: cls }, [
    h('div', { class: 'so-meta' }, [
      h('strong', { text: c.own ? 'Practice reply' : c.author_name }),
      c.hidden ? h('span', { class: 'pill', text: 'Hidden' }) : null,
      h('span', { class: 'muted', text: when(c.at) }),
    ]),
    h('div', { class: 'so-text', text: c.text }),
  ]);
}
function renderPosts() {
  var box = $('so-posts');
  clear(box);
  if (!view.posts.length) { box.appendChild(h('p', { class: 'muted', text: 'No posts on a connected account.' })); return; }
  view.posts.forEach(function (p) {
    box.appendChild(h('div', { class: 'so-item', role: 'listitem' }, [
      h('div', { class: 'so-meta' }, [h('span', { class: 'pill', text: p.network_name }), h('span', { class: 'muted', text: when(p.published_at) })]),
      h('div', { class: 'so-text', text: p.text }),
    ].concat(p.comments.map(commentNode))));
  });
}
function renderDms() {
  var box = $('so-dms');
  clear(box);
  if (!view.dms.length) { box.appendChild(h('p', { class: 'muted', text: 'No DMs yet.' })); return; }
  view.dms.forEach(function (t) {
    box.appendChild(h('div', { class: 'so-item', role: 'listitem' }, [
      h('div', { class: 'so-meta' }, [h('strong', { text: t.user_name }), h('span', { class: 'pill', text: t.network_name })]),
    ].concat(t.messages.map(function (m) {
      return h('div', { class: m.from === 'practice' ? 'so-own so-text' : 'so-text' }, [
        h('span', { class: 'muted', text: (m.from === 'practice' ? 'Practice' : t.user_name) + ' · ' + when(m.at) + ' · ' }),
        m.text,
      ]);
    }))));
  });
}
function load() {
  return api('/social').then(function (res) {
    if (!res.ok) { $('so-c-err').textContent = 'Could not load the social accounts.'; return; }
    view = res.data;
    renderForms();
    renderPosts();
    renderDms();
  });
}
function submit(form, err, button, path, body) {
  $(err).textContent = '';
  $(button).disabled = true;
  return api(path, { method: 'POST', body: body }).then(function (res) {
    $(button).disabled = false;
    if (res.status === 409) { $(err).textContent = 'That account is not connected.'; return false; }
    if (!res.ok) { $(err).textContent = 'Check the fields: a name, and a text of 1 to 2000 characters.'; return false; }
    load();
    return true;
  }, function () { $(button).disabled = false; return false; });
}
function start() {
  load();
  setInterval(load, 4000);
  $('so-c-post').onchange = renderParents;
  $('so-c-form').onsubmit = function (event) {
    event.preventDefault();
    var post = postOf($('so-c-post').value);
    if (!post) return;
    var body = { account_id: post.account_id, post_id: post.id, parent_id: $('so-c-parent').value || null, author_name: $('so-c-name').value, text: $('so-c-text').value };
    submit('so-c-form', 'so-c-err', 'so-c-post-btn', '/social/comments', body).then(function (ok) { if (ok) $('so-c-text').value = ''; });
  };
  $('so-m-form').onsubmit = function (event) {
    event.preventDefault();
    var body = { account_id: $('so-m-account').value, user_name: $('so-m-name').value, text: $('so-m-text').value };
    submit('so-m-form', 'so-m-err', 'so-m-send', '/social/messages', body).then(function (ok) { if (ok) $('so-m-text').value = ''; });
  };
}
boot(start);
`;

export const SOCIAL_PAGE = shell({ title: 'Social · Medical RevOps', active: 'social', css: SOCIAL_CSS, body: SOCIAL_BODY, script: SOCIAL_JS });
