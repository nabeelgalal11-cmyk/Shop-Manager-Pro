# Vehicle-data provider assessment

**Reviewed:** 2026-12-06  
**Status:** Provider-backed repair data and smart jobs are blocked pending an approved license, shop coverage, commercial terms, and authorized test access. No provider responses are mocked.

## Current ShopOS behavior

- VIN decoding calls NHTSA vPIC. NHTSA describes vPIC as a source for basic VIN decoding and manufacturer-reported vehicle information, not repair labor, maintenance, or service specifications.
- AI estimates and repair guides use Google Gemini. They are generated suggestions, not licensed repair data.
- Canned jobs are manually authored reusable templates. They remain available, but their labor, parts, quantities, and fitment are not verified against a specific vehicle.
- ShopOS has PartsTech shop credentials in its environment, but the project’s existing access review found that API integration also requires separate PartsTech partner credentials. No authorized partner/test account or signed API order form has been confirmed.

## Candidate: MOTOR Data as a Service

MOTOR’s official developer hub documents a REST API and a sandbox. Its product pages describe:

- **Estimated Work Times:** more than 450 common procedures and U.S. coverage for 1985+ light-, medium-, and heavy-duty vehicles. MOTOR offers API, licensed feeds, SaaS, and partner delivery.
- **Maintenance Schedules:** OEM-sourced service intervals with operation times, organized by mileage/time and usage severity.
- **Fluids:** OEM fluid types and capacities, including engine oil with/without filter and other vehicle systems.

The public product pages say licensing and delivery are tailored through MOTOR sales; no production price or ShopOS-specific contract is public. A developer sandbox is documented, but it does not establish a shop license, production access, supported coverage for the shop’s vehicles, or the right to retain/display data in ShopOS.

Official sources:

- [MOTOR Developer Hub](https://www.motor.com/developer-hub)
- [MOTOR Estimated Work Times](https://www.motor.com/products-services/data-products/estimated-work-times)
- [MOTOR Maintenance Schedules](https://www.motor.com/products-services/data-products/maintenance-schedules/)
- [MOTOR Fluids](https://www.motor.com/products-services/data-products/fluids/)
- [MOTOR DaaS Development Handbook](https://www.motor.com/wp-content/uploads/2025/08/MOTOR_-DaaS_Data_as_a_Service_Development_Handbook.pdf)

## Candidate: PartsTech API with MOTOR services

PartsTech’s official API contract defines a Labor Operations Webservice for flat-rate labor guides and estimated work times. It also identifies MOTOR as a third-party service and makes API fees subject to a signed order form. Its published OpenAPI documents these service groups:

- `POST /taxonomy/labor` and `POST /taxonomy/labor/details`
- `POST /maintenance-schedules/indicators`, `/indicators/details`, `/intervals`, `/intervals/details`, and `/details`
- `POST /fluids/summary` and `POST /fluids/details`
- `POST /specifications/content-silos`, `/summary`, and `/details`

The OpenAPI notes that the labor method is not available to all users. Calls use bearer authentication with user or partner authorization according to each operation. The agreement also defines a non-production test user, requires an order form for API access and fees, and contains permitted-use, third-party-data, and parts-catalog exclusivity terms that need review before integration.

Official sources:

- [PartsTech API and Services Agreement](https://partstech.com/api-agreement-terms/)
- [PartsTech API OpenAPI](https://api-docs.partstech.com/openapi.yaml)

## Required before implementation

1. Choose an approved provider and provide its signed order form or equivalent license terms.
2. Confirm supported markets, model years, makes, engines, trims, labor operations, maintenance schedules, fluids, filters, data refresh cadence, and permitted display/caching/retention.
3. Confirm the production subscription cost and any API usage, location, or user fees.
4. Obtain an authorized non-production account and representative fixtures for ambiguous engines, unsupported vehicles, labor operations, maintenance, and fluid/filter details.
5. Add provider credentials through Replit Secrets only after access is approved. Never place credentials in app code, client responses, or logs.

Until those items are confirmed, ShopOS must keep verified-data lookups unavailable rather than substitute AI output or guessed specifications. Staff can continue using manual canned jobs and clearly labeled AI drafts, with human review before estimate use.
