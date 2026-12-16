---
name: Customer outreach safety
description: Consent, approval, suppression, and retry rules for customer messaging
---

Customer campaigns require explicit staff approval and separate, recorded consent for each channel. Recheck consent, opt-outs, contact details, frequency limits, and whether the triggering service event still applies at send time. A STOP opt-out remains active until the customer replies START.

Treat an ambiguous provider result as unknown and do not automatically retry it. Retry only when the provider confirms the original request was not accepted or when a documented idempotency key makes the retry safe.

**Why:** Unintended contact and duplicate messages can harm customer trust and create compliance risk.

**How to apply:** Use these rules for new campaign triggers, provider integrations, delivery retries, and customer resubscription flows.
