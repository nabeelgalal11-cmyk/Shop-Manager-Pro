export type AppointmentEmailSender = (
  templateKey: string,
  recipient: string,
  variables: Record<string, string>,
) => Promise<{ ok: boolean }>;

/**
 * Appointment commits must succeed even when their follow-up email does not.
 */
export async function attemptAppointmentEmail(
  send: AppointmentEmailSender,
  templateKey: string,
  recipient: string,
  variables: Record<string, string>,
): Promise<boolean> {
  try {
    const result = await send(templateKey, recipient, variables);
    return result.ok;
  } catch {
    return false;
  }
}
