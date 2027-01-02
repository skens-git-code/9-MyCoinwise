# UI/UX audit and verification tracker

This is a working tracker, not a claim of WCAG conformance or complete visual verification. The browser audit uses isolated mock API data; it does not exercise real accounts or prove financial accuracy. Run `CHROME_PATH=/path/to/chrome node frontend/scripts/audit-responsive.mjs` while Vite is running. Output defaults to `/tmp/mycoinwise-responsive-audit`.

## Route inventory

| Route | Page or behavior | Status |
| --- | --- | --- |
| `/` | Dashboard when authenticated; landing when signed out | Dashboard protected; compared with committed baseline at 390 and 1440px in both themes |
| `/welcome` | Landing | Responsive smoke check |
| `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email` | Authentication | Responsive smoke check; verification page now exposes its state as an h1; verification and reset require valid tokens for full flows |
| `/terms`, `/privacy`, `/404` | Public information and error | Responsive smoke check |
| `/transactions` | Transactions | Responsive smoke check; existing page header remains |
| `/calendar` | Financial calendar | Shared content header adopted; smoke and component tests |
| `/accounts` | Accounts | Shared content header adopted; smoke and render tests |
| `/budgets` | Budgets | Shared content header adopted; smoke and render tests |
| `/goals` | Savings goals | Shared content header adopted; smoke and render tests |
| `/subscriptions` | Subscription management | Shared header and summary cards adopted; charge rows refactored; billing/component tests |
| `/wealth` | Wealth management | Shared content header adopted; redundant mobile horizontal padding removed; smoke and component tests |
| `/analytics` | Analytics | Responsive smoke check; existing page header remains |
| `/cashflow` | Forecasting | Shared content header adopted; smoke and render tests |
| `/calculator`, `/tax`, `/reports`, `/settings`, `/about` | Internal tools and information | Responsive smoke check; existing page headers remain |

Aliases and redirects: `/dashboard`, `/home`, `/txns`, `/banking`, `/bank`, `/wallets`, `/savings`, `/saving-goals`, `/saving`, `/recurring`, `/bills`, `/forecasting`, `/forecast`, `/assets`, `/preferences`, `/account`, `/security`, `/about-us`, `/download`, `/statements`, `/statement`, `/report`, `/export`, `/statement-upload`, `/tax-center`, `/taxes`, `/history`, `/overview`, `/profile`, `/landing`, `/signin`, `/sign-in`, `/signup`, `/sign-up`. The wildcard routes to Not Found. Notification Center is a navigation panel, not a separate route.

## Requirement tracking

| Requirement | Current implementation and evidence | Remaining work |
| --- | --- | --- |
| Shared layout, tokens and typography | Spacing tokens were added to the existing adaptive system; `PageContentHeader` is used on seven content routes. Summary card and subscription charge layout use reusable or scoped rules. | Other page headers, card systems, and legacy breakpoint overrides still need migration and visual review. |
| Light/OLED and responsive layouts | Automated smoke matrix covered 23 routes at 390, 768 and 1440px in both themes (138 combinations, no page exceptions or document-level overflow). A later targeted run checked header bounds and subscription charge widths on seven routes (42 combinations). A resize sweep covered 21 widths from 320 to 3840px on 23 routes in both themes (966 combinations); none had document-level horizontal overflow. | Smoke checks cannot detect every clipping, contrast, keyboard, landscape, zoom, or control-overlap defect. More representative states and real devices are needed. |
| Interactions, forms and navigation | Existing component suite and targeted tests exercise portions of these flows. Dashboard baseline screenshots and selected geometry were compared. | Full authenticated end-to-end flows, mobile keyboard, onboarding, notification panel, and real backend integration remain unverified. |
| Financial accuracy | Subscription regression test checks yearly-to-monthly normalization and charge amount. Existing financial code was preserved. | Actual user subscription data, exchange rates, and live database integrations were not available for verification. |
| Accessibility | Semantic header component, native buttons, and existing focus rules remain in use. | No complete WCAG audit, screen-reader test, automated contrast audit, or text-zoom verification has been completed. |
| Performance | At the UI audit before the profile-hub changes, production builds were compared with committed HEAD: total emitted JavaScript changed from 3,453,538 to 3,453,595 bytes and CSS from 1,415,463 to 1,415,758 bytes. | No comparable before/after runtime or device performance measurements have been collected. |
| Visual regression | Dashboard before/after screenshots and geometry checked on two widths and themes; smoke audit captures route screenshots. | No exhaustive baseline set or independent visual sign-off across every route and state. |

The requested quality scores and defect totals are intentionally not assigned: the available tests do not support a defensible global score or complete defect count.
