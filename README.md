# <img align="absmiddle" width="44" alt="" src="docs/images/hawk.svg" /> OpenHawk

> The PostHog alternative that's 10x cheaper, 10x easier to self-host, and 100% open source.

- Switch from PostHog by changing 2 lines.
- See page views, clicks and custom events.
- Build dashboards and query your data with SQL.
- Trace errors down to the line of code.
- Watch replays of real user sessions.

<img width="100%" alt="The OpenHawk dashboard for a made-up balloon company, with events per day, top events, open errors and completed bookings" src="docs/images/dashboard.png" />

> See what works, and fix what doesn't. Connect your agent and ask:

- "Find where people drop off before they pay, and fix it."
- "Find what slows new users down, and make it quicker."
- "Find the pages where people get stuck, and make them simpler."

> It's 100% yours.

- Keep all your data in your own Cloudflare account.
- Change anything you want. OpenHawk is open source.

## What it costs

At 5 million events a month, OpenHawk costs over 40x less than PostHog Cloud.

OpenHawk costs less because it keeps your events in low-cost storage, not in a database that's always running.

| Events a month | OpenHawk | PostHog Cloud |
| -------------- | -------- | ------------- |
| 1 million      | **$5**   | $25           |
| 5 million      | **$14**  | $733          |
| 10 million     | **$49**  | $1,353        |
| 25 million     | **$98**  | $2,798        |
| 50 million     | **$195** | $4,860        |

Prices are estimates that include session recordings and errors. PostHog prices are for identified events. Anonymous events cost less.

## Install

[View all releases](../../releases)

| Platform | Download | Run |
|----------|----------|-----|
| **Windows x64** | [OpenHawk-x64.7z](../../releases) | Run installer → launch OpenHawk |
| **Linux x64** | [OpenHawk-Linux-x64.run](../../releases) | `chmod +x` → run installer |
| **macOS Apple Silicon** | [OpenHawk-macOS-arm64.dmg](../../releases) | Open DMG → drag to Applications |

## Switch from PostHog by changing 2 lines

Keep your PostHog SDK and your tracking calls. Open the OpenHawk dashboard to get your token and address, then change 2 lines:

```diff
-posthog.init("phc_<your PostHog token>", {
-  api_host: "https://us.i.posthog.com",
+posthog.init("phc_<your OpenHawk token>", {
+  api_host: "https://openhawk.apps.yourcompany.com",
   defaults: "2025-11-30",
 });
```

If your app is already live, you can run both side by side first, and returning visitors won't count as new people.

## Compatible with PostHog's SDKs and API

Tested with posthog-js 1.457.14 and posthog-node 6.8.3. Pageviews and session replay are also tested with posthog-js 1.395.0.

| PostHog feature                                                             | OpenHawk     |
| --------------------------------------------------------------------------- | ------------ |
| Custom events                                                               | ✅ Supported |
| Pageviews                                                                   | ✅ Supported |
| Autocapture (clicks, link clicks, input changes, form submits, rage clicks) | ✅ Supported |
| Identifying people                                                          | ✅ Supported |
| Aliases                                                                     | ✅ Supported |
| Person profiles                                                             | ✅ Supported |
| Groups                                                                      | ✅ Supported |
| Session replay                                                              | ✅ Supported |
| Console logs in replays                                                     | ✅ Supported |
| Error tracking                                                              | ✅ Supported |
| Exception autocapture                                                       | ✅ Supported |
| Source maps                                                                 | ✅ Supported |
| AI events with costs                                                        | ✅ Supported |
| Dashboards                                                                  | ✅ Supported |
| HawkQL on events                                                            | ✅ Supported |
| HawkQL on sessions                                                          | ✅ Supported |
| Agent tools (MCP)                                                           | ✅ Supported |
| Query API                                                                   | ✅ Supported |
| Events API                                                                  | ✅ Supported |
| Persons API                                                                 | ✅ Supported |
| Groups API                                                                  | ✅ Supported |
| Error tracking API                                                          | ✅ Supported |
| Session recordings API                                                      | ✅ Supported |
| Dashboards and insights API                                                 | ✅ Supported |
| Personal API keys                                                           | ✅ Supported |

OpenHawk's API uses the same paths as PostHog's API. Use PostHog's API reference for the features that OpenHawk supports.

## License

OpenHawk is licensed under the MIT license.
