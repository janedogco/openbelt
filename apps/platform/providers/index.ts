// Every catalog entry, bundled with the Worker, by its path (<family>/<entry>), with what its
// family's family.json says under what it says itself. Written by `bun run providers index` from
// the folder: don't edit it (the guard says when it's stale). The format is in README.md;
// src/providers.ts decodes them.
import googleFamily from "./google/family.json" with { type: "json" }
import airtableMcp from "./airtable/mcp.json" with { type: "json" }
import apifyMcp from "./apify/mcp.json" with { type: "json" }
import asanaMcp from "./asana/mcp.json" with { type: "json" }
import atlassianMcp from "./atlassian/mcp.json" with { type: "json" }
import attioMcp from "./attio/mcp.json" with { type: "json" }
import awsKnowledge from "./aws/knowledge.json" with { type: "json" }
import axiomMcp from "./axiom/mcp.json" with { type: "json" }
import buildkiteMcp from "./buildkite/mcp.json" with { type: "json" }
import calComMcp from "./cal-com/mcp.json" with { type: "json" }
import canvaMcp from "./canva/mcp.json" with { type: "json" }
import clickhouseMcp from "./clickhouse/mcp.json" with { type: "json" }
import clickupMcp from "./clickup/mcp.json" with { type: "json" }
import clinicaltrialsRest from "./clinicaltrials/rest.json" with { type: "json" }
import closeMcp from "./close/mcp.json" with { type: "json" }
import cloudflareDocs from "./cloudflare/docs.json" with { type: "json" }
import cloudflareMcp from "./cloudflare/mcp.json" with { type: "json" }
import codaMcp from "./coda/mcp.json" with { type: "json" }
import context7Mcp from "./context7/mcp.json" with { type: "json" }
import countriesGraphql from "./countries/graphql.json" with { type: "json" }
import crossrefRest from "./crossref/rest.json" with { type: "json" }
import datadogMcp from "./datadog/mcp.json" with { type: "json" }
import dataforseoMcp from "./dataforseo/mcp.json" with { type: "json" }
import deepwikiMcp from "./deepwiki/mcp.json" with { type: "json" }
import digitaloceanMcp from "./digitalocean/mcp.json" with { type: "json" }
import dovetailMcp from "./dovetail/mcp.json" with { type: "json" }
import dropboxMcp from "./dropbox/mcp.json" with { type: "json" }
import exaMcp from "./exa/mcp.json" with { type: "json" }
import falMcp from "./fal/mcp.json" with { type: "json" }
import fathomMcp from "./fathom/mcp.json" with { type: "json" }
import firecrawlMcp from "./firecrawl/mcp.json" with { type: "json" }
import firefliesMcp from "./fireflies/mcp.json" with { type: "json" }
import folkMcp from "./folk/mcp.json" with { type: "json" }
import framerMcp from "./framer/mcp.json" with { type: "json" }
import frankfurterRest from "./frankfurter/rest.json" with { type: "json" }
import githubMcp from "./github/mcp.json" with { type: "json" }
import gitlabMcp from "./gitlab/mcp.json" with { type: "json" }
import googleCalendar from "./google/calendar.json" with { type: "json" }
import googleChat from "./google/chat.json" with { type: "json" }
import googleDocs from "./google/docs.json" with { type: "json" }
import googleDrive from "./google/drive.json" with { type: "json" }
import googleGmail from "./google/gmail.json" with { type: "json" }
import googleSearch from "./google/search.json" with { type: "json" }
import googleSheets from "./google/sheets.json" with { type: "json" }
import googleSlides from "./google/slides.json" with { type: "json" }
import googleTasks from "./google/tasks.json" with { type: "json" }
import grafanaMcp from "./grafana/mcp.json" with { type: "json" }
import granolaMcp from "./granola/mcp.json" with { type: "json" }
import higgsfieldMcp from "./higgsfield/mcp.json" with { type: "json" }
import honeycombMcp from "./honeycomb/mcp.json" with { type: "json" }
import huggingfaceMcp from "./huggingface/mcp.json" with { type: "json" }
import jevRest from "./jev/rest.json" with { type: "json" }
import klaviyoMcp from "./klaviyo/mcp.json" with { type: "json" }
import launchdarklyMcp from "./launchdarkly/mcp.json" with { type: "json" }
import linearMcp from "./linear/mcp.json" with { type: "json" }
import lucidMcp from "./lucid/mcp.json" with { type: "json" }
import microsoftLearn from "./microsoft/learn.json" with { type: "json" }
import miroMcp from "./miro/mcp.json" with { type: "json" }
import mondayMcp from "./monday/mcp.json" with { type: "json" }
import neonMcp from "./neon/mcp.json" with { type: "json" }
import netlifyMcp from "./netlify/mcp.json" with { type: "json" }
import notionMcp from "./notion/mcp.json" with { type: "json" }
import openMeteoRest from "./open-meteo/rest.json" with { type: "json" }
import osvRest from "./osv/rest.json" with { type: "json" }
import paddleMcp from "./paddle/mcp.json" with { type: "json" }
import pagerdutyMcp from "./pagerduty/mcp.json" with { type: "json" }
import paypalMcp from "./paypal/mcp.json" with { type: "json" }
import petstoreRest from "./petstore/rest.json" with { type: "json" }
import plaidMcp from "./plaid/mcp.json" with { type: "json" }
import planetscaleMcp from "./planetscale/mcp.json" with { type: "json" }
import pokeapiRest from "./pokeapi/rest.json" with { type: "json" }
import posthogMcp from "./posthog/mcp.json" with { type: "json" }
import rampMcp from "./ramp/mcp.json" with { type: "json" }
import sentryMcp from "./sentry/mcp.json" with { type: "json" }
import spaceflightNewsRest from "./spaceflight-news/rest.json" with { type: "json" }
import stripeMcp from "./stripe/mcp.json" with { type: "json" }
import supabaseMcp from "./supabase/mcp.json" with { type: "json" }
import svelteMcp from "./svelte/mcp.json" with { type: "json" }
import tallyMcp from "./tally/mcp.json" with { type: "json" }
import tavilyMcp from "./tavily/mcp.json" with { type: "json" }
import todoistMcp from "./todoist/mcp.json" with { type: "json" }
import vercelMcp from "./vercel/mcp.json" with { type: "json" }
import weatherGovRest from "./weather-gov/rest.json" with { type: "json" }
import webflowMcp from "./webflow/mcp.json" with { type: "json" }
import wikipediaRest from "./wikipedia/rest.json" with { type: "json" }
import wixMcp from "./wix/mcp.json" with { type: "json" }
import worldbankRest from "./worldbank/rest.json" with { type: "json" }
import xkcdRest from "./xkcd/rest.json" with { type: "json" }
import zendeskMcp from "./zendesk/mcp.json" with { type: "json" }

export const FILES = {
  "airtable/mcp": airtableMcp,
  "apify/mcp": apifyMcp,
  "asana/mcp": asanaMcp,
  "atlassian/mcp": atlassianMcp,
  "attio/mcp": attioMcp,
  "aws/knowledge": awsKnowledge,
  "axiom/mcp": axiomMcp,
  "buildkite/mcp": buildkiteMcp,
  "cal-com/mcp": calComMcp,
  "canva/mcp": canvaMcp,
  "clickhouse/mcp": clickhouseMcp,
  "clickup/mcp": clickupMcp,
  "clinicaltrials/rest": clinicaltrialsRest,
  "close/mcp": closeMcp,
  "cloudflare/docs": cloudflareDocs,
  "cloudflare/mcp": cloudflareMcp,
  "coda/mcp": codaMcp,
  "context7/mcp": context7Mcp,
  "countries/graphql": countriesGraphql,
  "crossref/rest": crossrefRest,
  "datadog/mcp": datadogMcp,
  "dataforseo/mcp": dataforseoMcp,
  "deepwiki/mcp": deepwikiMcp,
  "digitalocean/mcp": digitaloceanMcp,
  "dovetail/mcp": dovetailMcp,
  "dropbox/mcp": dropboxMcp,
  "exa/mcp": exaMcp,
  "fal/mcp": falMcp,
  "fathom/mcp": fathomMcp,
  "firecrawl/mcp": firecrawlMcp,
  "fireflies/mcp": firefliesMcp,
  "folk/mcp": folkMcp,
  "framer/mcp": framerMcp,
  "frankfurter/rest": frankfurterRest,
  "github/mcp": githubMcp,
  "gitlab/mcp": gitlabMcp,
  "google/calendar": { ...googleFamily, ...googleCalendar },
  "google/chat": { ...googleFamily, ...googleChat },
  "google/docs": { ...googleFamily, ...googleDocs },
  "google/drive": { ...googleFamily, ...googleDrive },
  "google/gmail": { ...googleFamily, ...googleGmail },
  "google/search": { ...googleFamily, ...googleSearch },
  "google/sheets": { ...googleFamily, ...googleSheets },
  "google/slides": { ...googleFamily, ...googleSlides },
  "google/tasks": { ...googleFamily, ...googleTasks },
  "grafana/mcp": grafanaMcp,
  "granola/mcp": granolaMcp,
  "higgsfield/mcp": higgsfieldMcp,
  "honeycomb/mcp": honeycombMcp,
  "huggingface/mcp": huggingfaceMcp,
  "jev/rest": jevRest,
  "klaviyo/mcp": klaviyoMcp,
  "launchdarkly/mcp": launchdarklyMcp,
  "linear/mcp": linearMcp,
  "lucid/mcp": lucidMcp,
  "microsoft/learn": microsoftLearn,
  "miro/mcp": miroMcp,
  "monday/mcp": mondayMcp,
  "neon/mcp": neonMcp,
  "netlify/mcp": netlifyMcp,
  "notion/mcp": notionMcp,
  "open-meteo/rest": openMeteoRest,
  "osv/rest": osvRest,
  "paddle/mcp": paddleMcp,
  "pagerduty/mcp": pagerdutyMcp,
  "paypal/mcp": paypalMcp,
  "petstore/rest": petstoreRest,
  "plaid/mcp": plaidMcp,
  "planetscale/mcp": planetscaleMcp,
  "pokeapi/rest": pokeapiRest,
  "posthog/mcp": posthogMcp,
  "ramp/mcp": rampMcp,
  "sentry/mcp": sentryMcp,
  "spaceflight-news/rest": spaceflightNewsRest,
  "stripe/mcp": stripeMcp,
  "supabase/mcp": supabaseMcp,
  "svelte/mcp": svelteMcp,
  "tally/mcp": tallyMcp,
  "tavily/mcp": tavilyMcp,
  "todoist/mcp": todoistMcp,
  "vercel/mcp": vercelMcp,
  "weather-gov/rest": weatherGovRest,
  "webflow/mcp": webflowMcp,
  "wikipedia/rest": wikipediaRest,
  "wix/mcp": wixMcp,
  "worldbank/rest": worldbankRest,
  "xkcd/rest": xkcdRest,
  "zendesk/mcp": zendeskMcp,
}

export type ProviderIconMeta = {
  readonly file: string
  readonly type: string
  readonly hash: string
}

export const ICONS = {
  "attio/mcp": { file: "attio/icon.png", type: "image/png", hash: "76d8a8219354" },
  "aws/knowledge": { file: "aws/icon.png", type: "image/png", hash: "f80d3ec6c5b2" },
  "axiom/mcp": { file: "axiom/icon.png", type: "image/png", hash: "fab5ef9dd270" },
  "canva/mcp": { file: "canva/icon.png", type: "image/png", hash: "ede510e40cb6" },
  "clinicaltrials/rest": {
    file: "clinicaltrials/icon.svg",
    type: "image/svg+xml",
    hash: "556dc1a62bd2",
  },
  "close/mcp": { file: "close/icon.svg", type: "image/svg+xml", hash: "b6fd992c4e77" },
  "context7/mcp": { file: "context7/icon.png", type: "image/png", hash: "1165942109f4" },
  "countries/graphql": { file: "countries/icon.svg", type: "image/svg+xml", hash: "22ecf19c7269" },
  "crossref/rest": { file: "crossref/icon.svg", type: "image/svg+xml", hash: "820c78e19f5c" },
  "dataforseo/mcp": { file: "dataforseo/icon.png", type: "image/png", hash: "fa420d8b76e4" },
  "deepwiki/mcp": { file: "deepwiki/icon.png", type: "image/png", hash: "310e2c31a4f1" },
  "exa/mcp": { file: "exa/icon.svg", type: "image/svg+xml", hash: "5f9951723a6b" },
  "fathom/mcp": { file: "fathom/icon.png", type: "image/png", hash: "99b63354e347" },
  "firecrawl/mcp": { file: "firecrawl/icon.png", type: "image/png", hash: "b21c1bac0848" },
  "fireflies/mcp": { file: "fireflies/icon.png", type: "image/png", hash: "2d277ab777ea" },
  "folk/mcp": { file: "folk/icon.png", type: "image/png", hash: "8231ff541a32" },
  "frankfurter/rest": { file: "frankfurter/icon.svg", type: "image/svg+xml", hash: "623fd67ccade" },
  "granola/mcp": { file: "granola/icon.png", type: "image/png", hash: "d586d29b880d" },
  "higgsfield/mcp": { file: "higgsfield/icon.png", type: "image/png", hash: "77edee005ae6" },
  "honeycomb/mcp": { file: "honeycomb/icon.png", type: "image/png", hash: "05d6d5c0d752" },
  "jev/rest": { file: "jev/icon.png", type: "image/png", hash: "0eecbdbff164" },
  "klaviyo/mcp": { file: "klaviyo/icon.png", type: "image/png", hash: "a64eb8354906" },
  "launchdarkly/mcp": { file: "launchdarkly/icon.png", type: "image/png", hash: "bbd1d57cad75" },
  "microsoft/learn": { file: "microsoft/icon.ico", type: "image/x-icon", hash: "90cdaf487716" },
  "monday/mcp": { file: "monday/icon.png", type: "image/png", hash: "03c5839ffc8e" },
  "open-meteo/rest": { file: "open-meteo/icon.ico", type: "image/x-icon", hash: "33ec4467750c" },
  "osv/rest": { file: "osv/icon.png", type: "image/png", hash: "6a7fff613b2f" },
  "petstore/rest": { file: "petstore/icon.svg", type: "image/svg+xml", hash: "662e2dbf0259" },
  "plaid/mcp": { file: "plaid/icon.png", type: "image/png", hash: "f9a98e98c412" },
  "pokeapi/rest": { file: "pokeapi/icon.svg", type: "image/svg+xml", hash: "8ab805ccde73" },
  "ramp/mcp": { file: "ramp/icon.png", type: "image/png", hash: "61f4fbf3c796" },
  "spaceflight-news/rest": {
    file: "spaceflight-news/icon.png",
    type: "image/png",
    hash: "4d3efbc8d703",
  },
  "tally/mcp": { file: "tally/icon.svg", type: "image/svg+xml", hash: "fefba3256dcc" },
  "tavily/mcp": { file: "tavily/icon.svg", type: "image/svg+xml", hash: "c265bd72bed3" },
  "weather-gov/rest": { file: "weather-gov/icon.ico", type: "image/x-icon", hash: "368a129988af" },
  "worldbank/rest": { file: "worldbank/icon.png", type: "image/png", hash: "5f7d0962dc81" },
  "xkcd/rest": { file: "xkcd/icon.ico", type: "image/x-icon", hash: "c28f469c450e" },
} as const satisfies Record<string, ProviderIconMeta>
