# Lead Desk — visual design

Taken from the client's "Prima Luxury — Lead Desk training guide" (October 2026 draft), for visual design only.
The guide's wording, flows and figures are not requirements; `docs/archive/prima/spec.md` is. Page renders for agents to look at
are in `.agents/design-ref/hi-NN.png` (gitignored, not committed).

## Brand assets
- `web/public/logo.png`: the full lockup (crest + PRIMA LUXURY / REAL ESTATE BROKER), on white. Used on the
  sign-in screen.
- `web/public/crest.png`: the crest alone, on white. It always sits in a **white circle with a thin gold ring**
  (top bar, QR centre, WhatsApp avatar).
- PWA icons `icon-192/512`, `icon-maskable-512`, `apple-touch-icon`, `favicon` are generated from the crest. The
  source was 136 px, so the large icons are soft; replace them when a high-resolution crest arrives.

## Tokens (already in `web/src/styles.css`)
Navy `#1F2A5E`, gold `#B08D3C`, background `#F4F5F9`, white cards with 14 px radius, text `#151B38`, muted
`#6B7290`, borders `#E5E7EF`. Teal `#0F7C83` for rental, green `#17784A` for done or ok, orange `#B45309` for
warnings or waiting. Each colour has a pale `-50` tint used for pill and avatar backgrounds.
Playfair Display for page titles, big numbers and prices; Manrope for everything else.

## Patterns
- **Top bar:**
  - Deep navy (a subtle navy-to-darker gradient is fine).
  - The crest circle, a small gold letter-spaced "PRIMA LUXURY" eyebrow (with " · SETTINGS" on sub-pages), and the
    page title in white Playfair.
  - An optional round translucent icon button on the right (bell, calendar, phone).
  - The Leads and Reports headers carry their search field or range pills inside the navy band.
- **Bottom tab bar:** white, with a thin icon above each label. The active tab has a gold icon and a navy bold label;
  inactive tabs are muted.
- **Stat tiles:** a row of three white cards. A big Playfair number on top (navy; gold for the highlighted one;
  orange for "Need you") and a small muted label under it, with an optional green or orange delta ("+12%").
- **Filter chips:** pill buttons with a small icon. The selected chip is navy filled with white text; the others are
  white with a border.
- **Lists:** white cards with 14 px radius.
  - An initials avatar on a pale tint: gold-50 for off-plan, navy-50 for secondary, teal-50 for rental, grey
    otherwise. A "+44"-style prefix stands in when there is no name.
  - The bold name, the time at the top right, and a muted one-line summary that is ellipsed.
  - A row of pills: the category tag (gold / navy / teal tint), a status pill (green with a check for "Sent to
    Sara", grey with a sparkle for "AI replying"), and an outlined source pill (Bayut / WhatsApp).
- **Pills:** fully rounded, small semibold text, on a pale tint of their colour. "Inactive" is orange-50, "WhatsApp
  linked" green-50, "WhatsApp not linked" orange-50.
- **Conversation:**
  - The lead's bubbles are white on the left with a muted time.
  - The AI's bubbles are navy on the right with white text and a gold sparkle "AI · 14:04"; admin bubbles are navy too,
    labelled "You".
  - Property cards are white with an image area, a bold title and the price in gold Playfair ("AED 165,000 / year").
  - The composer is a pill-shaped input with a round pause button on the left and a round gold send button on the
    right.
  - Collected details show above the chat as green-50 chips with a check. Missing required details are dashed
    outline chips.
- **Playbooks:** three category cards with an icon (crane / house / key). The selected one has a gold-50 fill and a
  gold border. Section labels are small letter-spaced muted caps ("INSTRUCTIONS FOR THE AI", "ASK BEFORE HANDOVER").
  Required fields are rows with gold toggles. The bottom buttons are an outlined "Test chat" with a sparkle and a
  gold filled "Save".
- **Agents:** a gold round floating "+" button above the tab bar. The key icon button sends a new PIN. Inactive
  agents are greyed. Confirmations appear as a dark navy toast with a check.
- **Settings:** group labels in small caps ("CONNECTIONS", "WHATSAPP"). Each row is a white card with a tinted icon
  square, a bold title, a muted subline, and a status pill or small outlined button on the right ("Online", "OK",
  "Change", "Test").
- **My WhatsApp:**
  - The QR sits in a white card with a gold rounded frame and the crest in the centre.
  - An orange status line "Waiting for scan · new code in 18 s".
  - The steps are numbered white cards with navy number badges.
  - A muted privacy note under them.
- **Reports:**
  - Range pills in the navy header, the selected one gold.
  - An Overall / By agent segmented control.
  - Stat tiles with deltas.
  - Line or area chart: navy for all leads, gold for qualified. Source donut: navy Bayut, gold Property Finder,
    teal WhatsApp. Funnel bars: navy to lighter navy, then gold.
  - The agent leaderboard uses stacked bars: pale navy for contacted, navy for viewing, gold for won.
  - The AgentCard has a gold close-rate ring, icon rows (leads · won, first call median, oldest waiting) and day
    columns, with the highlighted day in gold.
- **Sign in:** the logo lockup centred on white, "Welcome back" in Playfair, an Agent / Admin segmented control, a
  phone field with a fixed "+971" prefix, PIN boxes, and a full-width navy "Sign in" button with a lock icon.
- **Numbered badges** (gold circles with white numerals) and gold-50 "Good to know" panels are guide furniture;
  use them only where the app shows steps.
