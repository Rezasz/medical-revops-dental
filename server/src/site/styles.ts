// The website's stylesheet (FD-67), served as /assets/site/site.css on both hosts (the staff preview reads it too). It
// holds no URL and no @import: the page's CSP allows styles from 'self' only, and nothing is fetched from another
// origin. Colours that depend on the theme come from /assets/site/theme.css (theme.ts); everything else is here. Light
// by default; dark follows the system's preference. System font stacks only.

export const SITE_CSS = String.raw`
:root {
  --bg: #ffffff;
  --surface: #f4f7f7;
  --surface-2: #e9efef;
  --border: #d5dfdf;
  --text: #10201f;
  --muted: #4a5b5a;
  --link: #0b5c55;
  --focus: #1769c4;
  --radius: 18px;
  --radius-sm: 12px;
  --shadow: 0 1px 2px rgba(16, 32, 31, 0.06), 0 8px 24px rgba(16, 32, 31, 0.06);
  --wrap: 1120px;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b1213;
    --surface: #121c1d;
    --surface-2: #192627;
    --border: #2a3a3b;
    --text: #e8f0ef;
    --muted: #a3b5b3;
    --link: #7fd6cb;
    --focus: #6aa8ff;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
    color-scheme: dark;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font, system-ui, sans-serif);
  font-size: 17px;
  line-height: 1.55;
}
img { max-width: 100%; height: auto; display: block; }
a { color: var(--link); text-underline-offset: 3px; }
a:focus-visible, button:focus-visible, summary:focus-visible, textarea:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}
h1, h2, h3 { line-height: 1.2; margin: 0 0 12px; letter-spacing: -0.01em; }
h1 { font-size: clamp(32px, 5vw, 52px); }
h2 { font-size: clamp(24px, 3.4vw, 34px); }
h3 { font-size: 19px; }
p { margin: 0 0 12px; }
.wrap { max-width: var(--wrap); margin: 0 auto; padding: 0 20px; }
.skip { position: absolute; left: -9999px; top: 8px; }
.skip:focus { left: 8px; background: var(--bg); padding: 8px 12px; border-radius: 8px; z-index: 10; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.site-header { position: sticky; top: 0; z-index: 5; background: var(--bg); border-bottom: 1px solid var(--border); }
.site-header .wrap { display: flex; align-items: center; gap: 20px; min-height: 68px; flex-wrap: wrap; padding-top: 8px; padding-bottom: 8px; }
.brand { display: flex; align-items: center; gap: 10px; color: var(--text); text-decoration: none; font-weight: 700; font-size: 19px; }
.brand .mark { width: 34px; height: 34px; }
.site-nav { flex: 1 1 auto; }
.site-nav ul { list-style: none; display: flex; flex-wrap: wrap; gap: 4px 18px; margin: 0; padding: 0; }
.site-nav a { color: var(--muted); text-decoration: none; font-weight: 600; font-size: 15px; padding: 6px 0; display: inline-block; }
.site-nav a:hover, .site-nav a[aria-current="page"] { color: var(--text); box-shadow: inset 0 -2px 0 var(--primary); }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 46px; padding: 0 22px; border-radius: 999px; border: 2px solid transparent;
  font: inherit; font-weight: 700; font-size: 16px; text-decoration: none; cursor: pointer;
}
.btn-primary { background: var(--primary); color: var(--on-primary); }
.btn-accent { background: var(--accent); color: var(--on-accent); }
.btn-ghost { background: transparent; color: var(--text); border-color: var(--border); }
.btn-call { background: var(--surface); color: var(--text); border-color: var(--border); min-height: 40px; padding: 0 16px; font-size: 15px; }
.btn:hover { filter: brightness(0.96); }

.s { padding: 64px 0; }
.s:nth-child(even) { background: var(--surface); }
.s-hero { padding: 56px 0 64px; }
.hero-grid { display: grid; gap: 32px; align-items: center; }
.hero-copy p { font-size: 19px; color: var(--muted); max-width: 34em; }
.hero-art { width: 100%; max-width: 520px; justify-self: center; border-radius: var(--radius); }
.actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
@media (min-width: 860px) {
  .hero-grid { grid-template-columns: 1.1fr 0.9fr; }
}

.cards { list-style: none; margin: 24px 0 0; padding: 0; display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
.card { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 22px; box-shadow: var(--shadow); }
.s:nth-child(even) .card { background: var(--bg); }
.card p { color: var(--muted); margin: 0; }

.chips { list-style: none; margin: 18px 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.chip { border: 1px solid var(--border); background: var(--bg); border-radius: 999px; padding: 6px 14px; font-size: 15px; }

.quote { margin: 0 auto; max-width: 760px; text-align: center; }
.quote blockquote { margin: 0; font-size: clamp(21px, 2.6vw, 27px); line-height: 1.4; font-weight: 600; }
.quote figcaption { margin-top: 14px; color: var(--muted); }
.quote-label { display: inline-block; font-size: 13px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 2px 10px; margin-bottom: 14px; }
.rating { font-weight: 700; color: var(--text); }

.band { background: var(--primary); color: var(--on-primary); border-radius: var(--radius); padding: 36px 28px; display: grid; gap: 18px; align-items: center; }
.band h2, .band p { color: var(--on-primary); }
@media (min-width: 860px) {
  .band { grid-template-columns: 1fr auto; padding: 40px 48px; }
}

.faq { margin-top: 20px; display: grid; gap: 10px; max-width: 820px; }
.faq details { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0 18px; }
.faq summary { cursor: pointer; font-weight: 700; padding: 16px 0; list-style-position: outside; }
.faq details > div { padding: 0 0 14px; color: var(--muted); }

.team { list-style: none; margin: 24px 0 0; padding: 0; display: grid; gap: 16px; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); }
.member { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 22px; }
.avatar { width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; font-size: 20px; margin-bottom: 12px; background: var(--primary); color: var(--on-primary); }
.avatar-1 { background: var(--accent); color: var(--on-accent); }
.avatar-2 { background: var(--surface-2); color: var(--text); }
.role { color: var(--muted); font-weight: 600; margin-bottom: 8px; }
.bio { color: var(--muted); margin: 0; }

.contact-grid { display: grid; gap: 28px; }
@media (min-width: 860px) {
  .contact-grid { grid-template-columns: 1fr 1fr; }
}
.contact-list { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 8px; }
address { font-style: normal; }
.hours { border-collapse: collapse; width: 100%; max-width: 380px; }
.hours th, .hours td { text-align: left; padding: 6px 0; border-bottom: 1px solid var(--border); font-weight: 400; }
.hours th { font-weight: 700; padding-right: 16px; }

.form-band { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); padding: 28px; }

.site-footer { border-top: 1px solid var(--border); padding: 40px 0 120px; color: var(--muted); font-size: 15px; }
.footer-grid { display: grid; gap: 24px; }
@media (min-width: 860px) {
  .footer-grid { grid-template-columns: 1.2fr 1fr 1fr; }
}
.site-footer h2 { font-size: 16px; color: var(--text); }
.demo-line { margin-top: 24px; padding: 10px 14px; border: 1px dashed var(--border); border-radius: var(--radius-sm); }

.notfound { padding: 96px 0; text-align: center; }

.chat-bubble {
  position: fixed; right: 20px; bottom: 20px; z-index: 20;
  display: inline-flex; align-items: center; gap: 10px; min-height: 54px; padding: 0 22px;
  border-radius: 999px; border: 0; background: var(--primary); color: var(--on-primary);
  font: inherit; font-weight: 700; text-decoration: none; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22); cursor: pointer;
}
.chat-panel {
  position: fixed; right: 20px; bottom: 86px; z-index: 21; width: 380px; height: 560px; max-height: calc(100vh - 110px);
  border-radius: var(--radius); overflow: hidden; border: 1px solid var(--border); background: var(--bg); box-shadow: 0 16px 48px rgba(0, 0, 0, 0.28);
}
.chat-panel iframe { width: 100%; height: 100%; border: 0; display: block; }
@media (max-width: 520px) {
  .chat-panel { right: 8px; left: 8px; width: auto; bottom: 80px; height: calc(100vh - 100px); }
  .chat-bubble { right: 12px; bottom: 12px; }
}

body.widget { background: var(--bg); font-size: 16px; height: 100vh; display: flex; flex-direction: column; }
.w-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px; background: var(--primary); color: var(--on-primary); }
.w-head strong { flex: 1 1 auto; }
.w-close { background: transparent; color: var(--on-primary); border: 0; font: inherit; font-size: 22px; line-height: 1; cursor: pointer; padding: 4px 8px; border-radius: 8px; }
.w-body { flex: 1 1 auto; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
.w-copy { background: var(--surface); border-radius: var(--radius-sm); padding: 12px 14px; color: var(--text); }
.w-copy p { margin: 0; }
.w-copy p + p { margin-top: 8px; color: var(--muted); }
.w-demo { font-size: 13px; color: var(--muted); border: 1px dashed var(--border); border-radius: var(--radius-sm); padding: 8px 10px; }
.w-log { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.w-msg { max-width: 85%; padding: 10px 13px; border-radius: 16px; white-space: pre-wrap; overflow-wrap: anywhere; }
.w-from-visitor { align-self: flex-end; background: var(--primary); color: var(--on-primary); border-bottom-right-radius: 6px; }
.w-from-assistant, .w-from-team { align-self: flex-start; background: var(--surface); color: var(--text); border-bottom-left-radius: 6px; }
.w-who { display: block; font-size: 12px; font-weight: 700; color: var(--muted); margin-bottom: 2px; }
.w-from-visitor .w-who { color: inherit; opacity: 0.85; }
.w-typing { font-size: 13px; color: var(--muted); }
.w-note { font-size: 14px; color: var(--muted); }
.w-form { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--border); background: var(--bg); }
.w-form textarea { flex: 1 1 auto; resize: none; min-height: 44px; max-height: 120px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font: inherit; }
.w-form button { background: var(--primary); color: var(--on-primary); border: 0; border-radius: 12px; padding: 0 16px; font: inherit; font-weight: 700; cursor: pointer; }
.w-form button[disabled] { opacity: 0.6; cursor: default; }
[hidden] { display: none !important; }
`;
