import { renderClient } from "@openbelt/client/inline"
import installSource from "@openbelt/client/install.browser.js" with { type: "text" }

/** Shared walkthrough stepper styles (drawn iPhone Safari guide, progress dots and desktop icon steps). */
export const INSTALL_GUIDE_CSS = `
    .install-progress { color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); white-space: nowrap; }
    .install-instruction { margin-top: 20px; min-height: 64px; }
    .install-instruction strong { display: block; font-weight: 600; }
    .install-instruction p { margin: 5px 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
    .install-stage { display: grid; place-items: center; height: 330px; overflow: hidden; border-radius: var(--openbelt-radius-lg); clip-path: var(--openbelt-squircle-lg); background: var(--openbelt-color-subtle); }
    .install-phone { --ios-bar: #1c1c1e; --ios-pill: #3a3a3cee; --ios-menu: #2c2c2ef2; --ios-menu-ink: #f5f5f5; --ios-menu-line: #ffffff1f; --ios-sheet: #3a3a3c; --ios-dark: #1c1c1e; --ios-field: #2c2c2e; --ios-key: #48484b; --ios-blue: #0a84ff; --ios-green: #30d158; --ios-gray: #8e8e93; position: relative; width: 238px; height: 322px; margin-top: 16px; overflow: hidden; border: 1px solid var(--openbelt-color-border-strong); border-bottom: 0; border-radius: 28px 28px 0 0; background: var(--openbelt-color-surface); color: var(--openbelt-color-primary); box-shadow: 0 8px 24px #00000014; font: 10px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; }
    :root[data-theme="light"] .install-phone { --ios-bar: #f5f5f3; --ios-pill: #ffffffed; --ios-menu: #f9f9f7ee; --ios-menu-ink: #252623; --ios-menu-line: #dddddd; --ios-sheet: #494a49; }
    @media (prefers-color-scheme: light) { :root[data-theme="system"] .install-phone { --ios-bar: #f5f5f3; --ios-pill: #ffffffed; --ios-menu: #f9f9f7ee; --ios-menu-ink: #252623; --ios-menu-line: #dddddd; --ios-sheet: #494a49; } }
    .install-phone svg { width: 14px; height: 14px; flex: none; }
    .guide-status { display: flex; align-items: center; justify-content: space-between; height: 28px; padding: 0 15px; font-size: 8px; }
    .guide-island { width: 70px; height: 12px; border-radius: 20px; background: #111; }
    .guide-page { padding: 8px 12px; }
    .guide-brand { display: flex; align-items: center; height: 22px; margin: 6px 0 14px; color: var(--openbelt-color-primary); }
    .guide-brand svg { width: auto; height: 17px; }
    .guide-tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px 10px; }
    .guide-tiles div { text-align: center; font-size: 7px; color: var(--openbelt-color-muted); }
    .guide-tiles i { display: block; aspect-ratio: 1; margin-bottom: 4px; border: 1px solid var(--openbelt-color-border); border-radius: var(--openbelt-tile-radius); background: var(--openbelt-color-neutral); }
    .guide-toolbar { position: absolute; bottom: 0; left: 0; right: 0; display: flex; align-items: center; gap: 6px; padding: 10px 7px; background: linear-gradient(transparent, var(--ios-bar) 30%); }
    .guide-toolbar > span { display: grid; place-items: center; height: 28px; border-radius: 20px; background: var(--ios-pill); color: var(--ios-menu-ink); box-shadow: 0 1px 5px #0000000a; }
    .guide-toolbar > span:first-child { width: 28px; font-size: 22px; color: var(--ios-gray); }
    .guide-toolbar > .guide-host { display: block; flex: 1; min-width: 0; padding: 0 8px; font-size: 9px; line-height: 28px; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .guide-menu-button { position: relative; width: 29px; letter-spacing: 1px; }
    .guide-safari-menu { position: absolute; right: 7px; bottom: 48px; width: 156px; padding: 6px; border-radius: 20px; background: var(--ios-menu); color: var(--ios-menu-ink); backdrop-filter: blur(16px); box-shadow: 0 8px 30px #0003; opacity: 0; transform: translateY(8px) scale(0.94); transform-origin: bottom right; transition: opacity 220ms ease, transform 350ms cubic-bezier(0.22, 0.8, 0.25, 1); }
    .guide-menu-row { position: relative; display: flex; align-items: center; gap: 9px; padding: 7px 6px; font-size: 9px; border-radius: 8px; }
    .guide-menu-row > span { width: 14px; flex-shrink: 0; text-align: center; }
    .guide-menu-divider { margin-top: 5px; padding-top: 12px; border-top: 1px solid var(--ios-menu-line); border-radius: 0; }
    .guide-menu-bottom { display: flex; justify-content: space-around; margin-top: 5px; padding: 8px 0 2px; border-top: 1px solid var(--ios-menu-line); text-align: center; }
    .guide-menu-bottom svg { display: block; margin: auto; }
    .guide-menu-bottom small { display: block; margin-top: 2px; font-size: 6px; }
    .guide-sheet { position: absolute; inset: 52px 5px 5px; padding: 12px 9px 9px; border: 1px solid #ffffff20; border-radius: 24px; background: var(--ios-sheet); color: #fff; box-shadow: 0 -12px 40px #0003; transform: translateY(115%); transition: transform 550ms cubic-bezier(0.22, 0.8, 0.25, 1); }
    .guide-share-head { display: flex; gap: 8px; align-items: center; }
    .guide-app-icon { display: block; width: 32px; height: 32px; border-radius: 8px; object-fit: cover; }
    .guide-share-head strong { font-size: 9px; font-weight: 600; }
    .guide-share-head small { display: block; max-width: 160px; overflow: hidden; white-space: nowrap; color: #bcbcbc; font-size: 7px; }
    .guide-options { display: inline-block; margin-top: 3px; padding: 2px 6px; border: 1px solid #ffffff25; border-radius: 12px; font-size: 7px; }
    .guide-contacts, .guide-apps, .guide-actions { display: flex; justify-content: space-between; gap: 5px; margin-top: 15px; text-align: center; }
    .guide-contacts > div, .guide-apps > div { width: 44px; }
    .guide-contacts i { display: grid; place-items: center; width: 31px; height: 31px; margin: auto; border-radius: 50%; corner-shape: round; background: #7d91ac; color: #fff; }
    .guide-contacts > div:nth-child(2) i { background: #aa8a75; }
    .guide-contacts > div:nth-child(3) i { background: #858e7d; }
    .guide-contacts > div:nth-child(4) i { background: #8a7da8; }
    .guide-contacts small, .guide-apps small { display: block; margin-top: 3px; font-size: 7px; }
    .guide-apps i { display: grid; place-items: center; width: 32px; height: 32px; margin: auto; border-radius: 8px; background: #168cf7; color: #fff; }
    .guide-apps svg { width: 20px; height: 20px; }
    .guide-apps .guide-app-1 { background: #34c759; }
    .guide-apps .guide-app-3 { background: linear-gradient(#ffd85a 28%, #fff 28%); color: #999; }
    .guide-actions { gap: 3px; margin-top: 14px; }
    .guide-action { position: relative; width: 47px; border-radius: 12px; font-size: 6.5px; line-height: 1.25; }
    .guide-action-circle { display: grid; place-items: center; width: 33px; height: 33px; margin: 0 auto 4px; border-radius: 50%; corner-shape: round; background: #ffffff21; }
    .guide-action-circle svg { width: 18px; height: 18px; }
    .guide-confirm { position: absolute; inset: 28px 0 0; padding: 10px 8px; border-radius: 22px 22px 0 0; background: var(--ios-dark); color: #f5f5f5; opacity: 0; transform: translateY(32px); pointer-events: none; transition: opacity 300ms ease, transform 500ms cubic-bezier(0.22, 0.8, 0.25, 1); }
    .guide-confirm-head { display: flex; align-items: center; justify-content: space-between; gap: 4px; margin-bottom: 13px; font-size: 8px; }
    .guide-confirm-head > strong { font-size: 9px; font-weight: 600; }
    .guide-cancel { display: grid; place-items: center; width: 23px; height: 23px; border: 1px solid #ffffff24; border-radius: 50%; corner-shape: round; font-size: 15px; }
    .guide-confirm-head > b { position: relative; padding: 6px 10px; border-radius: 20px; background: var(--ios-blue); font-size: 10px; font-weight: 500; }
    .guide-name { display: flex; align-items: center; gap: 8px; padding: 7px; border-radius: 10px; background: var(--ios-field); }
    .guide-name > div { flex: 1; min-width: 0; }
    .guide-name span { display: block; padding-bottom: 7px; border-bottom: 1px solid #ffffff15; }
    .guide-name small { display: block; padding-top: 5px; overflow: hidden; white-space: nowrap; color: #777; font-size: 7px; }
    .guide-caret { display: inline-block; height: 10px; margin-left: 1px; border-left: 1px solid var(--ios-blue); vertical-align: middle; }
    .guide-webapp { display: flex; align-items: center; justify-content: space-between; margin-top: 15px; padding: 7px; border-radius: 10px; background: var(--ios-field); font-size: 9px; }
    .guide-switch { position: relative; width: 29px; height: 17px; border-radius: 20px; background: var(--ios-green); }
    .guide-switch::after { content: ''; position: absolute; top: 2px; right: 2px; width: 13px; height: 13px; border-radius: 50%; corner-shape: round; background: #fff; }
    .guide-confirm-note { margin: 5px 0; color: var(--ios-gray); font-size: 7px; line-height: 1.3; }
    .guide-keyboard { position: absolute; left: 0; right: 0; bottom: 0; padding: 7px 3px 10px; background: var(--ios-field); }
    .guide-keyboard > div { display: flex; justify-content: center; gap: 3px; margin-top: 4px; }
    .guide-keyboard i { display: grid; place-items: center; min-width: 18px; height: 23px; border-radius: 4px; background: var(--ios-key); font-size: 12px; font-style: normal; }
    .guide-keyboard .guide-space { width: 125px; font-size: 8px; }
    .guide-keyboard .guide-key-done { width: 33px; background: var(--ios-blue); }
    .install-phone[data-step="1"] .guide-safari-menu { opacity: 1; transform: none; }
    .install-phone[data-step="2"] .guide-sheet, .install-phone[data-step="3"] .guide-sheet { transform: none; }
    .install-phone[data-step="3"] .guide-confirm { opacity: 1; transform: none; pointer-events: auto; }
    .install-phone[data-step="0"] .guide-page, .install-phone[data-step="1"] .guide-page, .install-phone[data-step="2"] .guide-share-head, .install-phone[data-step="2"] .guide-contacts, .install-phone[data-step="2"] .guide-apps, .install-phone[data-step="3"] .guide-name, .install-phone[data-step="3"] .guide-keyboard { opacity: 0.5; }
    .install-phone[data-step="1"] .guide-menu-row:not(.guide-share), .install-phone[data-step="1"] .guide-menu-bottom, .install-phone[data-step="2"] .guide-action:not(.guide-target) { opacity: 0.45; }
    .install-phone[data-step="0"] .guide-menu-button, .install-phone[data-step="1"] .guide-share, .install-phone[data-step="2"] .guide-action.guide-target, .install-phone[data-step="3"] .guide-confirm-head .guide-target { outline: 2px solid var(--ios-blue); outline-offset: 2px; box-shadow: 0 0 0 6px #0a84ff26; }
    .install-phone .guide-target { cursor: pointer; -webkit-tap-highlight-color: transparent; }
    .install-phone .guide-pointer { display: none; position: absolute; left: 50%; bottom: calc(100% + 5px); width: 32px; height: 44px; overflow: visible; pointer-events: none; transform: translateX(-50%); filter: drop-shadow(0 2px 2px #0003); }
    .guide-pointer path { fill: var(--ios-blue); stroke: #fff; stroke-width: 1.5; stroke-linejoin: round; }
    .install-phone[data-step="0"] .guide-menu-button > .guide-pointer, .install-phone[data-step="1"] .guide-share > .guide-pointer, .install-phone[data-step="2"] .guide-action.guide-target > .guide-pointer, .install-phone[data-step="3"] .guide-confirm-head .guide-target > .guide-pointer { display: block; }
    .install-phone[data-step="3"] .guide-confirm-head .guide-target > .guide-pointer { left: auto; right: calc(100% + 12px); top: 50%; bottom: auto; transform: translateY(-50%) rotate(-90deg); }
    @media (prefers-reduced-motion: reduce) { .guide-safari-menu, .guide-sheet, .guide-confirm { transition: none; } }
    .install-dots { display: flex; gap: 8px; }
    .pwa-install-guide .install-dots button { position: relative; flex: 1; height: 32px; padding: 0; border: 0; background: transparent; }
    .install-dots button::before { content: ''; position: absolute; left: 0; right: 0; top: 14px; height: 3px; border-radius: var(--openbelt-radius-full); corner-shape: round; background: var(--openbelt-color-border); }
    .install-dots button[data-complete="true"]::before { background: var(--openbelt-color-primary); }
    .install-steps { display: grid; gap: 20px; margin: 0; padding: 0; list-style: none; }
    .install-steps li { display: flex; align-items: flex-start; gap: 14px; }
    .install-steps li > span { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border-radius: var(--openbelt-radius-md); clip-path: var(--openbelt-squircle-md); background: var(--openbelt-color-subtle); color: var(--openbelt-color-muted); }
    .install-steps svg { width: 20px; height: 20px; }
    .install-steps strong { display: block; font-weight: 600; }
    .install-steps p { margin: 3px 0 0; color: var(--openbelt-color-muted); font: var(--openbelt-type-body-sm); }
`

export const INSTALL_GUIDE_PATHS = {
  share: "M12 16V2m-4 4 4-4 4 4M7 9H4v13h16V9h-3",
  home: "M4 3h16v18H4V3ZM8 12h8M12 8v8",
  note: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M8 12h8M8 16h5",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  box: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
  wifi: "M2 8a16 16 0 0 1 20 0M5 12a11 11 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 20h.01",
  mail: "M3 5h18v14H3V5Zm0 0 9 7 9-7",
  book: "M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4V4Zm16 0h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6V4Z",
  tabs: "M4 4h7v7H4V4Zm9 0h7v7h-7V4ZM4 13h7v7H4v-7Zm9 0h7v7h-7v-7Z",
  check: "M20 6 9 17l-5-5",
} as const

export const INSTALL_SCRIPT = renderClient(installSource, {
  __INSTALL_GUIDE_CSS__: JSON.stringify(INSTALL_GUIDE_CSS),
  __INSTALL_GUIDE_PATHS__: JSON.stringify(INSTALL_GUIDE_PATHS),
})
