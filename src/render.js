// All DOM rendering: the encounter ranking, the "spend your roll on" verdict,
// this week's vault panel, and the per-encounter item pools.
//
// Markup is built with the `html` tag, which escapes every interpolated value — see src/html.js
// for why that is the default here. Item names come from QE Live's database and character names
// from a pasted report, so nothing on this page is text this app wrote.
//
// Elements are addressed through src/dom.js rather than by raw id, so a rename in index.html is a
// type error rather than a null.

import { CLASS_COLOR, WATERMARK_NAME } from "./classes.js";
import { loadQEData, QE_DATA } from "./data.js";
import { $, setDisplayed, setHTML, setShown, setText } from "./dom.js";
import { html, join } from "./html.js";
import { classSpecs, specId, specInfo } from "./loot.js";
import {
  activeLootSpec,
  buildGroups,
  crestSavingRange,
  diffKey,
  diffLabel,
  dv,
  hasPct,
  priceWith,
  rawUnitOf,
  resolve,
  rollScored,
  simcLootSpec,
  unitOf,
  upgradesOf,
  vaultChoice,
  vaultStatus,
} from "./model.js";
import {
  REWARD_SEASON,
  REWARDS_LIVE,
  rewardOf,
  SEASON,
  SEASON_LABEL,
  seasonDrift,
  seasonName,
  tokenVaultWindow,
  tokenWeekNow,
} from "./season.js";
import { active, simcOf, state } from "./store.js";
import { iconHTML, linkHTML, nameHTML } from "./wowhead.js";

/**
 * The app's mark, drawn rather than set as 🎲 — an emoji is a different object on every platform and
 * brings a palette this page doesn't control. Kept in sync with the copy in index.html's masthead.
 */
const DIE = html`<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <rect
    x="1.6"
    y="1.6"
    width="20.8"
    height="20.8"
    stroke="currentColor"
    stroke-width="1.7"
  />
  <circle cx="7.6" cy="7.6" r="1.85" fill="currentColor" />
  <circle cx="12" cy="12" r="1.85" fill="currentColor" />
  <circle cx="16.4" cy="16.4" r="1.85" fill="currentColor" />
</svg>`;

/** Fill in the season-dependent copy. Runs once at boot; nothing here changes at runtime. */
export function renderSeason() {
  setText("seasonLabel", SEASON_LABEL);
  setText("tokenNote", SEASON.tokenNote);
  // Only shown in a season that promotes rolls, where "the drop" and "what you'd receive" part ways.
  setShown("rewardNote", !!SEASON.rollReward);
  if (!SEASON.rollReward) return;
  setHTML(
    "rewardNote",
    html`A Season ${SEASON.number} bonus roll pays out
      <strong>as if the item came from your Great Vault</strong>, not off the
      boss: a Mythic boss hands back a fully upgraded item, Heroic and a +10 or
      higher key the first step of Myth. The item levels below are what a roll
      would actually give you — from the 12.1 PTR, so they may still move. What
      the <em>scores</em> are the value of depends on which tool ran the report,
      and each encounter says so where it matters.`,
  );
}

/* ---------- the reward pane ----------
   What a bonus roll actually hands you, per source. The game shows this nowhere: in game a boss
   drops what it drops, and the fact that a roll pays out on your *vault's* track instead is a rule
   you either read a guide for or install an addon to see. Every figure in it is already load-bearing
   somewhere in this app — the payout drives the dupe check, the item level on every row and the
   crest line — so the pane is the one place they're all legible at once rather than inferred from a
   chip on a card.

   It documents REWARD_SEASON, which is pinned rather than following the season the app is pricing;
   see src/season.js for why. So the heading always names its season, and the state line at the top
   says whether the page below is playing by these rules yet. */

/** The pane's rows, hardest first. Names are the pane's, not the report's difficulty vocabulary. */
const REWARD_ROWS = [
  { key: "mythic", name: "Mythic raid boss" },
  { key: "heroic", name: "Heroic raid boss" },
  { key: "normal", name: "Normal raid boss" },
  { key: "lfr", name: "Raid Finder boss" },
  { key: "mythic-plus", name: "M+ dungeon" },
];

/**
 * "Tuesday, August 18" — a reset, written the way the guides that date the season write it.
 *
 * Formatted in UTC rather than the reader's zone on purpose: these are the dates every week-by-week
 * guide is keyed to, and shifting one to "Wednesday, August 19" for a reader east of London would
 * quietly disagree with the guide they're holding.
 */
const RESET_FMT = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

/**
 * Which week it is, against the window in which the token costs a vault slot.
 *
 * The season's rules are written in week numbers, and until this line existed every one of them had
 * to be resolved against a calendar by hand. `long` is the drawer's version, a paragraph of its own;
 * the short one is a clause inside the vault banner's prose. Both come off one state so they can't
 * drift, and both render nothing where the season has no published dates.
 *
 * @param {import("./season.js").Season} s
 * @param {boolean} [long]
 */
function weekNowHTML(s, long) {
  const w = tokenWeekNow(s);
  if (!w) return "";
  const opens = RESET_FMT.format(w.opens),
    trades = RESET_FMT.format(w.trades);
  if (w.state === "before")
    return long
      ? html`<b>${seasonName(s)} opens ${opens}</b> — that's week 1. The first
          vault with a token in it is week ${tokenVaultWindow(s).from},
          ${trades}.`
      : html` The season opens ${opens}; the trade starts ${trades}.`;
  if (w.state === "early")
    return long
      ? html`<b>It's week ${w.week}.</b> There's no token in this vault — the
          first one is week ${tokenVaultWindow(s).from}, ${trades}.`
      : html` Week ${w.week}: no token in this vault yet, so nothing is being
        given up for one.`;
  if (w.state === "second")
    return long
      ? html`<b>It's week ${w.week}.</b> You're handed a token every week now,
          and the vault still offers one on top — so the item costs you a
          second roll this week, not your only one.`
      : html` Week ${w.week}: you're handed a token weekly too, so the vault's
        is a second roll — it or the item.`;
  return long
    ? html`<b>It's week ${w.week}.</b> The token is a Great Vault slot this
        week: take it or take the item, not both.`
    : html` Week ${w.week}: the token <em>is</em> a vault slot, so it's one or
        the other.`;
}

/**
 * A track step — "Myth 1/6" — in its track's colour: the game's item-quality ladder, which is how a
 * character sheet paints item levels (Myth legendary, Hero epic, Champion rare, Veteran uncommon,
 * Adventurer common). Anything that isn't a known track reads as plain text. See `.trk` in styles.css
 * for where it's spent and where it deliberately isn't.
 *
 * @param {string|null|undefined} label
 * @param {string|number} [text]  What to print in that colour, where it isn't the label itself — an
 *   item level, say, the way the character sheet prints one.
 */
function trackTag(label, text) {
  if (!label) return text == null ? "" : String(text);
  const name = label.split(" ")[0].toLowerCase();
  const shown = text == null ? label : text;
  return TRACK_NAMES.includes(name)
    ? html`<span class="trk t-${name}">${shown}</span>`
    : String(shown);
}
const TRACK_NAMES = ["myth", "hero", "champion", "veteran", "adventurer"];

/**
 * "up to 80 Myth" — crests the payout saves you, or an em dash where it saves none.
 *
 * "Up to" rather than "≈": the figure is a ceiling, not a rounding, and the two signal different
 * things to someone reading a number off a table. What it assumes is set out under the table.
 */
function crestCell(r) {
  return r.crests ? html`up to ${r.crests} ${r.crestKind || ""}` : "—";
}

/**
 * One source's row. `here` marks the difficulty the board is currently being ranked at, and
 * `keyLevel` does the same job for the M+ row, which has no raid difficulty to be marked by. They
 * are the pane's one live connection to the page behind it: the table is otherwise the same table
 * all week, and the row that answers "so what am I looking at" is the one you came for.
 *
 * The M+ row quotes whichever rung the report was run at, resolved the same way the cards resolve
 * it, so the pane and the ranking cannot disagree about what a dungeon roll pays.
 */
function rewardRowHTML(table, row, here, keyLevel) {
  const dungeon = row.key === "mythic-plus";
  const r = dungeon
    ? rewardOf(REWARD_SEASON, "dungeon", null, keyLevel)
    : table[row.key];
  if (!r) return "";
  const top = r.ladder?.[r.ladder.length - 1];
  const mine = dungeon ? keyLevel != null : row.key === here;
  return html`<tr class="${mine ? "here" : ""}">
    <th scope="row">
      ${row.name}${top && html`<span class="qual">${r.at || top.at}</span>`}${
        mine &&
        html`<span class="mine">your ${dungeon ? "key" : "raid diff"}</span>`
      }
    </th>
    <td>${trackTag(r.label) || "—"}</td>
    <td class="tnum">${r.ilvl == null ? "—" : r.ilvl}</td>
    <td>${crestCell(r)}</td>
  </tr>`;
}

/**
 * The end-of-raid tier, as a sub-row of the difficulty row it's an exception to. Read through
 * `rewardOf` like the cards, so the crest figure it inherits is the one they quote.
 *
 * @param {import("./season.js").Special} sp
 * @param {import("./season.js").Reward} r  What a roll on those bosses pays at that difficulty.
 */
function specialRowHTML(sp, r) {
  return html`<tr class="sub">
    <th scope="row">…its last ${sp.lastBosses} bosses</th>
    <td>${trackTag(r.label) || "—"}</td>
    <td class="tnum">${r.ilvl == null ? "—" : r.ilvl}</td>
    <td>${crestCell(r)}</td>
  </tr>`;
}

/**
 * The M+ ladder, and which rung the page is pricing.
 *
 * `keyLevel` is QE's key-slider index off the loaded report, or null where nothing recorded one —
 * a Droptimizer, a QE report from before 12.1, or no report at all. Those still get the top rung
 * quoted everywhere, so the foot has to keep saying by how much that can be out; a report that
 * *does* say gets the row marked instead, because the ceiling caveat is then simply not true of it.
 *
 * @param {import("./season.js").Reward} r
 * @param {number|null} [keyLevel]
 */
function ladderHTML(r, keyLevel) {
  const rungs = r.ladder || [];
  if (rungs.length < 2) return "";
  const over = rungs[rungs.length - 1].ilvl - rungs[0].ilvl;
  const mine =
    keyLevel == null
      ? null
      : rungs.find((k) => (k.keys || []).includes(keyLevel));
  return html`<section class="rwd-sec">
    <h3>M+, by key level</h3>
    <table class="rwd">
      <thead>
        <tr>
          <th scope="col">Key</th>
          <th scope="col">Track</th>
          <th scope="col">ilvl</th>
        </tr>
      </thead>
      <tbody>
        ${rungs.map(
          (k) =>
            html`<tr class="${k === mine ? "here" : ""}">
              <th scope="row">
                ${k.at}${k === mine && html`<span class="mine">your key</span>`}
              </th>
              <td>${trackTag(k.label)}</td>
              <td class="tnum">${k.ilvl}</td>
            </tr>`,
        )}
      </tbody>
    </table>
    <p class="rwd-foot">
      ${
        mine
          ? html`Your report was run at ${mine.at}, so every dungeon row on this
            page is priced at that rung rather than the ceiling.`
          : html`Every dungeon row on this page is priced at the top rung, since
            this report doesn't record the keys you run — so a lower key is
            overstated by up to ${over} item levels.`
      }
      Only the two ends are named tracks: Midnight's tracks overlap by two
      steps, so the rungs between can be read as a step of either track and this
      table won't guess which.
    </p>
  </section>`;
}

/**
 * Draw the pane. Called once at boot and again on every render, so the "you are here" marker
 * follows the difficulty toggle.
 *
 * @param {string|null} here  Canonical difficulty key the board is ranked at, or null when there's
 *   no report loaded to have one.
 * @param {number|null} [keyLevel]  QE key-slider index the loaded report was run at, where it
 *   records one. Absent or null leaves the M+ ladder quoting its ceiling, unmarked.
 */
export function renderRewards(here, keyLevel) {
  const s = REWARD_SEASON,
    table = s.rollReward;
  // Season first, in its own line: which season's rules these are is the first thing a reader has
  // to know, and it's the one thing the page around the pane can't be trusted to imply. Both the
  // ways in are labelled from the same place, so the season is never named twice by hand.
  setHTML(
    "rewardTitle",
    html`<span class="eyebrow">${seasonName(s)}</span>What a bonus roll pays`,
  );
  setText("rewardBtn", `S${s.number} rewards`);
  $("rewardBtn").title = `What a bonus roll pays in ${seasonName(s)}`;
  setHTML(
    "rewardLink",
    REWARDS_LIVE
      ? html`A roll pays out on your Great Vault's track rather than the drop's,
          which is where the item levels above come from.
          <button class="linky" data-act="rewards">
            See the reward table
          </button>`
      : html`In ${seasonName(s)} the drop's item level stops being the one you
          get: a roll pays out on your Great Vault's track instead.
          <button class="linky" data-act="rewards">
            See what it will pay
          </button>`,
  );
  if (!table) {
    setHTML(
      "rewardBody",
      html`<p class="rwd-lead">
        A ${seasonName(s)} bonus roll hands you the item exactly as the boss
        drops it — no promotion, no crests, nothing this pane can add to it.
      </p>`,
    );
    return;
  }
  const win = tokenVaultWindow(s);
  const mythCrest = table.mythic?.crests || 0;
  // The end-of-raid tier's own payout, at the difficulty the season gives it one.
  const tierRow = REWARD_ROWS.find((row) => s.special?.rollReward?.[row.key]);
  const tier = tierRow ? rewardOf(s, "raid", tierRow.key, null, true) : null;
  const weekNow = weekNowHTML(s, true);
  // The pane documents REWARD_SEASON rather than a board, but the one thing in it that *is* about
  // this character is whether the crest figure has been checked — so it reads the active board for
  // that alone. Null with no report loaded, which the copy handles as "can't check".
  const b = active();
  const paneRange = b ? crestSavingRange(b, table.mythic) : null;
  const paneSure = !!paneRange && paneRange.flat;
  // The track the crest figure is the climb across, shown so the number can be re-derived rather
  // than taken on trust. Absent for a season whose steps aren't recorded.
  const steps = table.mythic?.crestPerStep && table.mythic.crestSteps;

  setHTML(
    "rewardBody",
    html`<div class="rwd-state ${REWARDS_LIVE ? "live" : ""}">
        ${
          REWARDS_LIVE
            ? html`These are the rules the ranking below is already using.`
            : html`<b>Not live yet.</b> The page behind this is ranking
                ${seasonName(SEASON)}, where a roll simply hands you the drop.
                Nothing here is applied to those numbers.`
        }
      </div>

      <section class="rwd-sec">
        <h3>One token, either way</h3>
        <p>${s.tokenNote}</p>
        ${
          win &&
          html`<p>
            From week ${win.from} the token <em>is</em> a Great Vault slot: you
            take the token or you take the item, not both.
            ${win.from > 1 && html`There is no token in the opening vault of the season at all.`}
            ${
              win.weekly &&
              html`From week ${win.weekly} you're also handed one every week,
                and the vault keeps offering its own — so from then on the
                choice is a second roll or the item. The weekly token takes your
                best roll and the vault's buys the next: a raid boss can be
                rolled once a week, a dungeon again on another run.`
            }
          </p>`
        }
        ${weekNow && html`<p class="rwd-now">${weekNow}</p>`}
      </section>

      <section class="rwd-sec">
        <h3>Where a roll pays out</h3>
        <p>
          Not at the item level the boss drops. A roll is paid as if the item
          had come out of your Great Vault, so LFR, Normal and Heroic each jump
          to the first step of the next track up, and a Mythic boss hands the
          thing over fully upgraded.
        </p>
        <table class="rwd">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Pays</th>
              <th scope="col">ilvl</th>
              <th scope="col">Crests saved</th>
            </tr>
          </thead>
          <tbody>
            ${REWARD_ROWS.map(
              (row) =>
                html`${rewardRowHTML(table, row, here, keyLevel)}${
                  s.special?.rollReward?.[row.key] &&
                  specialRowHTML(
                    s.special,
                    rewardOf(s, "raid", row.key, null, true),
                  )
                }`,
            )}
          </tbody>
        </table>
        ${
          s.special &&
          html`<p class="rwd-foot">
            <b>${s.special.badge}.</b> ${s.special.note} It's the one place a
            roll promotes nothing — the drop is already there — so the token
            buys a second shot at it rather than an upgrade of it.
            ${
              tier?.crests
                ? html`It still saves the crests any ${tierRow.name} does: an
                    item past the top of the ${tier.crestKind || ""} track
                    leaves nothing in its slot to pay for.`
                : ""
            }
          </p>`
        }
        ${
          s.special?.heroicNote &&
          html`<p class="rwd-foot">${s.special.heroicNote}</p>`
        }
      </section>

      ${table["mythic-plus"] && ladderHTML(table["mythic-plus"], keyLevel)}

      <section class="rwd-sec">
        <h3>The crests you don't spend</h3>
        <p class="rwd-figure">
          <b
            >${
              paneRange && !paneRange.flat
                ? html`${paneRange.min}–${paneRange.max}`
                : paneRange
                  ? paneRange.max
                  : mythCrest
            }
            ${table.mythic.crestKind || ""} crests</b
          >
          <span class="cap"
            >a week saved by rolling a Mythic boss, and there is no other way to
            get
            them${
              paneRange
                ? html` — computed from your <code>/simc</code>`
                : html` — for a slot capped on the track below, which is the
                  assumption the next panels unpack`
            }</span
          >
        </p>
        <p>
          A roll doesn't pay crests out. It hands the item over already at
          ${table.mythic.label}, so the crests that would have taken it there
          are crests you never spend — the same crests you'd otherwise be
          farming for the slot. Every other payout lands on a track's first
          step, which is where a drop starts anyway, so it saves none.
        </p>
        <p>
          You save it whatever the roll hands you. An item you want arrives
          already upgraded; one you'd never wear still unlocks that slot, so the
          piece you actually equip upgrades free. So the saving can't change
          <em>which</em> item you're rolling for — only whether a Mythic boss
          beats a dungeon for the same single token, which is exactly the
          comparison the EV can't make.
        </p>
        <p class="rwd-assume">
          <b>Where the figure comes from.</b>
          ${
            steps
              ? html`The ${table.mythic.crestKind || ""} track runs
                ${steps.join(" · ")}, at ${table.mythic.crestPerStep} crests a
                step — one flat price for every slot, two-handers included. A
                Mythic boss drops at ${steps[0]} and a roll hands it over at
                ${steps[steps.length - 1]}, which is ${steps.length - 1} steps.`
              : html`It's the climb from where a Mythic boss drops an item to
                where a roll hands it over.`
          }
        </p>
        <p class="rwd-assume">
          <b>Why one of those steps is free.</b> A step costs nothing if your
          slot's <em>high watermark</em> — the best item level you've held there
          — already covers it, and Midnight's tracks overlap by two steps, so
          ${
            table.mythic.crestFreeTo == null
              ? html`the top of the track below is also this track's second step`
              : html`ilvl ${table.mythic.crestFreeTo} is both the top of the
                Hero track and the second step of
                ${table.mythic.crestKind || ""}`
          }.
          Take a Heroic item in that slot to the top of <em>its</em> track and
          you've bought that mark with Hero crests, which M+ hands out freely —
          so the first ${table.mythic.crestKind || ""} step never costs
          ${table.mythic.crestKind || ""} crests.
          ${
            steps &&
            html`That's why the figure is
            ${(steps.length - 2) * table.mythic.crestPerStep} and not
            ${(steps.length - 1) * table.mythic.crestPerStep}:
            ${steps.length - 2} paid steps, not ${steps.length - 1}.`
          }
          Never spend ${table.mythic.crestKind || ""} crests on that step, and
          the page never prices a roll as though you had.
        </p>
        <p class="rwd-assume">
          <b>What yours actually is.</b>
          ${
            !paneRange
              ? html`A <code>/simc</code> paste carries
                  <code>slot_high_watermarks</code>, the best item level you've
                  held in each slot, which is all this needs to compute the
                  figure per slot instead of assuming it. Without one it stays
                  the assumption above.`
              : paneSure
                ? html`Every one of your ${paneRange.slots} slots works out at
                  ${paneRange.max}, so that's the figure wherever a roll lands —
                  computed from your marks, not assumed.`
                : html`Across your ${paneRange.slots} slots it ranges from
                  ${paneRange.min} to ${paneRange.max}: the further a slot has
                  climbed, the less is left to save.`
          }
          Each encounter card narrows this to the slots its own pool can land
          in, so a boss with one item left saves exactly what that slot does.
        </p>
      </section>

      <section class="rwd-sec">
        <h3>
          ${REWARDS_LIVE ? "What it changes on this page" : "What it will change here"}
        </h3>
        ${!REWARDS_LIVE && html`<p>Once the app moves to ${seasonName(s)}:</p>`}
        <ul class="rwd-list">
          <li>
            Item levels on every row are what a <em>roll</em> would hand you,
            not what the boss drops — that's what the Wowhead card is built from
            too.
          </li>
          <li>
            Anything you already hold at or above the payout auto-marks
            <b>Own</b>: the roll would only dupe it. A lower copy stays
            <b>Want</b>, because the roll still upgrades it.
          </li>
          <li>
            ${
              b && rollScored(b)
                ? html`Scores are your QE report's <b>Upgraded Bonus Rolls</b>
                    figures: the roll's payout taken to the top of its track,
                    crests spent — not the drop.`
                : html`Scores are your report's, simmed at the level each boss
                    <em>drops</em> at, so wherever a roll promotes they're a
                    floor — and they understate that encounter against one
                    paying a lower track.`
            }
          </li>
          <li>
            The crests a roll saves you are quoted on each encounter card and
            stay out of the EV.
          </li>
        </ul>
      </section>

      ${
        s.source &&
        html`<p class="rwd-src">
          Item levels read off
          <a href="${s.source.url}" target="_blank" rel="noopener"
            >${s.source.name}</a
          >. Pre-launch figures move; if they do, everything on this page moves
          with them.
        </p>`
      }`,
  );
}

/**
 * Warn when the encounter database has fallen behind what we're being asked to rank.
 * Three independent signals: sources in this report the database can't identify (a new raid, most
 * likely), items in a QE report it can't place at any source (the same thing, seen through a report
 * that doesn't name its sources), and the database itself having moved to a season this build
 * wasn't configured for.
 *
 * All three are the site's problem to fix, not the visitor's — the banner says what it means for
 * the numbers on screen and stops there. The maintainer's fix (`npm run data`, `src/season.js`)
 * needs a local checkout nobody browsing the site has, so it goes to the console instead.
 */
function renderDataNote(built) {
  const parts = [];
  if (built.unknown.length) {
    const n = built.unknown.length,
      many = n > 1;
    const list = join(built.unknown.slice(0, 4), ", ");
    const more = n > 4 ? ` and ${n - 4} more` : "";
    parts.push(
      html`<b
          >${n} encounter${many ? "s in" : " in"} this report
          ${many ? "aren't" : "isn't"} in the site's item data yet:</b
        >
        ${list}${more}. ${many ? "They're" : "It's"} still ranked off your own
        report's numbers, so where ${many ? "they land" : "it lands"} is real,
        but ${many ? "their names and loot tables" : "the name and loot table"}
        may be incomplete. Usually means new content just went live. Clears up
        once the site's data catches up.`,
    );
    console.warn(
      "[SlowYourRoll] Encounter database is missing: " +
        built.unknown.join(", ") +
        ". Maintainer fix: rerun `npm run data` against a current QuestionablyEpic checkout and commit data/qe-data.json.",
    );
  }
  if (built.unplaced.length) {
    const n = built.unplaced.length,
      many = n > 1;
    parts.push(
      html`<b
          >${n} item${many ? "s" : ""} in this report ${many ? "aren't" : "isn't"}
          in the site's item data yet,</b
        >
        so ${many ? "they're" : "it's"} left out of the ranking: a QE report
        doesn't say which boss drops what, and the site can't place
        ${many ? "them" : "it"} without that. Usually means new content just went
        live. Clears up once the site's data catches up.`,
    );
    console.warn(
      "[SlowYourRoll] Item database is missing report items: " +
        built.unplaced.join(", ") +
        ". Maintainer fix: rerun `npm run data` against a current QuestionablyEpic checkout and commit data/qe-data.json.",
    );
  }
  if (seasonDrift(QE_DATA)) {
    parts.push(
      html`<b
          >The site's item data is from a newer season than the rest of the
          page.</b
        >
        Token costs and the season label above may be out of date, which can put
        raid and dungeon rows in the wrong order against each other. Each
        encounter's own loot table is still right.`,
    );
    console.warn(
      "[SlowYourRoll] Season drift: data/qe-data.json lists current raids " +
        (QE_DATA.currentRaids || []).join(", ") +
        ", but src/season.js is configured for " +
        (SEASON.qeRaids || []).join(", ") +
        ". Maintainer fix: in src/season.js, bump ACTIVE for a new season, or add the new id to " +
        "that season's qeRaids for a raid added mid-season.",
    );
  }
  setShown("dataNote", parts.length > 0);
  setHTML("dataNote", join(parts, html`<br /><br />`));
}

/**
 * The loot-spec picker. In game you choose which spec a boss loots you for, and that decides which
 * drops you're eligible for — so it decides the pool, and the ranking with it. Defaults to what a
 * linked /simc says you have set in game, then to the report's own spec; see `activeLootSpec`.
 * Only shown when the class has another spec to switch to.
 */
function renderLootSpec(b) {
  const own = specId(b.spec);
  const mine = own ? classSpecs(own) : [];
  const show = mine.length > 1;
  setDisplayed("lootSpecCtl", show);
  setShown("lootNote", false);
  if (!show) return;

  // Each option says where that spec came from, because the two sources routinely disagree and
  // the difference is the whole point of the control: the report says what was simmed, a linked
  // /simc says what the game will actually award.
  const cur = activeLootSpec(b);
  const fromSimc = simcLootSpec(b);
  // Both tags, when one spec is both — dropping either would leave the reader unable to tell
  // whether the two sources agree or whether one of them simply had nothing to say.
  const tag = (id) => {
    const src = [];
    if (id === own) src.push("report");
    if (id === fromSimc) src.push("in game");
    return src.length ? ` (${src.join(", ")})` : "";
  };
  setHTML(
    "lootSpecSel",
    mine.map(
      (id) =>
        html` <option value="${id}" ${id === cur ? "selected" : ""}>
          ${specInfo(id).n}${tag(id)}
        </option>`,
    ),
  );

  // Switching loot spec changes the pool honestly, but not the values: the report only ever simmed
  // one spec, so the other's gear sits at zero. Say so rather than let it read as "worth nothing".
  if (cur === own) return;
  const now = specInfo(cur).n;
  setShown("lootNote", true);
  setHTML(
    "lootNote",
    html`<b>Looting as ${now}, valued as ${specInfo(own).n}.</b> Pool sizes are
      right for this loot spec, but anything only ${now} can use scores 0,
      because the report never simmed it. Load a ${now} report to rank these
      properly.`,
  );
}

/* ---------- the report picker ----------
   One character usually has several reports loaded, one per spec — and boards are keyed by
   name · realm · spec, so within a character the spec is the *only* thing that tells two rows
   apart. So spec leads, in its class colour, and the character name only heads the group. */

/** A report's spec as "Frost Mage" — the bare spec name collides across classes. */
function specText(b) {
  const s = specInfo(specId(b.spec));
  return s ? `${s.n} ${s.c}` : b.spec || "—";
}

/** The class-coloured dot for a report, or a neutral one when the spec didn't resolve. */
function swatch(b) {
  const s = specInfo(specId(b.spec));
  return html`<span
    class="cdot"
    style="--cls:${(s && CLASS_COLOR[s.c]) || "var(--faint)"}"
  ></span>`;
}

/**
 * "Jul 22" from whatever date string the report carried; the raw text if it won't parse.
 *
 * QE writes `dateCreated` as `"2026 - 7 - 29"` — spaced separators and a one-digit month, which
 * `Date` rejects outright, so every QE report was printing that string verbatim into the masthead.
 * The parts are unambiguous once matched, so they're read out and handed to `Date` as numbers
 * rather than left to a parser that has already refused them once.
 */
function shortDate(s) {
  if (!s) return "";
  const ymd = String(s).match(
    /^\s*(\d{4})\s*-\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/,
  );
  const d = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))
    : new Date(s);
  return Number.isNaN(d.getTime())
    ? String(s).replace(/\s+/g, " ").trim()
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Where a report came from and when — the line that says how stale its numbers are. */
function boardMeta(b) {
  const drop = b.source === "droptimizer";
  const d = shortDate(b.fetchedAt);
  return (
    (drop ? "Droptimizer" : "QE Live") +
    (d ? ` · ${drop ? "loaded " : "simmed "}${d}` : "")
  );
}

/** The realm, where there is one — a suffix on both the trigger and the menu rows. */
function realmTag(b) {
  return b.realm && html` <span class="rl">${b.realm}</span>`;
}

function renderBoardPicker(b) {
  setHTML(
    "boardBtn",
    html`${swatch(b)}<span class="nm">${b.player}</span
      ><span class="sp">${specText(b)}</span>${realmTag(b)}<span class="mk"
        >▾</span
      >`,
  );
  setText("specBadge", boardMeta(b));
  $("specBadge").title = b.fetchedAt || "";

  // Group by character, in the order they were first loaded.
  const groups = [];
  state.boards.forEach((x) => {
    const k = `${x.player}·${x.realm}`.toLowerCase();
    let g = groups.find((y) => y.k === k);
    if (!g) {
      g = { k, boards: [] };
      groups.push(g);
    }
    g.boards.push(x);
  });

  setHTML(
    "boardMenu",
    groups.map((g) => {
      // A lone report has no sibling to be confused with, so it keeps the name on its own row;
      // only a character with several specs loaded needs the name lifted into a heading.
      const multi = g.boards.length > 1,
        g0 = g.boards[0];
      const head = multi
        ? html`<div class="pgroup">${g0.player}${realmTag(g0)}</div>`
        : "";
      return html`<div class="pgrp">
        ${head}${g.boards.map((x) => boardOptionHTML(x, x.id === b.id, multi))}
      </div>`;
    }),
  );

  // With a single report there's nothing to switch to — the trigger is just the nameplate.
  $("boardBtn").disabled = state.boards.length < 2;

  closeBoardMenu();
}

function boardOptionHTML(x, on, multi) {
  const lead = multi ? html`${specText(x)}` : html`${x.player}${realmTag(x)}`;
  const sub = (multi ? "" : `${specText(x)} · `) + boardMeta(x);
  return html`<button
    class="popt ${on ? "on" : ""}"
    role="menuitemradio"
    aria-checked="${on}"
    data-board="${x.id}"
  >
    ${swatch(x)}<span class="ptext"
      ><span class="pl">${lead}</span><span class="pm">${sub}</span></span
    ><span class="pcheck">✓</span>
  </button>`;
}

/** Shut the picker. Every render passes through here — any state change closes it. */
export function closeBoardMenu() {
  setShown("boardMenu", false);
  $("boardBtn").setAttribute("aria-expanded", "false");
}

/** Re-render the whole app from current state. */
export function render() {
  const has = state.boards.length > 0;
  setShown("controls", has);
  setShown("listHead", has);
  if (!has) {
    renderRewards(null);
    setShown("dataNote", false);
    setHTML("verdict", "");
    setHTML(
      "sources",
      html`<div class="empty-state">
        <div class="big">${DIE}</div>
        <div>
          Paste a QE Live report (healers) or a Raidbots Droptimizer (everyone
          else) to see where your next roll pays best.
        </div>
        <div class="sub">
          Your report stays in this browser. Nothing is uploaded.
        </div>
      </div>`,
    );
    return;
  }
  // A saved report is waiting but the database hasn't landed yet (see src/data.js). Everything below
  // reads QE_DATA.items, so hold the frame and come back. Self-healing rather than caller-enforced:
  // render() is reached from a paste, an import, a share link and the boot path, and one of those
  // will eventually run before the fetch resolves.
  if (!QE_DATA) {
    renderRewards(null);
    setShown("dataNote", false);
    setHTML("verdict", "");
    setHTML(
      "sources",
      html`<div class="empty-state">
        <div class="big">${DIE}</div>
        <div>Loading the encounter database…</div>
      </div>`,
    );
    loadQEData().then(render, () => {
      setHTML(
        "sources",
        html`<div class="empty-state">
          <div class="big">⚠️</div>
          <div>
            Couldn't load the encounter database
            (<code>data/qe-data.json</code>).
          </div>
        </div>`,
      );
    });
    return;
  }
  const b = active();

  renderBoardPicker(b);
  $("showAll").checked = !!state.showAll;

  const built = buildGroups(b);

  // What the numbers on this page are: HPS off a healing report, DPS off a damage sim, either of
  // them optionally as a percentage of the character's own throughput. Raw is the default and the
  // left-hand button. Where no baseline can be established the control still renders, as a readout
  // — the unit has to be on screen whether or not there's a second one to switch to.
  setHTML(
    "metricSeg",
    hasPct(b)
      ? html`<button
            data-metric="raw"
            class="${b.metric !== "pct" ? "on" : ""}"
          >
            ${rawUnitOf(b)}</button
          ><button data-metric="pct" class="${b.metric === "pct" ? "on" : ""}">
            %
          </button>`
      : html`<span class="fixed">${unitOf(b)}</span>`,
  );

  // Difficulty toggle (only when there's a choice to make)
  const hasDiffs = built.diffs.length > 1;
  setDisplayed("diffCtl", hasDiffs);
  setHTML(
    "diffSeg",
    built.diffs.map(
      (d) =>
        html`<button
          data-diff="${d}"
          class="${d === built.selDiff ? "on" : ""}"
        >
          ${diffLabel(b, d)}
        </button>`,
    ),
  );

  renderRewards(diffKey(b, built.selDiff), built.keyLevel);
  renderLootSpec(b);
  renderSimcNote(b);
  renderDataNote(built);
  renderVault(b, built);
  renderVerdict(built, b);

  if (!built.rows.length) {
    setHTML(
      "sources",
      html`<div class="empty-state">
        <div class="sub">
          Nothing rollable at this filter. Try “Show older content”.
        </div>
      </div>`,
    );
    return;
  }
  setHTML(
    "sources",
    built.rows.map((r, i) => cardHTML(b, r, i)),
  );
}

/**
 * The addon can only log rolls made after it learned how, and says nothing at all when it has none
 * — which is indistinguishable from "you haven't rolled yet" unless we say so.
 */
function renderSimcNote(b) {
  const simc = simcOf(b);
  const silent = !!simc && !(simc.rolledIds || []).length;
  setShown("simcNote", silent);
  if (!silent) return;
  setHTML(
    "simcNote",
    html`<b>/simc linked, but it logged no bonus rolls.</b> The addon only
      records rolls you make <b>after</b> updating to 12.1.0 (Jul 6, 2026),
      can’t backfill older ones, and leaves the line out entirely when it has
      none. Mark this season’s earlier rolls by tapping an item to
      <b>Rolled</b>. Future ones import on their own.`,
  );
}

/**
 * A vault that has expired, offered for removal rather than silently ranked.
 *
 * The options in it are gone from the game — a vault is replaced wholesale at the weekly reset — so
 * there is no trade left to price and no item left to take. What it isn't is *deleted*: the paste it
 * came from is the user's, and quietly dropping the panel would leave someone who pasted a `/simc`
 * an hour ago wondering where it went. Naming the date and offering the button says which of the two
 * happened.
 *
 * The rest of that same paste — owned gear, logged rolls, loot spec — is untouched and still in use.
 * Only the weekly half of it expired, so only the weekly half is disowned here.
 */
function staleVaultHTML(st, n) {
  const when = st.at ? RESET_FMT.format(st.at) : null;
  return html`<div class="vault stale">
    <h3>Last week’s vault</h3>
    <div class="vsub">
      ${
        when
          ? html`These ${n} options were read from a <code>/simc</code> paste on
              ${when}, before the reset on ${RESET_FMT.format(st.reset)}.`
          : html`These ${n} options came from a <code>/simc</code> paste with no
              date on it, so they predate this app recording one.`
      }
      A vault is replaced at every reset, so they aren’t offered any more and
      nothing on this page is being weighed against them. Paste a fresh
      <code>/simc</code> when your next vault opens, or clear these.
    </div>
    <button class="btn tiny" data-act="clearvault">Clear vault options</button>
    <div class="note">
      Only the vault expires. The gear you own, your logged rolls and your loot
      spec came from the same paste and are still in use.
    </div>
  </div>`;
}

function renderVault(b, built) {
  const simc = simcOf(b);
  if (!simc?.vault?.length) {
    setHTML("vaultPanel", "");
    return;
  }
  const st = vaultStatus(b);
  if (st?.stale) {
    setHTML("vaultPanel", staleVaultHTML(st, simc.vault.length));
    return;
  }
  const rowByItem = {};
  built.rows.forEach((r) => {
    r.items.forEach((it) => {
      rowByItem[it.id] = r;
    });
  });
  const vc = vaultChoice(b),
    optByItem = {};
  (vc ? vc.options : []).forEach((o) => {
    optByItem[o.id] = o;
  });

  setHTML(
    "vaultPanel",
    html`<div class="vault">
      <h3>
        This week’s vault
        <button class="linky" data-act="clearvault">clear</button>
      </h3>
      <div class="vsub">
        Taking an item leaves it in your roll pool: worth 0 to you, still
        diluting your odds, and a dupe if you roll that source too. Mark what
        you’ll take to fold it into the ranking.
      </div>
      ${tradeHTML(b, vc)}
      <div class="vault-items">
        ${simc.vault.map((v) =>
          vaultOptionHTML(b, v, rowByItem[v.id], optByItem[v.id]),
        )}
      </div>
      <div class="note">
        A taken pick becomes <b>Own</b> below. If a boss’s only upgrade is also
        your vault pick, its EV collapses. Take it from the vault and roll
        somewhere else.
      </div>
    </div>`,
  );
}

/**
 * One vault choice, priced both ways. The two EVs are counterfactuals computed from the row as it
 * stands, independent of what the board currently has marked as taken — the point is to show the
 * consequence of the toggle before it's flipped, not after.
 *
 * And the option's own worth, twice: as it comes, and finished at the top of its track for the crests
 * that takes. Both matter and neither stands in for the other. A 318 copy of a ring already worn at 321
 * is worth nothing as it comes, and without the second figure the panel gave no sign it was worth
 * thousands once finished — the item simply wasn't there to see.
 */
function vaultOptionHTML(b, v, row, opt) {
  const meta = QE_DATA.items[v.id];
  const taken = b.vaultTake === v.id;
  // How much the number beside this option is claiming. A score read straight off a report row needs
  // no qualifier; one read between two rows, or refused for sitting outside them both, does.
  const note =
    opt?.at === "between"
      ? html`· estimated between the report’s ilvl ${opt.from} and ${opt.to}`
      : opt?.at === "outside"
        ? html`· your report never scored it this low`
        : "";
  let encTxt,
    couple,
    warn = false;
  if (row) {
    encTxt = row.g.name;
    const leave = priceWith(row, v.id, "want"),
      take = priceWith(row, v.id, "own");
    warn = leave.num > take.num;
    couple = html`Roll ${row.g.name}: <b>${dv(b, leave.ev)}</b> if you leave it
      · <b>${dv(b, take.ev)}</b> if you take it`;
  } else {
    const src = meta && resolve(meta.s[0][0], meta.s[0][1]);
    encTxt = src?.name || "—";
    couple = "Not in a rollable pool right now";
  }
  return html`<div class="vopt ${taken ? "taken" : ""}">
    <div>
      <div class="vname">${meta?.n || v.name}</div>
      <div class="vmeta">
        <span>${encTxt}</span><span>·</span>${
          opt?.step && html`<span>${trackTag(opt.step)}</span><span>·</span>`
        }<span>ilvl ${v.ilvl}</span>${note && html`<span>${note}</span>`}${
          warn &&
          html`<span class="warn">· also in this roll pool, dupe risk</span>`
        }
      </div>
      ${worthHTML(b, opt)}
      <div class="couple">${couple}</div>
    </div>
    <button class="btn tiny ${taken ? "primary" : ""}" data-vault="${v.id}">
      ${taken ? "Taking ✓" : "Take this"}
    </button>
  </div>`;
}

/**
 * "Worth 0 HPS as it comes — you hold one at 321 · 2,129 at Myth 6/6 for 80 Myth crests".
 *
 * The as-it-comes half is left out where the report can't place it — the note in the line above
 * already says why — and the finished half where the option is already at the top of its track or the
 * report never scored it up there. An option with neither says nothing rather than print a zero it
 * hasn't earned.
 */
function worthHTML(b, opt) {
  if (!opt) return "";
  const unit = unitOf(b),
    t = opt.top;
  const now =
    opt.scored &&
    opt.at !== "outside" &&
    html`Worth <b>${dv(b, opt.score)}</b> ${unit} as it comes${
      opt.held && opt.held >= opt.ilvl
        ? html` — you hold one at ${heldText(opt)}`
        : ""
    }`;
  const done =
    t?.at &&
    t.at !== "outside" &&
    html`<b>${dv(b, t.score)}</b> at ${trackTag(t.label)}${
      t.at === "between" ? html` (estimated)` : ""
    } for <b>${crestCostText(t)}</b>`;
  if (!now && !done) return "";
  return html`<div class="vworth">
    ${now}${now && done && html` · `}${done}
  </div>`;
}

/**
 * What finishing a vault option costs, in words: "80 Myth crests", "up to 80 Myth crests" where the
 * slot's mark is unknown and the figure is the season's assumption, "no crests" where the mark already
 * covers the climb.
 */
function crestCostText(t) {
  if (!t.crests) return "no crests";
  return `${t.mark == null ? "up to " : ""}${t.crests} ${t.kind} crests`;
}

/**
 * The copy you already hold, track first — "Hero 6/6 (321)". The track is the half that matters beside
 * a vault option: a Myth 1/6 at 318 under a Hero 6/6 at 321 is the lower number and the better item.
 *
 * Where neither source sent bonus ids and the level sits in the overlap between two tracks, both are
 * named — "Hero 6/6 or Myth 2/6 (321)" — with how to settle it on the hover, rather than one picked.
 */
function heldText(opt) {
  if (opt.heldStep) return html`${trackTag(opt.heldStep)} (${opt.held})`;
  if (opt.heldMaybe)
    return html`<span title="${UNPINNED}"
      >${join(
        opt.heldMaybe.map((l) => trackTag(l)),
        " or ",
      )} (${opt.held})</span
    >`;
  return html`${opt.held}`;
}

/** Why a held copy's track is a pair of candidates, and how to get the one it is. */
const UNPINNED =
  "Neither your report nor your /simc said which track this copy is on, and this item level " +
  "exists on both. Reload the report or paste a fresh /simc and it'll name the one.";

/**
 * The one comparison the encounter ranking can't make: a guaranteed item against a gamble.
 *
 * Both numbers are already on screen elsewhere; what's missing is that they're alternatives. Where
 * the season pays the roll token out of a vault slot they're strictly exclusive, and the wording
 * says so — otherwise this is a sanity check on whether spending a token is worth it at all.
 *
 * The recommendation compares this week's expected score, with every figure on the same footing: the
 * value of an item once finished, next to the crests finishing it takes. The roll is priced that way
 * already — a 12.1 report sims it at the top of its track — so the vault option is too, whenever its
 * finished reading changes the answer (`vaultChoice`). The crests are never converted into score. Where
 * the answer turns on them, the lead says so and both numbers are given, rather than a verdict resting
 * on an exchange rate nobody has.
 *
 * This replaced a line that credited the roll with the crests it "saves" over the vault item while
 * pricing that item unfinished. That counted the same crests twice — once by leaving the item's value
 * at the level it arrives at, and again as a bonus for the roll — and it hid the item's finished value
 * entirely, which is exactly the number someone weighing an upgrade needs.
 *
 * The one lasting effect that *is* named is the drag: taking the item leaves it in its pool for
 * good, where a roll would have removed one. That asymmetry outlives the week the trade is made in.
 */
function tradeHTML(b, vc) {
  if (!vc?.top) return "";
  const unit = unitOf(b),
    keep = vc.keep,
    roll = vc.top,
    fin = vc.rollFinish;
  // "Priced" is stricter than "scored": an option the report evaluated only above the level the
  // vault is offering has a number, and it is not a number about the item on the table.
  const priced = keep.scored && keep.at !== "outside";
  // Every option placed, each worth nothing as it comes, none worth raising finished: there is no item
  // to weigh the roll against, so none is named. Naming one handed the sentence to whichever of a tie
  // at 0 the vault happened to list first, which read as the app suggesting it.
  const none =
    priced &&
    keep.score <= 0 &&
    !vc.stretch &&
    vc.options.every((o) => o.scored && o.at !== "outside");
  const n = vc.options.length;
  const keepTxt = none
    ? html`nothing:
        ${n === 1 ? "the one option" : `all ${n} options`} in your vault
        ${n === 1 ? "is" : "are"} worth <b>0</b> ${unit} to you as
        ${n === 1 ? "it comes" : "they come"}`
    : priced
      ? html`<b>${dv(b, keep.score)}</b> ${unit} guaranteed from
        ${keep.name}${
          keep.held && keep.held >= keep.ilvl
            ? html` — you hold one at ${heldText(keep)}`
            : ""
        }`
      : keep.scored
        ? html`${keep.name}, which your report only scored from ilvl ${keep.from} up`
        : html`${keep.name}, which your report never scored`;
  const turn = turnsOn(vc);
  const lead =
    vc.verdict === "crests"
      ? html`It turns on ${turn}`
      : SEASON.tokenFromVault
        ? vc.verdict === "roll"
          ? "Take the token"
          : "Take the item"
        : vc.verdict === "roll"
          ? "The roll is worth it"
          : "Your vault beats your best roll";
  return html`<div class="trade ${vc.verdict}">
    <div class="tlead">${lead}</div>
    <div class="tbody">
      <b>${dv(b, vc.perRoll)}</b> ${unit} per roll on
      ${roll.g.name}${fin && html`, once you spend ${finText(fin)} finishing what it hands over`},
      against ${keepTxt}.
      ${priced && !none && html` Gap: <b>${dv(b, Math.abs(vc.perRoll - keep.score))}</b> ${unit}.`}
      ${
        keep.at === "between" &&
        html` That's ilvl ${keep.ilvl}, read between the report’s ${keep.from}
        and ${keep.to}.`
      }
      ${roll.cost !== 1 && html` That roll costs ${roll.cost} tokens.`}
      ${tokenWeeksHTML(vc)}
    </div>
    ${finishedHTML(b, vc, unit, turn)}
    ${vc.drag && dragHTML(b, vc.drag, vc.item, unit)}
  </div>`;
}

/** "80 Myth crests", "up to 80 Myth crests" or "40–80 Myth crests" for the roll's own climb. */
function finText(fin) {
  const n = fin.min === fin.max ? `${fin.max}` : `${fin.min}–${fin.max}`;
  return `${fin.known ? "" : "up to "}${n} ${fin.kind} crests`;
}

/**
 * What the trade turns on where the best answer costs crests the free one doesn't — "80 Myth
 * crests" — or null where the best answer is also the free one and crests settle nothing. The lead
 * of a "crests" verdict and the finished line share it, so they can't name different amounts.
 */
function turnsOn(vc) {
  if (!vc.best || !vc.free || vc.best === vc.free) return null;
  const costly = vc.best.crests >= vc.free.crests ? vc.best : vc.free;
  const kind =
    costly.kind === "roll" ? vc.rollFinish?.kind : costly.o?.top?.kind;
  return `${Math.abs(vc.best.crests - vc.free.crests)} ${kind || ""} crests`;
}

/**
 * The best vault option finished, where that reading changes what the banner is weighing.
 *
 * It says what the item is worth at the top of its track, what that climb costs in this slot (and
 * whether the slot's mark was read or assumed), and where that leaves it against what you'd take with
 * the crests left out — a roll, or another item as it comes. Ahead of that is a trade the reader has
 * to price themselves; behind it settles the question. Same footnote shape as the drag line under it.
 */
function finishedHTML(b, vc, unit, turn) {
  const s = vc.stretch;
  if (!s) return "";
  const t = s.top,
    fin = vc.rollFinish,
    vs = vc.free;
  const slot = t.slot != null ? WATERMARK_NAME[t.slot] : "slot";
  // Why the figure is what it is, which is the part a reader checking it against "five steps at 20"
  // needs: how much of the climb their own mark has already paid for, or that it's assumed.
  const why =
    t.mark == null
      ? html` — the most it can cost, assuming that slot is capped on the
          track below`
      : t.covered >= t.steps
        ? html` — your ${slot} watermark (${t.mark}) already covers the whole
            climb`
        : t.covered
          ? html` — your ${slot} watermark (${t.mark}) already covers
              ${t.covered === 1 ? "the first" : `the first ${t.covered}`} of its
              ${t.steps} steps`
          : t.clamped
            ? html` — your ${slot} watermark is only ${t.mark}, so that assumes
                you cap the slot on the track below first`
            : "";
  // Only where this item's crests are what the trade turns on; a roll that needs crests of its own
  // is the lead's business, not this line's.
  const price =
    turn && vc.best?.finished && vc.best.o === s
      ? html` — so it comes down to what ${turn} are worth to you, which is a
          rate no report gives.`
      : html`.`;
  let cmp;
  // Measured against what you'd take with the crests left out: a roll, or an item as it comes. Where
  // that is this very item finished — its slot's mark covers the climb — the roll is the comparison.
  if (!vs || vs.kind === "roll" || vs.finished) {
    const gap = t.score - vc.perRoll;
    const roll = fin
      ? html`, which needs ${finText(fin)} of its own`
      : html`, which arrives finished`;
    cmp =
      gap > 0
        ? html`That's <b>${dv(b, gap)}</b> ${unit} more than a roll on
            ${vc.top.g.name}${roll}${price}`
        : html`Still <b>${dv(b, -gap)}</b> ${unit} short of a roll on
            ${vc.top.g.name}${roll}.`;
  } else
    cmp = html`That's <b>${dv(b, t.score - vs.value)}</b> ${unit} more than
      taking ${vs.o === s ? "it" : vs.o.name} as it comes${price}`;
  return html`<div class="tfin">
    Finished at ${trackTag(t.label)}, <b>${s.name}</b> is worth
    <b>${dv(b, t.score)}</b>
    ${unit}, for <b>${crestCostText(t)}</b>${why}.${
      t.have != null &&
      html` You had ${t.have} ${t.kind} crests when you pasted your
      <code>/simc</code>.`
    }
    ${cmp}
  </div>`;
}

/**
 * The one-line version of the token window, for the trade banner. "" when there is no trade.
 *
 * Where the season is dated, this says which week it is instead of the rule — the banner is a
 * decision being made right now, and "from week 8" leaves the reader to work out whether that's them.
 * The rule stays as the fallback for a season whose calendar isn't out yet.
 *
 * In a week whose token is also handed out, it names where that one goes. The banner's roll figure is
 * then the *second* roll, and without the encounter it's measured after, it reads as the best one.
 *
 * @param {NonNullable<ReturnType<typeof vaultChoice>>} vc
 */
function tokenWeeksHTML(vc) {
  const win = tokenVaultWindow(SEASON);
  if (!win) return "";
  const w = vc.weekly && tokenWeekNow(SEASON);
  if (w)
    return html` Week ${w.week}: the token you're handed weekly goes on
      ${vc.weekly.g.name}, so the vault's buys
      ${vc.top === vc.weekly ? "a second run there" : "your next-best roll"} —
      it or the item.`;
  const now = weekNowHTML(SEASON);
  if (now) return now;
  return html` From week ${win.from} the token <em>is</em> a vault slot, so it’s
    one choice, not two.
    ${win.weekly && html`From week ${win.weekly} you’re handed one weekly too, which makes the vault’s a second roll.`}`;
}

function dragHTML(b, d, item, unit) {
  return html`<div class="tdrag">
    And it lasts: taking ${item.name} leaves it in ${d.name}’s pool as dead
    weight that still counts, so every later roll
    ${d.isTop ? "on the encounter above" : "there"} is worth
    <b>${dv(b, d.amount)}</b> ${unit} less. Rolling would have removed it.
  </div>`;
}

function renderVerdict(built, b) {
  const best = built.rows.find((r) => r.ev > 0);
  if (!best) {
    $("verdict").className = "verdict empty";
    setHTML(
      "verdict",
      html`<div>
        <div class="label">Next roll</div>
        <div class="target">
          No upgrades left in any pool, so hold your token.
        </div>
      </div>`,
    );
    return;
  }
  const next = built.rows.find((r) => r.ev > 0 && r.g.key !== best.g.key);
  const top = upgradesOf(best)
    .slice(0, 2)
    .map((i) => html`${i.name}${i.vr ? " ✦" : ""} (${dv(b, i.score)})`);
  const dl = best.g.type === "raid" ? diffLabel(b, built.selDiff) : "M+";
  $("verdict").className = "verdict";
  setHTML(
    "verdict",
    html`<div>
        <div class="label">Spend your next roll on</div>
        <div class="target">
          ${best.g.name}<span
            class="type-tag ${best.g.type}"
            style="margin-left:9px;vertical-align:middle"
            >${best.g.type} · ${dl}</span
          >
        </div>
        <div class="why">
          ${
            top.length
              ? html`carried by ${join(top, ", ")}`
              : html`${dv(b, best.num)} ${unitOf(b)} in the pool`
          }
          · ${best.remaining} in pool ·
          ${next ? html`${dv(b, best.ev - next.ev)} ahead of ${next.g.name}` : "your only live source"}
        </div>
      </div>
      <div class="big">
        <div class="ev tnum">${dv(b, best.ev)}</div>
        <div class="ev-unit">${unitOf(b)} / token</div>
      </div>`,
  );
}

/** "3 upgrades" — the count that says whether a pool is worth opening. */
function upgradeCount(n) {
  return n ? ` · ${n} upgrade${n > 1 ? "s" : ""}` : "";
}

function cardHTML(b, r, i) {
  const g = r.g,
    depleted = r.remaining <= 0;
  const cls =
    "card" +
    (i === 0 && r.ev > 0 ? " rank-1" : "") +
    (b._open === g.key ? " open" : "") +
    (depleted ? " depleted" : "");
  const math =
    r.remaining > 0
      ? dv(b, r.num) +
        " / " +
        r.remaining +
        (r.cost !== 1 ? ` / ${r.cost}` : "")
      : "pool empty";
  const sub =
    (g.type === "raid" ? g.instName : "M+ dungeon") + upgradeCount(r.nWant);
  // Where a roll pays out. Worth saying per encounter rather than once: this is the season where a
  // Mythic boss and a dungeon cost the same single token and pay five upgrade steps apart.
  // Both chips open the reward pane: they're the two claims on a card that come from the season's
  // rules rather than from the report, and "pays Myth 6/6" is only meaningful to someone who
  // already knows the tracks. Buttons, so they're reachable without a pointer.
  //
  // At its own tier an end-of-raid boss's badge already names what the roll pays — Venomcursed 9/6
  // is both — so there the chip would only say it twice.
  const atTier = g.special && specialAtTier(r);
  const pays =
    r.reward?.label &&
    !atTier &&
    html`<button
      class="pays"
      data-act="rewards"
      title="Paid out as if the item came from your Great Vault — see the reward table"
    >
      pays ${r.reward.label}
    </button>`;
  const sp = SEASON.special;
  const special =
    g.special &&
    sp &&
    html`<button
      class="special"
      data-act="rewards"
      title="${atTier ? sp.note : sp.heroicNote || sp.note}"
    >
      ${atTier ? sp.badge : sp.badgeAlt || sp.badge}
    </button>`;

  // The difficulty a click on one of its items files the mark under (`markKey`); a dungeon has none.
  return html`<div
    class="${cls}"
    data-key="${g.key}"
    data-diff="${g.type === "raid" ? r.diff || "" : ""}"
  >
    <div class="card-head" data-act="toggle">
      <div class="rank tnum">${r.ev > 0 ? i + 1 : "–"}</div>
      <div class="name-cell">
        <div class="name">
          <span class="txt">${g.name}</span
          ><span class="type-tag ${g.type}">${g.type}</span>${special}${pays}
        </div>
        <div class="meta">
          ${r.remaining} in pool · ${sub}${crestMeta(b, r)}
        </div>
      </div>
      <div class="ev-cell">
        <div class="ev tnum">${dv(b, r.ev)}</div>
        <div class="math">${math}</div>
      </div>
      <div class="chev">▸</div>
    </div>
    <div class="card-body">
      <div class="cfg-row">
        <div class="field">
          <label>Token cost</label>
          <input
            class="num-in tnum"
            data-act="cost"
            type="number"
            min="1"
            value="${r.cost}"
          />
        </div>
        <span
          >Σ ${dv(b, r.num)} want · ${r.remaining} in
          pool${r.cost !== 1 ? ` · ÷${r.cost} tokens` : ""}</span
        >
      </div>
      ${specialNote(r)} ${promoNote(b, r)} ${crestNote(b, r)} ${itemsHTML(b, r)}
    </div>
  </div>`;
}

/**
 * Say what the scores below are the value of, which is a different sentence per report format.
 *
 * A Droptimizer — and any QE report from before 12.1 — sims each drop at the item level it drops
 * at, so where the season promotes the reward every score in the pool is a floor. It biases
 * *between* encounters too: the same token buys a Mythic boss's fully-upgraded item or a dungeon's
 * first step, and nothing in the EV maths knows that. Correcting those scores would mean re-simming
 * at the promoted item level, which is the report's job, not ours; naming the bias is what we can
 * honestly do here.
 *
 * A 12.1 QE report *is* that re-sim, so the note has the opposite job — the numbers are the payout
 * already, taken to the top of its track, and the reader should know that's the assumption rather
 * than discover it by wondering why a Heroic boss scores like a Mythic one. See `rollScored`.
 *
 * "A floor" is a claim about two numbers, so it is checked rather than assumed. A Droptimizer run
 * with an upgrade level set — Raidbots will happily sim every Heroic drop at Hero 6/6 — sims *above*
 * what a Heroic roll pays, and telling that reader their scores run low would be the wrong warning
 * in the wrong direction. Where the levels straddle the payout, no direction is claimed at all, and
 * where they meet it — the end-of-raid tier, whose roll pays exactly the drop — there is no gap to
 * warn about.
 */
function promoNote(b, r) {
  if (!r.reward?.label) return "";
  if (rollScored(b))
    return html`<div class="swap-note">
      A roll here pays out at <b>${r.reward.label}</b>${
        r.reward.ilvl ? html` — ilvl ${r.reward.ilvl} —` : html`,`
      } and the scores below are your QE report's
      <b>Upgraded Bonus Rolls</b> figures${
        r.reward.asDropped
          ? html`. Here that is the drop itself: the boss drops these at ilvl
              ${r.reward.ilvl} already finished, so a roll is a second shot at
              the drop rather than an upgrade of it.`
          : html`: that payout taken to the top of its track with crests
              spent${r.scoreIlvl ? html`, ilvl ${r.scoreIlvl}` : ""}. Not the
              drop, which is lower.`
      }${
        r.scoreIlvl && r.reward.ilvl && r.scoreIlvl !== r.reward.ilvl
          ? html` Each row below shows both — what the roll hands over, then the
            item level its score is for, which is the same item after the crests.
            A Raidbots Droptimizer sims the drop instead, so its numbers for
            these will be lower.`
          : ""
      }
    </div>`;
  const simmed = r.items
    .filter((i) => i.score > 0 && i.scoreLvl)
    .map((i) => i.scoreLvl);
  const pays = r.reward.ilvl;
  const lead = html`A roll here pays out at <b>${r.reward.label}</b>`;
  // With nothing scored there are no levels to check, and a payout the season records as the drop
  // itself is the one case that can still be answered: a report that sims the drop simmed it.
  if (
    pays != null &&
    (simmed.length ? simmed.every((l) => l === pays) : r.reward.asDropped)
  )
    return html`<div class="swap-note">
      ${lead} — ilvl ${pays} — the item level your report simmed each drop at,
      so the scores below are what a roll here hands you.
    </div>`;
  if (!simmed.length || pays == null)
    return html`<div class="swap-note">
      ${lead}, which is not the item level your report simmed each drop at.
    </div>`;
  if (pays >= Math.max(...simmed))
    return html`<div class="swap-note">
      ${lead} — ilvl ${pays} — above the ilvl your report simmed each drop at
      (${Math.max(...simmed)} at the top). So the scores below are a floor, and
      they understate this encounter against one that pays a lower track.
    </div>`;
  if (pays < Math.min(...simmed))
    return html`<div class="swap-note">
      ${lead} — ilvl ${pays} — while your report simmed these at ilvl
      ${Math.min(...simmed)} and up. So the scores below run a little high for
      what a roll would actually hand you.
    </div>`;
  return html`<div class="swap-note">
    ${lead} — ilvl ${pays} — which some of the items below were simmed above and
    some below. The scores aren't the payout's either way.
  </div>`;
}

/**
 * Crests a roll here saves, in the card's one-line summary. Uniform per roll, so it needs no
 * qualifier there — but it does need the verb. "≈80 Myth crests" alone reads as crests the roll
 * *pays out*, which the game never does; what a roll does is hand the item over already upgraded,
 * so the crests are ones you never spend. That distinction is the whole of the figure's meaning.
 *
 * Only a handful of encounters carry a non-zero figure, and where it lands it's the one thing on a
 * collapsed card the EV can't say — so it gets a gold rule and ink lettering rather than a third
 * faint clause after the dot. Gold rule, not gold text: see "struck, not painted" in styles.css.
 *
 * Three shapes, because the figure is a computed one and how much is known about it varies. With a
 * linked `/simc` whose slots all agree it's a plain number; where they disagree it's a range, since a
 * roll lands in one slot and which one isn't knowable; with nothing linked it's the season's baseline
 * figure, hedged with "up to" because that baseline is an assumption about the character's gear
 * rather than a bound on it. See `crestSavingRange`, and `Reward.crestFreeTo` for the baseline.
 *
 * The slots are this pool's, not the whole character's: a boss whose one live item is a pair of legs
 * saves what your legs slot saves, and nothing your capped helm says bears on it.
 *
 * Guarded with an `if` rather than `c && html\`…\``: most payouts save *zero* crests, and zero is a
 * number the tag would faithfully render as "0". The `&&` shorthand is only safe where the left
 * side is a boolean or an object.
 */
function crestMeta(b, r) {
  const c = r.reward?.crests;
  if (!c) return "";
  const kind = r.reward.crestKind || "";
  const rng = crestSavingRange(b, r.reward, r.slots);
  const figure = !rng
    ? html`up to ${c} ${kind} crests`
    : rng.flat
      ? html`${rng.max} ${kind} crests`
      : html`${rng.min}–${rng.max} ${kind} crests`;
  return html`<span
    class="crest-save ${rng?.flat && !rng.assumed ? "sure" : ""}"
    >saves <b>${figure}</b></span
  >`;
}

/**
 * What a roll here is worth in crests, kept in crests.
 *
 * This is the half of a roll's value the score can't carry, and the reason it's quoted in its own
 * currency is that converting it would need a crests-to-score rate that depends on which item you'd
 * have spent them on — which is exactly the opportunity cost no report computes.
 *
 * Written as a saving throughout, because that is literally what it is: no roll hands you crests.
 * It hands you an item at the top of its track, and the crests that would have taken it there are
 * crests you keep. Phrasing it as a yield invites the reader to look for a currency drop that isn't
 * coming, and to double-count it against the crests they're already earning that week.
 *
 * The figure doesn't vary within a pool, and that is the useful part. An item handed over already
 * upgraded saves the crests you'd have spent getting it there; one you'd never wear still unlocks
 * that slot, so the item you *do* wear upgrades free. Filler and upgrade save the same crests.
 * So it can never reorder items inside an encounter — only encounters against each other, which is
 * precisely where a season that charges one token for both a Mythic boss and a dungeon needs it.
 *
 * What it *does* vary with is the slot the roll lands in, and this is the one note with room to say
 * so. Each step of the climb is free where the slot's high watermark already covers it, so the figure
 * falls as a slot climbs — and because Midnight's tracks overlap by two steps, a slot merely capped on
 * the *Hero* track already has its first Myth step covered. That overlap is why the quoted baseline is
 * 80 rather than the 100 a naive five-step count gives; `crestSavingAt` carries the arithmetic.
 *
 * Where a `/simc` is linked none of that has to be assumed: the marks give a real figure per slot, and
 * the note quotes it over the slots this pool can land in. Where those disagree it's a range, and the
 * note says why rather than pick one.
 */
function crestNote(b, r) {
  const c = r.reward?.crests;
  if (!c) return "";
  const kind = r.reward.crestKind || "";
  const step = crestTopOf(r.reward) || html`the top of its track`;
  const rng = crestSavingRange(b, r.reward, r.slots);
  const lead = !rng
    ? html`up to ${c} ${kind} crests`
    : rng.flat
      ? html`${rng.max} ${kind} crests`
      : html`${rng.min}–${rng.max} ${kind} crests`;
  return html`<div class="swap-note crest-note">
    Rolling here <b>saves you ${lead}</b> — what you'd otherwise spend taking a
    slot to ${step}, and you save it whatever the roll hands you. An item you
    want arrives already upgraded; one you don’t still unlocks that slot, so the
    piece you actually wear upgrades free. Same for every item here, so it can’t
    change <em>which</em> item you want, only whether this encounter beats
    another. ${crestCheckHTML(r.reward, kind, step, rng, r.slots)}
    <span class="crest-caveat"
      >Not in the EV above either: folding it in needs a crests-to-${unitOf(b)}
      rate that depends on what you’d have spent them on, which no report
      gives.</span
    >
  </div>`;
}

/**
 * Where a payout's crests would have taken a slot: the top of the track they're spent on, "Myth 6/6".
 * The payout's own label for every roll but one — the end-of-raid tier pays Venomcursed 9/6, past
 * the top of that track, and no crest takes a slot there.
 *
 * @param {import("./season.js").Reward} reward
 */
function crestTopOf(reward) {
  const n = reward.crestSteps?.length;
  return n && reward.crestKind ? `${reward.crestKind} ${n}/${n}` : reward.label;
}

/**
 * Where the figure above it came from — the ceiling, or your actual gear.
 *
 * Three states. Nothing linked, so the maximum stands and the note says what reaching it takes.
 * Linked and unanimous, so it's simply the number. Linked and mixed, so it's a range, with the reason
 * it can't be narrowed further stated rather than left as vagueness.
 *
 * A slot the app can't match to a watermark — a one-handed weapon, so far; see `WATERMARK_SLOT` — is
 * priced at the assumption, and the note owns up to it rather than call the whole figure computed.
 *
 * The first case names the overlap and the play it implies, because that is the one sentence making
 * the figure re-derivable: without it a reader comparing against a guide can't tell whether the two
 * disagree or are answering different questions. It says *do this* rather than *this is assumed* —
 * capping the slot's lower track is a thing the reader controls, and cheaply.
 */
function crestCheckHTML(reward, kind, step, rng, slots) {
  const mark = reward.crestFreeTo;
  if (!rng)
    return html`<span class="crest-caveat"
      >That's the most it can save, and it assumes you take a lower-difficulty
      item in that slot to
      ${mark == null ? html`the step below this track` : html`ilvl ${mark}`}
      first — cheap crests off M+, and the tracks' two-step overlap makes it the
      second ${kind} step, so the first ${kind} step costs you no ${kind} crests
      at all. Don't spend ${kind} crests there. A slot already further up
      ${kind} saves less than this, down to nothing at ${step}. Paste your
      <code>/simc</code> and it's computed instead of assumed.</span
    >`;
  const only = slots?.length === 1 && slots[0] != null;
  const where = only
    ? `your ${WATERMARK_NAME[slots[0]]} slot, the only one this pool can land in,`
    : rng.slots === 1
      ? "the one slot this pool can land in"
      : `the ${rng.slots} slots this pool can land in`;
  const guess =
    rng.assumed > 0 &&
    html` ${rng.assumed === 1 ? "One of those is" : `${rng.assumed} of those are`}
    a slot the app can’t match to your marks yet (one-handed weapons, so far),
    taken at the most it can save.`;
  if (rng.flat)
    return html`<span class="crest-caveat ${rng.assumed ? "" : "checked"}"
      >Computed from your <code>/simc</code>${rng.assumed ? "" : ", not assumed"}:
      ${rng.slots === 1 ? where : `every one of ${where}`} works out at
      ${rng.max}, so that's what this saves.${guess}</span
    >`;
  return html`<span class="crest-caveat"
    >Computed from your <code>/simc</code>: across ${where} this works out
    between <b>${rng.min} and ${rng.max}</b>, depending which one the roll lands
    in — the further a slot has already climbed, the less is left to save.${guess}</span
  >`;
}

/** The end-of-raid encounters worth banking a token for, called out where the ranking can't see it. */
/**
 * Is this card being priced at the difficulty the season's end-of-raid rewards actually come from?
 *
 * The badge quotes an item level, and an item level is a claim about *this* roll. These bosses carry
 * their tier only where the season gives them a payout of their own (`Special.rollReward`), which
 * is Mythic: the same encounter on Heroic pays Myth 1/6 like every other Heroic boss, five upgrade
 * steps below the badge. What survives the difficulty change is the cantrips, and that is what the
 * alternate badge names — the encounter stays worth singling out, for a reason the card can state
 * truthfully.
 *
 * @param {import("./types.js").Row} r
 */
function specialAtTier(r) {
  return r.g.type === "raid" && !!SEASON.special?.rollReward?.[String(r.diff)];
}

/**
 * The end-of-raid note, led by whichever of its two claims applies to the difficulty on screen.
 *
 * Both are always true and both stay on the card — one says bank a token for the Mythic kill, the
 * other says spend it here on Heroic most weeks — but the one the reader can act on today is the one
 * that matches what they're being ranked at. Leading a Heroic card with an ilvl 344 sentence reads
 * as a description of the roll it's attached to, which it isn't.
 */
function specialNote(r) {
  const sp = SEASON.special;
  if (!r.g.special || !sp) return "";
  const bank = html`${sp.note} The EV above prices <em>this week</em> only. It
  can’t weigh a token banked for kill week against one spent now.`;
  const atTier = specialAtTier(r) || !sp.heroicNote;
  return html`<div class="swap-note special-note">
    <b>${atTier ? sp.badge : sp.badgeAlt || sp.badge}.</b>
    ${atTier ? bank : sp.heroicNote}
    ${
      sp.heroicNote &&
      html`<span class="special-alt">${atTier ? sp.heroicNote : bank}</span>`
    }
  </div>`;
}

/**
 * A pool in three tiers, all of them on screen: the upgrades you're rolling for, the filler that
 * has no value but still dilutes the odds, and what this loot spec can't be handed at all. Only the
 * last is inert — the filler is the half of the pool you most need to *correct*, since marking one
 * Rolled is what takes it out of the denominator.
 */
function itemsHTML(b, r) {
  const showBlocked = active()._showBlockedKey === r.g.key;
  const canGet = r.items.filter((i) => i.elig !== false),
    blocked = r.items.filter((i) => i.elig === false);
  const upgrades = canGet.filter((i) => i.score > 0),
    filler = canGet.filter((i) => i.score <= 0);
  const group = (label, n) =>
    html`<div class="item-group">${label} <span class="n">${n}</span></div>`;

  return html`<div class="items">
      ${upgrades.map((it) => itemRow(b, r, it))}
      ${
        filler.length > 0 &&
        html` ${group(upgrades.length ? "No upgrade, still dilutes the pool" : "Nothing here is an upgrade", filler.length)}
        ${filler.map((it) => itemRow(b, r, it))}`
      }
      ${
        /* The blocked tier is reference, not work: it's out of the pool and can't be changed from here,
          so it folds away. What it's *for* is the alt-spec lines below, which read from it. */
        blocked.length > 0 &&
        html` <div class="item-group tap" data-act="showblocked">
            ${showBlocked ? "Hide" : "Show"}
            ${
              /* Two different "no" here. Nearly always it's loot spec, which is what the alt-spec
                 lines below are about; occasionally it's an item that is nobody's loot, and calling
                 that a loot-spec problem would send the reader looking for a spec that fixes it. */
              blocked.every((i) => (i.specs || []).length === 0 && !i.swap)
                ? "what a roll can’t hand you"
                : "what this loot spec can’t get"
            }
            <span class="n">${blocked.length}</span>
          </div>
          ${showBlocked && blocked.map((it) => itemRow(b, r, it))}`
      }
    </div>
    ${altNotes(b, r)}`;
}

/**
 * What another loot spec would do to this pool. Only better-EV options appear, each named by what
 * it sheds and what it costs — the whole point of switching is usually the dodge, not the gain.
 */
function altNotes(b, r) {
  return r.alts.slice(0, 2).map((a) => {
    const delta = a.remaining - r.remaining;
    const parts = [
      html`<b>Loot as ${specInfo(a.spec).n}:</b> EV ${dv(b, a.ev)} vs
        ${dv(b, r.ev)} · ${a.remaining} in
        pool${delta ? ` (${delta > 0 ? "+" : ""}${delta})` : ""}`,
    ];
    if (a.dodges.length) parts.push(html`Dodges ${listOf(a.dodges)}`);
    if (a.gains.length) parts.push(html`Adds ${listOf(a.gains)}`);
    if (a.loses.length) parts.push(html`<b>Gives up ${listOf(a.loses)}</b>`);
    return html`<div class="swap-note">${join(parts, " · ")}</div>`;
  });
}

/** "A, B and 3 more" — item names for a one-line summary. */
function listOf(names) {
  const head = join(names.slice(0, 2), ", ");
  return names.length > 2 ? html`${head} and ${names.length - 2} more` : head;
}

/** What a roll here actually hands over, per item: the promoted payout, or the drop where it isn't. */
function payoutIlvlOf(it) {
  return it.rollIlvl || it.lvl || 0;
}

/**
 * The item level to show on a row, and to build the Wowhead card from.
 *
 * It has to be the level the *score* beside it was simmed at, because those two numbers are read as
 * one sentence — "this item, at this level, is worth this much" — and Wowhead rolls an item's stats
 * from the level we hand it. A 12.1 QE report scores the bonus roll as its "Upgraded Bonus Rolls"
 * panel does, the payout taken to the top of its track, so a Heroic boss's +11,053 belongs to ilvl
 * 334 and printing the payout's 318 next to it describes an item nobody is being offered.
 *
 * The row's figure rather than the item's own, so the fillers the report never evaluated sit at the
 * same level as everything above them; a pool listing two item levels for one payout reads as a
 * difference between the items, which it isn't. Where the report sims the drop instead — a
 * Droptimizer, or any QE report from before 12.1 — nothing has been taken to the top of a track and
 * the payout is still the honest number; see `promoNote` for what the scores mean there.
 */
function shownIlvl(b, r, it) {
  if (rollScored(b) && r.scoreIlvl) return r.scoreIlvl;
  return payoutIlvlOf(it);
}

/**
 * The item level, with what it is on the hover — three states, because up to three levels are in
 * play at once: what the boss drops, what a roll hands over, and what the score was simmed at.
 */
function ilvlCell(b, r, it) {
  const lvl = shownIlvl(b, r, it),
    pays = payoutIlvlOf(it);
  if (!lvl) return "";
  if (pays && lvl !== pays) {
    const step = r.reward?.label ? ` (${r.reward.label})` : "";
    // Both, because both are real and neither is the other's footnote: the game hands you `pays`,
    // and the score in the next cell is worth `lvl`. Hiding the payout on a hover would make the
    // row claim the roll pays a fully-upgraded item, which is the mirror of the bug this fixes —
    // and a hover is not something a phone has.
    return html`<span
      class="promoted"
      title="A roll here hands it over at ilvl ${pays}${step}; the score beside it is that item taken to the top of its track with crests spent, ilvl ${lvl} — your report's Upgraded Bonus Rolls value."
      ><span class="from">${pays}</span
      ><span class="to" aria-hidden="true">→</span>${lvl}</span
    >`;
  }
  if (it.lvl && lvl !== it.lvl) {
    const scored =
      it.scoreLvl && it.scoreLvl !== lvl
        ? `, and your report scored it at ilvl ${it.scoreLvl}`
        : "";
    return html`<span
      class="promoted"
      title="Drops at ilvl ${it.lvl}, a bonus roll pays out at ilvl ${lvl}${scored}"
      >${lvl}</span
    >`;
  }
  return String(lvl);
}

/**
 * How the badge names the payout it is judging a copy you hold against.
 *
 * Up to two levels are in play: what the roll hands over, and where that copy tops out once its own
 * track is paid for. The second is what decides the dupe (`rollTopFor`), so it has to be in the
 * sentence — a badge that quotes only the 318 while calling a 321 copy an upgrade is explaining a
 * decision the reader can't check against the number in front of them.
 */
function payoutPhrase(it) {
  return it.rollIlvl && it.rollTopIlvl !== it.rollIlvl
    ? `hands it over at ilvl ${it.rollIlvl} and tops out at ilvl ${it.rollTopIlvl} once its track is paid for`
    : `pays out at ilvl ${it.rollTopIlvl}`;
}

/**
 * "have 678" on a copy you already hold, gold-ruled when rolling it again would only duplicate it.
 *
 * The number is printed in its track's colour where the copy's bonus ids said which track, the way a
 * character sheet prints it — so a Hero 6/6 you wear reads differently at a glance from the Myth
 * payout the card is about, even where its item level is the higher of the two. The hover spells the
 * track out, since a colour alone isn't something everyone can read.
 */
function haveBadge(it) {
  if (it.ownedIlvl == null) return "";
  const step = it.ownedStep || it.ownedMaybe?.join(" or ");
  const at = `ilvl ${it.ownedIlvl}${step ? ` (${step})` : ""}`;
  const why = it.dupe
    ? `You already have this at ${at}${
        it.rollTopIlvl
          ? `; a roll here ${payoutPhrase(it)}, so it would just dupe it`
          : ", so a roll here would just dupe it"
      }`
    : it.rollTopIlvl
      ? `You have this at ${at}; a roll here ${payoutPhrase(it)}, a real upgrade`
      : `You have this at ${at}, but a roll here pays out on a higher track, so probably still an upgrade`;
  return html`<span class="have ${it.dupe ? "dupe" : ""}" title="${why}"
    >have ${trackTag(it.ownedStep, it.ownedIlvl)}</span
  >`;
}

function itemRow(b, r, it) {
  const lvl = shownIlvl(b, r, it);
  if (it.elig === false) {
    return html`<div class="item blocked" data-id="${it.id}">
      <span
        class="state-btn blocked"
        title="Your loot spec can't be awarded this"
        >Can't</span
      >
      <div class="iname">
        ${iconHTML(it.id, lvl)}${nameHTML(it.id, it.name, it.q, lvl)}<span
          class="why"
          >${it.why || "not for this spec"}</span
        >
      </div>
      <div class="ilvl">${ilvlCell(b, r, it)}</div>
      <div class="iscore tnum">—</div>
    </div>`;
  }
  const st = it.state || "want";
  const label = st === "want" ? "Want" : st === "own" ? "Own" : "Rolled";
  return html`<div
    class="item st-${st}${it.score <= 0 ? " zero" : ""}"
    data-id="${it.id}"
  >
    <button
      class="state-btn ${st}"
      data-act="cycle"
      title="Want → Own → Rolled"
    >
      ${label}
    </button>
    <div class="iname">
      ${iconHTML(it.id, lvl)}${nameHTML(it.id, it.name, it.q, lvl)}${
        /* A tier token is not the thing you wear, and its own name says nothing about what it is
           worth. The score on this row is the piece's, so the row has to name the piece. */
        it.givesName &&
        html`<span class="gives"
          ><span
            class="gives-to"
            title="Trade the token for this — the score is its value"
            >→</span
          >${linkHTML(it.givesId, it.givesName, lvl, "gives-link")}</span
        >`
      }${
        it.vr && html`<span class="vr">very rare</span>`
      }${exclusive(it)}${haveBadge(it)}
    </div>
    <div class="ilvl">${ilvlCell(b, r, it)}</div>
    <div class="iscore tnum">${it.score > 0 ? `+${dv(b, it.score)}` : "—"}</div>
  </div>`;
}

/**
 * Badge an item that not every spec of the class can be awarded. On something you want that's a
 * reason not to switch; on filler it's the thing another spec would dodge for you.
 */
function exclusive(it) {
  const specs = it.specs || [];
  if (!specs.length || specs.length >= classSpecs(specs[0]).length) return "";
  const names = specs.map((s) => specInfo(s).n).join(" / ");
  return html`<span class="only" title="Only ${names} can loot this"
    >${names} only</span
  >`;
}
