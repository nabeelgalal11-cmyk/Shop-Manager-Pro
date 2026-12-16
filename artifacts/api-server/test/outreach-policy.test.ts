import assert from "node:assert/strict";
import test from "node:test";
import {
  getFrequencySuppressionReason,
  getOutreachEligibility,
  isValidTimeZone,
  localDateTimeToUtc,
  moveIntoSendWindow,
  renderOutreachTemplate,
} from "../src/lib/outreach-policy.js";

test("marketing outreach requires channel-specific consent and valid contact details", () => {
  assert.deepEqual(
    getOutreachEligibility({
      email: "customer@example.com",
      emailMarketingConsent: false,
    }, "email"),
    { eligible: false, reason: "email_consent_missing" },
  );
  assert.deepEqual(
    getOutreachEligibility({
      phone: "+15555550123",
      smsMarketingConsent: true,
      smsOptOut: "true",
    }, "sms"),
    { eligible: false, reason: "sms_opt_out" },
  );
  assert.deepEqual(
    getOutreachEligibility({
      phone: "+15555550123",
      smsMarketingConsent: true,
      smsOptOut: "false",
    }, "sms"),
    { eligible: true },
  );
  assert.deepEqual(
    getOutreachEligibility({
      email: "customer@example.com",
      emailMarketingConsent: true,
      emailMarketingOptOut: true,
    }, "email"),
    { eligible: false, reason: "email_opt_out" },
  );
});

test("quiet windows use the recipient's local timezone and handle daylight saving", () => {
  assert.equal(isValidTimeZone("America/Los_Angeles"), true);
  assert.equal(isValidTimeZone("Not/A_Timezone"), false);
  assert.equal(localDateTimeToUtc("2026-03-08", "08:00", "America/Los_Angeles").toISOString(),
    "2026-03-08T15:00:00.000Z");
  assert.throws(
    () => localDateTimeToUtc("2026-03-08", "02:30", "America/Los_Angeles"),
    /does not exist/,
  );
  assert.equal(
    moveIntoSendWindow(new Date("2026-03-08T13:00:00Z"), "America/Los_Angeles", "08:00", "20:00").toISOString(),
    "2026-03-08T15:00:00.000Z",
  );
  assert.equal(
    moveIntoSendWindow(new Date("2026-03-08T16:00:00Z"), "America/Los_Angeles", "08:00", "20:00").toISOString(),
    "2026-03-08T16:00:00.000Z",
  );
  assert.equal(
    moveIntoSendWindow(new Date("2026-03-08T09:00:00Z"), "America/Los_Angeles", "02:30", "04:00").toISOString(),
    "2026-03-08T10:00:00.000Z",
  );
});

test("frequency caps suppress one message in seven days and more than three in thirty", () => {
  assert.equal(getFrequencySuppressionReason(1, 1), "frequency_7_day");
  assert.equal(getFrequencySuppressionReason(0, 3), "frequency_30_day");
  assert.equal(getFrequencySuppressionReason(0, 2), null);
});

test("template rendering leaves missing values blank and does not interpret markup", () => {
  assert.equal(
    renderOutreachTemplate("Hi {{ customerName }} — {{vehicleInfo}} {{missing}}", {
      customerName: "<script>",
      vehicleInfo: "2020 Example",
    }),
    "Hi <script> — 2020 Example ",
  );
});
